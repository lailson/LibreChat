import {
  EModelEndpoint,
  isAgentsEndpoint,
  tQueryParamsSchema,
  isAssistantsEndpoint,
} from 'librechat-data-provider';
import type { TPreset, TConversation } from 'librechat-data-provider';
import type { ZodAny } from 'zod';
import { isEphemeralAgent } from '~/common';

/** Scopes a new chat to a project. Travels with the chat route's URL, but is not a setting. */
export const PROJECT_ID_SEARCH_PARAM = 'projectId';

/** Keys the chat route reads as a message to compose (`prompt`, or its alias `q`) and whether to
 * send it (`submit`), rather than as conversation settings. */
export const CHAT_PROMPT_SEARCH_PARAMS = {
  prompt: 'prompt',
  alias: 'q',
  submit: 'submit',
} as const;

const chatPromptKeys: string[] = Object.values(CHAT_PROMPT_SEARCH_PARAMS);

const isSettingsCandidate = (key: string) =>
  key !== PROJECT_ID_SEARCH_PARAM && !chatPromptKeys.includes(key);

/** The query's settings candidates, for `processValidSettings`: everything but the prompt keys
 * and the project. */
export function getQuerySettingsParams(searchParams: URLSearchParams): Record<string, string> {
  const queryParams: Record<string, string> = {};
  searchParams.forEach((value, key) => {
    if (isSettingsCandidate(key)) {
      queryParams[key] = value;
    }
  });
  return queryParams;
}

const parseQueryValue = (value: string) => {
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  if (!isNaN(Number(value))) {
    return Number(value);
  }
  return value;
};

/**
 * Processes and validates URL query parameters using schema definitions.
 * Extracts valid settings based on tQueryParamsSchema and handles special endpoint cases
 * for assistants and agents.
 */
export function processValidSettings(queryParams: Record<string, string>) {
  const validSettings = {} as TPreset;

  for (const [key, value] of Object.entries(queryParams)) {
    try {
      const schema = tQueryParamsSchema.shape[key] as ZodAny | undefined;
      if (schema) {
        const parsedValue = parseQueryValue(value);
        const validValue = schema.parse(parsedValue);
        validSettings[key] = validValue;
      }
    } catch (error) {
      console.warn(`Invalid value for setting ${key}:`, error);
    }
  }

  if (
    validSettings.assistant_id != null &&
    validSettings.assistant_id &&
    !isAssistantsEndpoint(validSettings.endpoint)
  ) {
    validSettings.endpoint = EModelEndpoint.assistants;
  }
  if (
    validSettings.agent_id != null &&
    validSettings.agent_id &&
    !isAgentsEndpoint(validSettings.endpoint)
  ) {
    validSettings.endpoint = EModelEndpoint.agents;
  }

  return validSettings;
}

const allowedParams = Object.keys(tQueryParamsSchema.shape);

/**
 * Only the chat intent a chat route's query holds and has yet to consume: the prompt keys and
 * the settings `processValidSettings` accepts. Anything else in the query belongs to whatever
 * put it there, and the project is the caller's to set.
 */
export function getChatIntentParams(searchParams: URLSearchParams): URLSearchParams {
  const intent = new URLSearchParams();
  searchParams.forEach((value, key) => {
    if (chatPromptKeys.includes(key) || allowedParams.includes(key)) {
      intent.append(key, value);
    }
  });
  return intent;
}

export default function createChatSearchParams(
  input: TConversation | TPreset | Record<string, string> | null,
): URLSearchParams {
  if (input == null) {
    return new URLSearchParams();
  }

  const params = new URLSearchParams();

  if (input && typeof input === 'object' && !('endpoint' in input) && !('model' in input)) {
    Object.entries(input as Record<string, string>).forEach(([key, value]) => {
      if (value != null && allowedParams.includes(key)) {
        params.set(key, value);
      }
    });
    return params;
  }

  const conversation = input as TConversation | TPreset;
  const endpoint = conversation.endpoint;
  if (conversation.spec) {
    return new URLSearchParams({ spec: conversation.spec });
  }
  if (
    isAgentsEndpoint(endpoint) &&
    conversation.agent_id &&
    !isEphemeralAgent(conversation.agent_id)
  ) {
    return new URLSearchParams({ agent_id: String(conversation.agent_id) });
  } else if (isAssistantsEndpoint(endpoint) && conversation.assistant_id) {
    return new URLSearchParams({ assistant_id: String(conversation.assistant_id) });
  } else if (isAgentsEndpoint(endpoint) && !conversation.agent_id) {
    return params;
  } else if (isAssistantsEndpoint(endpoint) && !conversation.assistant_id) {
    return params;
  }

  if (endpoint) {
    params.set('endpoint', endpoint);
  }
  if (conversation.model) {
    params.set('model', conversation.model);
  }

  const paramMap: Record<string, any> = {};
  allowedParams.forEach((key) => {
    if (key === 'agent_id' && isEphemeralAgent(conversation.agent_id)) {
      return;
    }
    if (key !== 'endpoint' && key !== 'model') {
      paramMap[key] = (conversation as any)[key];
    }
  });

  return Object.entries(paramMap).reduce((params, [key, value]) => {
    if (value != null) {
      if (Array.isArray(value)) {
        params.set(key, key === 'stop' ? value.join(',') : JSON.stringify(value));
      } else {
        params.set(key, String(value));
      }
    }

    return params;
  }, params);
}
