const { logger } = require('@librechat/data-schemas');
const { isAgentsEndpoint, isAssistantsEndpoint } = require('librechat-data-provider');
const {
  isEnabled,
  getBalanceConfig,
  recordCollectedUsage,
  getTransactionsConfig,
  generateConversationTitle,
  createConfiguredEventEmitter,
} = require('@librechat/api');
const BaseClient = require('~/app/clients/BaseClient');
const db = require('~/models');
const { getAgent, getConvo, saveConvo, getMessages, spendTokens, spendStructuredTokens } = db;

/** Maximum number of user+assistant exchanges fed into title generation. */
const MAX_TITLE_ROUNDS = 3;
const TITLE_TIMEOUT_MS = 45000;

const getMessageText = (message) => {
  if (typeof message.text === 'string' && message.text.trim()) {
    return message.text.trim();
  }
  if (Array.isArray(message.content)) {
    return message.content
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n')
      .trim();
  }
  return '';
};

/**
 * Selects up to `limit` user+assistant exchanges from the conversation's active
 * branch, in tree (root -> leaf) order. When `leafMessageId` is provided (the
 * branch the client is viewing) it is used as the leaf; otherwise the newest
 * message by createdAt is used.
 */
const selectRounds = (messages, limit, leafMessageId) => {
  if (!messages.length) {
    return [];
  }
  const hasLeaf = leafMessageId != null && messages.some((m) => m.messageId === leafMessageId);
  const parentMessageId = hasLeaf ? leafMessageId : messages[messages.length - 1].messageId;
  const ordered = BaseClient.getMessagesForConversation({
    messages,
    parentMessageId,
  });

  const rounds = [];
  let pendingUser = null;
  for (const message of ordered) {
    if (message.isCreatedByUser) {
      pendingUser = getMessageText(message);
      continue;
    }
    if (pendingUser == null) {
      continue;
    }
    const assistant = getMessageText(message);
    if (!assistant) {
      continue;
    }
    rounds.push({ user: pendingUser, assistant });
    pendingUser = null;
    if (rounds.length >= limit) {
      break;
    }
  }
  return rounds;
};

/**
 * Resolves the endpoint/provider/model to title with. For Agent conversations the
 * stored `conversation.endpoint` is the generic `'agents'`, which isn't a real provider,
 * so we load the agent and use its underlying endpoint/provider/model (mirroring the
 * live auto-title path). Returns `undefined` for non-agent convos (caller falls back
 * to the conversation's own endpoint/model).
 */
const resolveTitleSource = async (conversation) => {
  if (!isAgentsEndpoint(conversation.endpoint) || !conversation.agent_id) {
    return undefined;
  }
  const agent = await getAgent({ id: conversation.agent_id });
  if (!agent) {
    return undefined;
  }
  return {
    endpoint: agent.endpoint ?? agent.provider,
    provider: agent.provider,
    model: agent.model || agent.model_parameters?.model || conversation.model,
  };
};

/**
 * Regenerates a conversation's title on demand using up to {@link MAX_TITLE_ROUNDS}
 * rounds of conversation context.
 * @route POST /api/convos/regenerate_title
 * @param {string} req.body.arg.conversationId - The conversation to retitle.
 * @returns {object} 201 - `{ title }` with the newly generated title.
 */
async function regenerateTitle(req, res) {
  const { conversationId, parentMessageId } = req.body?.arg ?? {};

  if (!conversationId) {
    return res.status(400).json({ error: 'conversationId is required' });
  }

  if (!isEnabled(process.env.TITLE_CONVO ?? true)) {
    return res.status(422).json({ message: 'Title generation is disabled' });
  }

  let timeoutId;
  try {
    const conversation = await getConvo(req.user.id, conversationId);
    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    if (isAssistantsEndpoint(conversation.endpoint)) {
      return res.status(422).json({
        message: 'Title regeneration is not supported for this endpoint',
      });
    }

    const messages = await getMessages({ user: req.user.id, conversationId });
    const rounds = selectRounds(messages ?? [], MAX_TITLE_ROUNDS, parentMessageId);
    if (!rounds.length) {
      return res.status(422).json({
        message: 'Not enough conversation content to generate a title',
      });
    }

    const appConfig = req.config;
    const abortController = new AbortController();
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        abortController.abort();
        reject(new Error('Title generation timeout'));
      }, TITLE_TIMEOUT_MS);
    });

    const titleSource = await resolveTitleSource(conversation);

    const { title, collectedUsage, model, endpointTokenConfig } = await Promise.race([
      generateConversationTitle({
        req,
        appConfig,
        conversation,
        titleSource,
        rounds,
        signal: abortController.signal,
        db: {
          getUserKey: db.getUserKey,
          getUserKeyValues: db.getUserKeyValues,
        },
      }),
      timeoutPromise,
    ]);
    clearTimeout(timeoutId);

    if (!title) {
      return res.status(500).json({ message: 'Failed to generate a title' });
    }

    recordCollectedUsage(
      {
        spendTokens,
        spendStructuredTokens,
        pricing: {
          getMultiplier: db.getMultiplier,
          getCacheMultiplier: db.getCacheMultiplier,
          getValueKey: db.getValueKey,
        },
        events: createConfiguredEventEmitter({
          config: appConfig,
          salt: process.env.OBSERVABILITY_EVENTS_UID_SALT,
          output: process.stdout,
          logger,
        }),
      },
      {
        user: req.user.id,
        conversationId,
        collectedUsage,
        context: 'title',
        model,
        endpointTokenConfig,
        balance: getBalanceConfig(appConfig),
        transactions: getTransactionsConfig(appConfig),
      },
    ).catch((err) => logger.error('[regenerateTitle] Error recording collected usage', err));

    await saveConvo(
      req,
      { conversationId, title },
      {
        context: `POST /api/convos/regenerate_title ${conversationId}`,
        noUpsert: true,
        /** Title-only change: keep updatedAt so the convo doesn't jump to the top. */
        timestamps: false,
      },
    );

    res.status(201).json({ title });
  } catch (error) {
    clearTimeout(timeoutId);
    logger.error('Error regenerating conversation title', error);
    res.status(500).json({ message: 'Error regenerating conversation title' });
  }
}

module.exports = regenerateTitle;
module.exports.selectRounds = selectRounds;
module.exports.getMessageText = getMessageText;
module.exports.MAX_TITLE_ROUNDS = MAX_TITLE_ROUNDS;
