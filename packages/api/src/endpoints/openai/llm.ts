import {
  EModelEndpoint,
  removeNullishValues,
  supportsAdaptiveThinking,
} from 'librechat-data-provider';
import type { BindToolsInput } from '@librechat/agents/langchain/language_models/chat_models';
import type { AzureOpenAIInput } from '@librechat/agents/langchain/openai';
import type { SettingDefinition } from 'librechat-data-provider';
import type { OpenAI } from 'openai';
import type * as t from '~/types';
import { sanitizeModelName, constructAzureURL } from '~/utils/azure';
import { isEnabled } from '~/utils/common';

type OpenAILLMConfig = Omit<Partial<t.OAIClientOptions>, 'verbosity'> &
  Omit<Partial<t.OpenAIParameters>, 'verbosity'> &
  Omit<Partial<AzureOpenAIInput>, 'verbosity'> & {
    verbosity?: string | null;
  };

export const knownOpenAIParams = new Set([
  // Constructor/Instance Parameters
  'model',
  'modelName',
  'temperature',
  'topP',
  'frequencyPenalty',
  'presencePenalty',
  'n',
  'logitBias',
  'stop',
  'stopSequences',
  'user',
  'timeout',
  'stream',
  'maxTokens',
  'maxCompletionTokens',
  'logprobs',
  'topLogprobs',
  'apiKey',
  'organization',
  'audio',
  'modalities',
  'reasoning',
  'zdrEnabled',
  'service_tier',
  'supportsStrictToolCalling',
  'useResponsesApi',
  'configuration',
  // Call-time Options
  'tools',
  'tool_choice',
  'functions',
  'function_call',
  'response_format',
  'seed',
  'stream_options',
  'parallel_tool_calls',
  'strict',
  'prediction',
  'promptIndex',
  // Responses API specific
  'text',
  'truncation',
  'include',
  'previous_response_id',
  // LangChain specific
  '__includeRawResponse',
  'maxConcurrency',
  'maxRetries',
  'verbose',
  'streaming',
  'streamUsage',
  'disableStreaming',
]);

/**
 * `gpt-5.6` rejects the sampling parameters, and the versioned exception below
 * does not cover it. Measured 2026-09-01 with a live key, one parameter per
 * request, against `/v1/chat/completions` and `/v1/responses`:
 *
 *   parameter           gpt-5.6-luna        gpt-5.4-mini
 *   temperature: 0.7    400 (only 1)        200
 *   top_p               400                 200
 *   frequency_penalty   400                 200
 *   presence_penalty    400                 200
 *   logprobs            400                 200
 *   logit_bias          400                 400
 *   n                   200 on chat         200 on chat
 *
 * So six of the seven are refused, and `n` — the one it takes — is not a
 * parameter the Responses API knows at all, which is the route a reasoning or
 * web-search request takes. Dropping the whole set is therefore right, and
 * keeps the list identical to the one the reasoning branch already uses.
 *
 * MERGE NOTE: upstream has `responsesApiRequiredPattern = /\bgpt-5\.6\b/` for
 * routing, which this fork's older base predates. Keep the two SEPARATE,
 * however identical they look today: one says which API a model must be routed
 * to, the other which sampling parameters it refuses. A future model that
 * needs the Responses API but accepts `temperature` makes them diverge, and
 * collapsing them would silently reintroduce this bug. Verify both when
 * merging. Upstream has NOT fixed the sampling side — `upstream/main` still
 * carries the unpatched condition — so this stays until a release does it.
 *
 * (Restaurado do 122be265f — o merge 0.8.6 derrubou o padrão e o gpt-5.6
 * voltou a enviar sampling params recusados com 400.)
 */
const samplingRejectedPattern = /\bgpt-5\.6\b/i;

/**
 * Note: OpenAI reasoning models (o1/o3/gpt-5) do not support temperature and
 * other sampling parameters.
 * Exception: gpt-5-chat and versioned models like gpt-5.1 DO support them.
 */
const reasoningExcludePattern = /\b(o[13]|gpt-5)(?!\.|-chat)(?:-|$)/;

/** Whether the model refuses `temperature` and the other sampling parameters. */
function excludesSamplingParams(model?: string | null): boolean {
  if (typeof model !== 'string') {
    return false;
  }
  return reasoningExcludePattern.test(model) || samplingRejectedPattern.test(model);
}

function hasReasoningParams({
  reasoning_effort,
  reasoning_summary,
}: {
  reasoning_effort?: string | null;
  reasoning_summary?: string | null;
}): boolean {
  return (
    (reasoning_effort != null && reasoning_effort !== '') ||
    (reasoning_summary != null && reasoning_summary !== '')
  );
}

const openRouterAnthropicVerbosityByEffort: Record<
  string,
  NonNullable<OpenAILLMConfig['verbosity']>
> = {
  minimal: 'low',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
};

function isStringVerbosity(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function applyVerbosityParam({
  value,
  override,
  llmConfig,
  modelKwargs,
  useOpenRouter,
}: {
  value: unknown;
  override: boolean;
  llmConfig: OpenAILLMConfig;
  modelKwargs: Record<string, unknown>;
  useOpenRouter?: boolean;
}): boolean {
  if (!isStringVerbosity(value)) {
    return false;
  }

  if (useOpenRouter && (override || llmConfig.verbosity === undefined)) {
    llmConfig.verbosity = value;
    return false;
  }

  if (useOpenRouter) {
    return false;
  }

  if (!override && modelKwargs.verbosity !== undefined) {
    return true;
  }

  modelKwargs.verbosity = value;
  return true;
}

function isOpenRouterAnthropicAdaptiveModel(model?: string | null): boolean {
  if (typeof model !== 'string') {
    return false;
  }
  const normalizedModel = normalizeOpenRouterModel(model);
  return normalizedModel.startsWith('anthropic/') && supportsAdaptiveThinking(model);
}

function normalizeOpenRouterModel(model: string): string {
  return model.toLowerCase().replace(/^~/, '');
}

function isOpenRouterClaude46Model(model: string): boolean {
  const normalizedModel = normalizeOpenRouterModel(model);
  return (
    /claude[-.](?:opus|sonnet)[-.]4[-.]6/.test(normalizedModel) ||
    /claude[-.]4[-.]6[-.](?:opus|sonnet)/.test(normalizedModel)
  );
}

function getOpenRouterAnthropicVerbosity(
  reasoningEffort?: string | null,
  model?: string | null,
): OpenAILLMConfig['verbosity'] | undefined {
  if (!reasoningEffort) {
    return undefined;
  }
  const verbosity = openRouterAnthropicVerbosityByEffort[reasoningEffort];
  if (verbosity !== 'xhigh' || typeof model !== 'string') {
    return verbosity;
  }
  return isOpenRouterClaude46Model(model) ? 'max' : 'xhigh';
}

function applyOpenRouterReasoningConfig({
  model,
  llmConfig,
  modelKwargs,
  reasoningEffort,
}: {
  model?: string | null;
  llmConfig: OpenAILLMConfig;
  modelKwargs: Record<string, unknown>;
  reasoningEffort?: string | null;
}): boolean {
  if (!hasReasoningParams({ reasoning_effort: reasoningEffort })) {
    llmConfig.include_reasoning = true;
    return false;
  }

  if (!isOpenRouterAnthropicAdaptiveModel(model)) {
    modelKwargs.reasoning = { effort: reasoningEffort };
    return true;
  }

  const adaptiveVerbosity = getOpenRouterAnthropicVerbosity(reasoningEffort, model);
  if (adaptiveVerbosity != null && llmConfig.verbosity == null) {
    llmConfig.verbosity = adaptiveVerbosity;
  }

  if (reasoningEffort === 'none') {
    llmConfig.include_reasoning = false;
    return false;
  }

  modelKwargs.reasoning = { enabled: true };
  return true;
}

function getModelKwargsText(modelKwargs: Record<string, unknown>): Record<string, unknown> {
  const { text } = modelKwargs;
  if (text == null || typeof text !== 'object' || Array.isArray(text)) {
    return {};
  }
  return text as Record<string, unknown>;
}

function applyResponsesVerbosity({
  llmConfig,
  modelKwargs,
  useOpenRouter,
}: {
  llmConfig: OpenAILLMConfig;
  modelKwargs: Record<string, unknown>;
  useOpenRouter?: boolean;
}): boolean {
  if (llmConfig.useResponsesApi !== true) {
    return false;
  }

  if (useOpenRouter && llmConfig.verbosity) {
    modelKwargs.text = {
      ...getModelKwargsText(modelKwargs),
      verbosity: llmConfig.verbosity,
    };
    delete llmConfig.verbosity;
    return true;
  }

  if (!useOpenRouter && modelKwargs.verbosity) {
    modelKwargs.text = {
      ...getModelKwargsText(modelKwargs),
      verbosity: modelKwargs.verbosity,
    };
    delete modelKwargs.verbosity;
    return true;
  }

  return false;
}

/**
 * Extracts default parameters from customParams.paramDefinitions
 * @param paramDefinitions - Array of parameter definitions with key and default values
 * @returns Record of default parameters
 */
export function extractDefaultParams(
  paramDefinitions?: Partial<SettingDefinition>[],
): Record<string, unknown> | undefined {
  if (!paramDefinitions || !Array.isArray(paramDefinitions)) {
    return undefined;
  }

  const defaults: Record<string, unknown> = {};
  for (let i = 0; i < paramDefinitions.length; i++) {
    const param = paramDefinitions[i];
    if (param.key !== undefined && param.default !== undefined) {
      defaults[param.key] = param.default;
    }
  }
  return defaults;
}

/**
 * Applies default parameters to the target object only if the field is undefined
 * @param target - The target object to apply defaults to
 * @param defaults - Record of default parameter values
 */
export function applyDefaultParams(
  target: Record<string, unknown>,
  defaults: Record<string, unknown>,
) {
  for (const [key, value] of Object.entries(defaults)) {
    if (target[key] === undefined) {
      target[key] = value;
    }
  }
}

export function getOpenAILLMConfig({
  azure,
  apiKey,
  baseURL,
  endpoint,
  streaming,
  addParams,
  dropParams,
  defaultParams,
  useOpenRouter,
  modelOptions: _modelOptions,
}: {
  apiKey: string;
  streaming: boolean;
  baseURL?: string | null;
  endpoint?: EModelEndpoint | string | null;
  modelOptions: Partial<t.OpenAIParameters>;
  addParams?: Record<string, unknown>;
  dropParams?: string[];
  defaultParams?: Record<string, unknown>;
  useOpenRouter?: boolean;
  azure?: false | t.AzureOptions;
}): Pick<t.LLMConfigResult, 'llmConfig' | 'tools'> & {
  azure?: t.AzureOptions;
} {
  /** Clean empty strings from model options (e.g., temperature: "" should be removed) */
  const cleanedModelOptions = removeNullishValues(
    _modelOptions,
    true,
  ) as Partial<t.OpenAIParameters>;

  const {
    reasoning_effort,
    reasoning_summary,
    verbosity,
    web_search,
    promptCache,
    frequency_penalty,
    presence_penalty,
    ...modelOptions
  } = cleanedModelOptions as Partial<t.OpenAIParameters & { promptCache?: boolean }>;

  const llmConfig = Object.assign(
    {
      streaming,
      model: modelOptions.model ?? '',
    },
    modelOptions,
  ) as OpenAILLMConfig;

  if (frequency_penalty != null) {
    llmConfig.frequencyPenalty = frequency_penalty;
  }
  if (presence_penalty != null) {
    llmConfig.presencePenalty = presence_penalty;
  }

  const modelKwargs: Record<string, unknown> = {};
  let hasModelKwargs = false;

  if (verbosity != null && verbosity !== '' && useOpenRouter) {
    llmConfig.verbosity = verbosity;
  } else if (verbosity != null && verbosity !== '') {
    modelKwargs.verbosity = verbosity;
    hasModelKwargs = true;
  }

  let enableWebSearch = web_search;
  let enablePromptCache = promptCache;

  /** Apply defaultParams first - only if fields are undefined */
  if (defaultParams && typeof defaultParams === 'object') {
    for (const [key, value] of Object.entries(defaultParams)) {
      if (key === 'web_search') {
        if (enableWebSearch === undefined && typeof value === 'boolean') {
          enableWebSearch = value;
        }
        continue;
      }
      if (key === 'promptCache') {
        if (enablePromptCache === undefined && typeof value === 'boolean') {
          enablePromptCache = value;
        }
        continue;
      }
      if (key === 'verbosity') {
        hasModelKwargs =
          applyVerbosityParam({
            value,
            override: false,
            llmConfig,
            modelKwargs,
            useOpenRouter,
          }) || hasModelKwargs;
        continue;
      }

      if (knownOpenAIParams.has(key)) {
        applyDefaultParams(llmConfig as Record<string, unknown>, { [key]: value });
      } else {
        /** Apply to modelKwargs if not a known param */
        if (modelKwargs[key] === undefined) {
          modelKwargs[key] = value;
          hasModelKwargs = true;
        }
      }
    }
  }

  /** Apply addParams - can override defaultParams */
  if (addParams && typeof addParams === 'object') {
    for (const [key, value] of Object.entries(addParams)) {
      if (key === 'web_search') {
        if (typeof value === 'boolean') {
          enableWebSearch = value;
        }
        continue;
      }
      if (key === 'promptCache') {
        if (typeof value === 'boolean') {
          enablePromptCache = value;
        }
        continue;
      }
      if (key === 'verbosity') {
        hasModelKwargs =
          applyVerbosityParam({
            value,
            override: true,
            llmConfig,
            modelKwargs,
            useOpenRouter,
          }) || hasModelKwargs;
        continue;
      }
      if (knownOpenAIParams.has(key)) {
        (llmConfig as Record<string, unknown>)[key] = value;
      } else {
        hasModelKwargs = true;
        modelKwargs[key] = value;
      }
    }
  }

  if (useOpenRouter) {
    /**
     * OpenRouter uses a `reasoning` object — `summary` is not supported.
     * ChatOpenRouter treats `reasoning` and `include_reasoning` as mutually exclusive:
     * `include_reasoning` is legacy compat that maps to `{ enabled: true }` only when
     * no `reasoning` object is present, so we intentionally omit it here.
     */
    hasModelKwargs =
      applyOpenRouterReasoningConfig({
        reasoningEffort: reasoning_effort,
        model: modelOptions.model,
        modelKwargs,
        llmConfig,
      }) || hasModelKwargs;
  } else if (
    hasReasoningParams({ reasoning_effort, reasoning_summary }) &&
    (llmConfig.useResponsesApi === true ||
      (endpoint !== EModelEndpoint.openAI && endpoint !== EModelEndpoint.azureOpenAI))
  ) {
    llmConfig.reasoning = removeNullishValues(
      {
        effort: reasoning_effort,
        summary: reasoning_summary,
      },
      true,
    ) as OpenAI.Reasoning;
  } else if (hasReasoningParams({ reasoning_effort })) {
    llmConfig.reasoning_effort = reasoning_effort;
  }

  if (llmConfig.max_tokens != null) {
    llmConfig.maxTokens = llmConfig.max_tokens;
    delete llmConfig.max_tokens;
  }

  const tools: BindToolsInput[] = [];

  /** Check if web_search should be disabled via dropParams */
  if (dropParams && dropParams.includes('web_search')) {
    enableWebSearch = false;
  }
  if (dropParams && dropParams.includes('promptCache')) {
    enablePromptCache = false;
  }

  if (useOpenRouter && enableWebSearch) {
    /**
     * OpenRouter expects web search as a plugins parameter. Merge rather than
     * assign: `plugins` is not a known OpenAI param, so an operator setting one
     * through `addParams` (a `file-parser` engine, say) already lands it in
     * modelKwargs — and an assignment here drops it with no error.
     *
     * The `web` plugin is not appended when the operator already declared one;
     * entries with any other id are passed through untouched, duplicates
     * included. This is not a general dedup pass.
     *
     * A non-array `plugins` is wrapped rather than discarded: `plugins:` with a
     * mapping under it instead of a `-` list is one indentation away from the
     * correct YAML, and dropping it silently would be the same failure this
     * merge exists to remove.
     *
     * (Restaurado do 122be265f — o merge 0.8.6 trouxe a atribuição simples.)
     */
    const raw = modelKwargs.plugins;
    const configured: unknown[] = [];
    if (Array.isArray(raw)) {
      configured.push(...raw);
    } else if (raw != null) {
      configured.push(raw);
    }
    const isWeb = (p: unknown): boolean =>
      typeof p === 'object' && p !== null && (p as { id?: unknown }).id === 'web';
    if (!configured.some(isWeb)) {
      configured.push({ id: 'web' });
    }
    modelKwargs.plugins = configured;
    hasModelKwargs = true;
  } else if (enableWebSearch) {
    /** Standard OpenAI web search uses tools API */
    llmConfig.useResponsesApi = true;
    tools.push({ type: 'web_search' });
  }
  if (useOpenRouter && enablePromptCache === true) {
    llmConfig.promptCache = true;
  }

  /** DeepSeek thinking-mode requires `reasoning_content` replay on tool turns (#13366). */
  if (
    typeof modelOptions.model === 'string' &&
    /^deepseek(?:[-/]|$)/i.test(modelOptions.model.replace(/^~/, ''))
  ) {
    llmConfig.includeReasoningContent = true;
  }

  /**
   * Note: OpenAI reasoning models (o1/o3/gpt-5) do not support temperature and
   * other sampling parameters; gpt-5.6 refuses the same set even being a
   * versioned model — the measurement block above `excludesSamplingParams`.
   * Exception: gpt-5-chat and versioned models like gpt-5.1 DO support them.
   */
  if (excludesSamplingParams(modelOptions.model)) {
    const reasoningExcludeParams = [
      'frequencyPenalty',
      'presencePenalty',
      'temperature',
      'topP',
      'logitBias',
      'n',
      'logprobs',
    ];

    const updatedDropParams = dropParams || [];
    const combinedDropParams = [...new Set([...updatedDropParams, ...reasoningExcludeParams])];

    combinedDropParams.forEach((param) => {
      if (param in llmConfig) {
        delete llmConfig[param as keyof t.OAIClientOptions];
      }
    });
  } else if (modelOptions.model && /gpt-4o.*search/.test(modelOptions.model as string)) {
    /**
     * Note: OpenAI Web Search models do not support any known parameters besides `max_tokens`
     */
    const searchExcludeParams = [
      'frequency_penalty',
      'presence_penalty',
      'reasoning',
      'reasoning_effort',
      'temperature',
      'top_p',
      'top_k',
      'stop',
      'logit_bias',
      'seed',
      'response_format',
      'n',
      'logprobs',
      'user',
    ];

    const updatedDropParams = dropParams || [];
    const combinedDropParams = [...new Set([...updatedDropParams, ...searchExcludeParams])];

    combinedDropParams.forEach((param) => {
      if (param in llmConfig) {
        delete llmConfig[param as keyof t.OAIClientOptions];
      }
    });
  } else if (dropParams && Array.isArray(dropParams)) {
    dropParams.forEach((param) => {
      if (param in llmConfig) {
        delete llmConfig[param as keyof t.OAIClientOptions];
      }
    });
  }

  hasModelKwargs =
    applyResponsesVerbosity({
      llmConfig,
      modelKwargs,
      useOpenRouter,
    }) || hasModelKwargs;

  if (
    llmConfig.model &&
    /\bgpt-[5-9](?:\.\d+)?\b/i.test(llmConfig.model) &&
    llmConfig.maxTokens != null
  ) {
    const paramName =
      llmConfig.useResponsesApi === true ? 'max_output_tokens' : 'max_completion_tokens';
    modelKwargs[paramName] = llmConfig.maxTokens;
    delete llmConfig.maxTokens;
    hasModelKwargs = true;
  }

  if (hasModelKwargs) {
    llmConfig.modelKwargs = modelKwargs;
  }

  if (!azure) {
    llmConfig.apiKey = apiKey;
    return { llmConfig, tools };
  }

  const useModelName = isEnabled(process.env.AZURE_USE_MODEL_AS_DEPLOYMENT_NAME);
  const updatedAzure = { ...azure };
  updatedAzure.azureOpenAIApiDeploymentName = useModelName
    ? sanitizeModelName(llmConfig.model || '')
    : azure.azureOpenAIApiDeploymentName;

  if (process.env.AZURE_OPENAI_DEFAULT_MODEL) {
    llmConfig.model = process.env.AZURE_OPENAI_DEFAULT_MODEL;
  }

  const constructAzureOpenAIBasePath = () => {
    if (!baseURL) {
      return;
    }
    const azureURL = constructAzureURL({
      baseURL,
      azureOptions: updatedAzure,
    });
    updatedAzure.azureOpenAIBasePath = azureURL.split(
      `/${updatedAzure.azureOpenAIApiDeploymentName}`,
    )[0];
  };

  constructAzureOpenAIBasePath();
  Object.assign(llmConfig, updatedAzure);

  const constructAzureResponsesApi = () => {
    if (!llmConfig.useResponsesApi) {
      return;
    }

    delete llmConfig.azureOpenAIApiDeploymentName;
    delete llmConfig.azureOpenAIApiInstanceName;
    delete llmConfig.azureOpenAIApiVersion;
    delete llmConfig.azureOpenAIBasePath;
    delete llmConfig.azureOpenAIApiKey;
    llmConfig.apiKey = apiKey;
  };

  constructAzureResponsesApi();

  llmConfig.model = updatedAzure.azureOpenAIApiDeploymentName;
  return { llmConfig, tools, azure: updatedAzure };
}
