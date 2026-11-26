import { FileSources } from 'librechat-data-provider';
import { createPruneMessages } from '@librechat/agents';
import { HumanMessage } from '@langchain/core/messages';
import type { BaseMessage } from '@langchain/core/messages';
import type { IMongoFile } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';
import {
  resolveFileContextBudget,
  unmeasuredContextReserve,
  MAX_RESPONSE_RESERVE_SHARE,
  UNMEASURED_CONTEXT_MIN_TOKENS,
  DEFAULT_RESPONSE_RESERVE_TOKENS,
} from './budget';
import { buildAgentScopedContext } from '~/agents/attachments';
import { extractFileContext } from '~/files/context';

const countChars = (text: string) => text.length;

describe('resolveFileContextBudget', () => {
  it('sizes the shared text for the primary agent and passes the smallest other window apart', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 1_000_000,
      agent: { maxContextTokens: 1_000_000 },
      agents: [{ maxContextTokens: 30_400 }, { maxContextTokens: 180_000 }, {}],
      tokenCountFn: countChars,
    });

    expect(budget).toMatchObject({ maxContextTokens: 1_000_000, recipientContextTokens: 30_400 });
  });

  it("falls back to the primary agent's own window when the client has none", async () => {
    const budget = await resolveFileContextBudget({
      agent: { maxContextTokens: 200_000 },
      tokenCountFn: countChars,
    });

    expect(budget).toMatchObject({ maxContextTokens: 200_000, recipientContextTokens: undefined });
  });
});

describe('resolveFileContextBudget reserve', () => {
  const instructions = 'i'.repeat(4_000);
  const toolDefinitions = [{ name: 'lookup', description: 'd'.repeat(2_000), parameters: {} }];
  const toolTokens = JSON.stringify(toolDefinitions).length;

  it('reserves the instructions, the tool schemas, the typed text and the reply', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 128_000,
      agent: {
        maxContextTokens: 128_000,
        instructions,
        additional_instructions: 'extra',
        toolDefinitions,
        maxOutputTokens: 8_000,
      },
      text: 'Summarize.',
      tokenCountFn: countChars,
    });

    expect(budget.reservedTokens).toBe(4_000 + 5 + toolTokens + 'Summarize.'.length + 8_000);
  });

  it('reserves no reply when the window already leaves the output tokens out', async () => {
    /* initializeAgent derives the default window from the base, which excludes the reply. */
    const budget = await resolveFileContextBudget({
      maxContextTokens: 114_000,
      agent: { maxContextTokens: 114_000, baseContextTokens: 120_000, maxOutputTokens: 8_000 },
      tokenCountFn: countChars,
    });

    expect(budget.reservedTokens).toBe(0);
  });

  it('reserves only the part of the reply a hand-set window does not leave out', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 125_000,
      agent: { maxContextTokens: 125_000, baseContextTokens: 120_000, maxOutputTokens: 8_000 },
      tokenCountFn: countChars,
    });

    expect(budget.reservedTokens).toBe(5_000);
  });

  it('reserves a fixed reply share when the output limit is unknown', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 128_000,
      agent: { maxContextTokens: 128_000 },
      tokenCountFn: countChars,
    });

    expect(budget.reservedTokens).toBe(DEFAULT_RESPONSE_RESERVE_TOKENS);
  });

  it('keeps the fixed reply share to a quarter of a small window', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 4_096,
      agent: { maxContextTokens: 4_096 },
      tokenCountFn: countChars,
    });

    expect(budget.reservedTokens).toBe(4_096 * MAX_RESPONSE_RESERVE_SHARE);
  });
});

describe('unmeasuredContextReserve', () => {
  it('keeps the floor on a mid-size window and a tenth of a large one', () => {
    expect(unmeasuredContextReserve(32_000)).toBe(UNMEASURED_CONTEXT_MIN_TOKENS);
    expect(unmeasuredContextReserve(128_000)).toBe(12_800);
    expect(unmeasuredContextReserve(1_000_000)).toBe(100_000);
  });

  it('never takes more than a quarter of a small window', () => {
    expect(unmeasuredContextReserve(8_192)).toBe(2_048);
  });

  it('is part of the resolved budget', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 128_000,
      agent: { maxContextTokens: 128_000 },
      tokenCountFn: countChars,
    });

    expect(budget.unmeasuredTokens).toBe(12_800);
  });
});

describe('the full budget on a 1M-token model', () => {
  it.each([200_000, 300_000])('reads a single %i-token paste whole', async (tokens) => {
    const file = {
      filename: 'pasted-text.txt',
      source: FileSources.text,
      text: 'p'.repeat(tokens),
    } as IMongoFile;
    const agent = { maxContextTokens: 1_000_000, instructions: 'i'.repeat(20_000) };
    const budget = await resolveFileContextBudget({
      agent,
      maxContextTokens: agent.maxContextTokens,
      text: 'Summarize.',
      tokenCountFn: countChars,
    });

    const fileContext = await extractFileContext({
      attachments: [file],
      req: { body: {}, config: { fileConfig: {} } } as unknown as ServerRequest,
      tokenCountFn: countChars,
      ...budget,
    });

    expect(fileContext).toContain('p'.repeat(tokens));
    expect(fileContext).not.toContain('[Attachment truncated:');
  });
});

describe('a 128k agent with 20k of instructions and 10k of tools against the real pruner', () => {
  /** About four characters per token, the same estimate for the files and the pruner. */
  const charTokens = (text: string) => Math.ceil(text.length / 4);
  const tokenCounter = (message: BaseMessage): number =>
    charTokens(typeof message.content === 'string' ? message.content : '');
  const makeFile = (name: string, tokens: number) =>
    ({
      filename: name,
      source: FileSources.text,
      text: `${name} `.padEnd(tokens * 4, 'x'),
    }) as IMongoFile;

  it('keeps the user turn with two large attachments', async () => {
    const instructions = 'i'.repeat(20_000 * 4);
    const toolDefinitions = [
      { name: 'mcp_search', description: 'd'.repeat(10_000 * 4 - 56), parameters: {} },
    ];
    const typed = 'Compare both attached files.';
    const agent = { maxContextTokens: 128_000, instructions, toolDefinitions };
    const files = ['first.txt', 'second.txt'].map((name) => makeFile(name, 120_000));

    const budget = await resolveFileContextBudget({
      agent,
      maxContextTokens: agent.maxContextTokens,
      text: typed,
      tokenCountFn: charTokens,
    });
    const fileContext = await extractFileContext({
      attachments: files,
      req: { body: {}, config: { fileConfig: {} } } as unknown as ServerRequest,
      tokenCountFn: charTokens,
      ...budget,
    });
    const messages: BaseMessage[] = [new HumanMessage(`${fileContext ?? ''}\n\n${typed}`)];
    const instructionTokens =
      charTokens(instructions) + charTokens(JSON.stringify(toolDefinitions));
    expect(instructionTokens).toBeGreaterThanOrEqual(30_000);

    const { context } = createPruneMessages({
      startIndex: messages.length,
      tokenCounter,
      maxTokens: agent.maxContextTokens,
      indexTokenCountMap: { '0': tokenCounter(messages[0]) },
      getInstructionTokens: () => instructionTokens,
    })({ messages });

    expect(context).toHaveLength(1);
    expect(context[0].content).toContain(typed);
    expect(fileContext).toContain('[Attachment truncated: "first.txt"');
    expect(fileContext).toContain('[Attachment truncated: "second.txt"');
  });

  it('keeps the user turn when five MCP servers add instructions after the measurement', async () => {
    const instructions = 'i'.repeat(20_000 * 4);
    const toolDefinitions = [
      { name: 'mcp_search', description: 'd'.repeat(10_000 * 4 - 56), parameters: {} },
    ];
    const typed = 'Compare both attached files.';
    const agent = { maxContextTokens: 128_000, instructions, toolDefinitions };
    const files = ['first.txt', 'second.txt'].map((name) => makeFile(name, 120_000));
    /* `applyContextToAgent` appends these after the files were sized. */
    const mcpServerInstructions = Array.from({ length: 5 }, () => 'm'.repeat(1_500 * 4));

    const budget = await resolveFileContextBudget({
      agent,
      maxContextTokens: agent.maxContextTokens,
      text: typed,
      tokenCountFn: charTokens,
    });
    const fileContext = await extractFileContext({
      attachments: files,
      req: { body: {}, config: { fileConfig: {} } } as unknown as ServerRequest,
      tokenCountFn: charTokens,
      ...budget,
    });
    const messages: BaseMessage[] = [new HumanMessage(`${fileContext ?? ''}\n\n${typed}`)];
    const instructionTokens =
      charTokens([instructions, ...mcpServerInstructions].join('\n\n')) +
      charTokens(JSON.stringify(toolDefinitions));

    const { context } = createPruneMessages({
      startIndex: messages.length,
      tokenCounter,
      maxTokens: agent.maxContextTokens,
      indexTokenCountMap: { '0': tokenCounter(messages[0]) },
      getInstructionTokens: () => instructionTokens,
    })({ messages });

    expect(context).toHaveLength(1);
    expect(context[0].content).toContain(typed);
  });
});

describe('exclusive attachments against the real pruner', () => {
  const charTokens = (text: string) => Math.ceil(text.length / 4);
  const tokenCounter = (message: BaseMessage): number =>
    charTokens(typeof message.content === 'string' ? message.content : '');
  const makeFile = (file_id: string, tokens: number) =>
    ({
      file_id,
      filename: `${file_id}.txt`,
      bytes: 0,
      source: FileSources.text,
      text: `${file_id} `.padEnd(tokens * 4, 'x'),
    }) as IMongoFile;
  const req = { body: {}, config: { fileConfig: {} } } as unknown as ServerRequest;
  const instructions = 'i'.repeat(20_000 * 4);
  const toolDefinitions = [
    { name: 'mcp_search', description: 'd'.repeat(10_000 * 4 - 56), parameters: {} },
  ];
  const typed = 'Compare the attached files.';
  const agent = { maxContextTokens: 128_000, instructions, toolDefinitions };

  /** Scoped text joins the system prompt as run context; shared text joins the user turn. */
  function prune(scopedContext: string, sharedContext = '') {
    const messages: BaseMessage[] = [
      new HumanMessage(sharedContext ? `${sharedContext}\n\n${typed}` : typed),
    ];
    const instructionTokens =
      charTokens([instructions, scopedContext].join('\n\n')) +
      charTokens(JSON.stringify(toolDefinitions));
    return createPruneMessages({
      startIndex: messages.length,
      tokenCounter,
      maxTokens: agent.maxContextTokens,
      indexTokenCountMap: { '0': tokenCounter(messages[0]) },
      getInstructionTokens: () => instructionTokens,
    })({ messages }).context;
  }

  it('keeps the user turn with two exclusive 120k attachments', async () => {
    const files = [makeFile('first', 120_000), makeFile('second', 120_000)];

    const scoped = await buildAgentScopedContext({
      agentIds: ['primary'],
      attachmentsByAgentId: new Map([['primary', files]]),
      budgetAgentsById: new Map([['primary', agent]]),
      text: typed,
      req,
      tokenCountFn: charTokens,
    });
    const scopedContext = scoped.get('primary') ?? '';

    expect(scopedContext).toContain('[Attachment truncated: "first.txt"');
    const context = prune(scopedContext);
    expect(context).toHaveLength(1);
    expect(context[0].content).toContain(typed);
  });

  it('splits one budget between the shared and the exclusive text of the same agent', async () => {
    const shared = makeFile('shared', 120_000);
    const exclusive = makeFile('exclusive', 120_000);

    const [budget, scoped] = await Promise.all([
      resolveFileContextBudget({
        agent,
        maxContextTokens: agent.maxContextTokens,
        text: typed,
        peerAttachments: [exclusive],
        tokenCountFn: charTokens,
      }),
      buildAgentScopedContext({
        agentIds: ['primary'],
        attachmentsByAgentId: new Map([['primary', [shared, exclusive]]]),
        sharedRunAttachmentIds: new Set(['shared']),
        sharedAttachments: [shared],
        budgetAgentsById: new Map([['primary', agent]]),
        text: typed,
        req,
        tokenCountFn: charTokens,
      }),
    ]);
    const sharedContext = await extractFileContext({
      attachments: [shared],
      req,
      tokenCountFn: charTokens,
      ...budget,
    });

    const context = prune(scoped.get('primary') ?? '', sharedContext ?? '');
    expect(context).toHaveLength(1);
    expect(context[0].content).toContain(typed);
  });
});
