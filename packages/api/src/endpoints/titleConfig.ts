import { Providers, TitleMethod } from '@librechat/agents';
import { Constants, EModelEndpoint } from 'librechat-data-provider';
import type { ClientOptions, OpenAIClientOptions } from '@librechat/agents';
import type { AppConfig } from '@librechat/data-schemas';
import type { TEndpoint } from 'librechat-data-provider';
import type { RequestBody, ServerRequest, EndpointDbMethods, EndpointTokenConfig } from '~/types';
import { isAnthropicVertexEnabled } from './anthropic/vertex';
import { resolveHeaders, createSafeUser } from '~/utils/env';
import { DEFAULT_TITLE_PROMPT } from '~/prompts/title';
import { omitTitleOptions } from '~/agents/client';
import { getProviderConfig } from './config';

/** Mutable view of the title client options as resolved/manipulated below. */
type TitleClientOptions = ClientOptions & {
  model?: string;
  maxTokens?: number;
  json?: boolean;
  azureOpenAIApiInstanceName?: string;
  modelKwargs?: { max_completion_tokens?: number; max_output_tokens?: number; model?: string };
  configuration?: OpenAIClientOptions['configuration'];
};

/**
 * The model the title is billed on: the one the endpoint actually runs, so an
 * `addParams.model` override wins over `titleModel`. The exception is a wire model
 * that is a deployment name, which no price table knows: then the requested name
 * is billed instead.
 */
const getBilledTitleModel = (
  requested: string | undefined,
  effective: string | undefined,
  wireIsDeployment: boolean,
): string | undefined =>
  (wireIsDeployment ? requested || effective : effective || requested) || undefined;

/**
 * Whether `llmConfig.model` was replaced by a deployment name, mirroring the providers:
 * - Azure (`getOpenAIConfig`): only with Azure client options, which serverless groups
 *   do not get, and not for first-party Responses models, whose identity stays in
 *   `model` with the deployment moved to `modelKwargs.model`;
 * - Anthropic on Vertex (`getLLMConfig`): always mapped through `vertexConfig`.
 */
const isDeploymentWireModel = (
  endpoint: string,
  options: { azureOptions?: unknown },
  clientOptions: TitleClientOptions,
  appConfig: AppConfig,
): boolean => {
  if (endpoint === EModelEndpoint.azureOpenAI) {
    return options.azureOptions != null && clientOptions.modelKwargs?.model == null;
  }
  return endpoint === EModelEndpoint.anthropic && isAnthropicVertexEnabled(appConfig);
};

export interface ResolveTitleConfigParams {
  req: ServerRequest;
  appConfig: AppConfig;
  /** Endpoint the conversation/agent ran on. */
  endpoint: string;
  /** Resolved model name to title with (agent.model / conversation.model). */
  model?: string | null;
  /** Fallback provider when none is resolved (agent.provider / conversation.endpoint). */
  provider?: string;
  db: EndpointDbMethods;
  /** Request body used to resolve dynamic custom-endpoint headers. */
  headersBody?: RequestBody;
}

export interface ResolvedTitleConfig {
  provider: string;
  clientOptions: ClientOptions;
  /** Model the title is generated with; its usage is billed on it. */
  model?: string;
  /** Price card of the endpoint that generates the title, when it declares one. */
  endpointTokenConfig?: EndpointTokenConfig;
  titleMethod?: TitleMethod;
  titlePrompt?: string;
  titlePromptTemplate?: string;
}

/**
 * Resolves the provider/model/options used for conversation title generation,
 * honoring per-endpoint `titleConvo`/`titleEndpoint`/`titleModel`/`titleMethod`/
 * `titlePrompt`/`titlePromptTemplate` settings from the app config.
 *
 * Used by on-demand title regeneration (`generateConversationTitle`). The live
 * auto-title path (`AgentClient#titleConvo`) still resolves its own copy inline.
 * Returns `null` when title generation is disabled for the endpoint.
 */
export async function resolveTitleConfig(
  params: ResolveTitleConfigParams,
): Promise<ResolvedTitleConfig | null> {
  const { req, appConfig, model, db, headersBody } = params;
  let endpoint = params.endpoint;

  let titleProviderConfig = getProviderConfig({ provider: endpoint, appConfig });

  const endpointConfig: Partial<TEndpoint> | undefined =
    appConfig.endpoints?.all ??
    appConfig.endpoints?.[endpoint as keyof AppConfig['endpoints']] ??
    titleProviderConfig.customEndpointConfig;

  if (endpointConfig?.titleConvo === false) {
    return null;
  }

  if (endpointConfig?.titleEndpoint && endpointConfig.titleEndpoint !== endpoint) {
    try {
      titleProviderConfig = getProviderConfig({
        provider: endpointConfig.titleEndpoint,
        appConfig,
      });
      endpoint = endpointConfig.titleEndpoint;
    } catch {
      endpoint = params.endpoint;
      titleProviderConfig = getProviderConfig({ provider: endpoint, appConfig });
    }
  }

  const modelParameters: { model?: string } = { model: model ?? undefined };
  if (
    endpointConfig &&
    endpointConfig.titleModel &&
    endpointConfig.titleModel !== Constants.CURRENT_MODEL
  ) {
    modelParameters.model = endpointConfig.titleModel;
  }

  const options = await titleProviderConfig.getOptions({
    req,
    endpoint,
    model_parameters: modelParameters,
    db,
  });

  const llmConfig = options.llmConfig as TitleClientOptions | undefined;
  let provider = options.provider ?? titleProviderConfig.overrideProvider ?? params.provider ?? '';
  if (endpoint === EModelEndpoint.azureOpenAI && llmConfig?.azureOpenAIApiInstanceName == null) {
    provider = Providers.OPENAI;
  } else if (
    endpoint === EModelEndpoint.azureOpenAI &&
    llmConfig?.azureOpenAIApiInstanceName != null &&
    provider !== Providers.AZURE
  ) {
    provider = Providers.AZURE;
  }

  let clientOptions: TitleClientOptions = { ...(options.llmConfig as TitleClientOptions) };
  if (options.configOptions) {
    clientOptions.configuration = options.configOptions;
  }

  if (clientOptions.maxTokens != null) {
    delete clientOptions.maxTokens;
  }
  if (clientOptions.modelKwargs?.max_completion_tokens != null) {
    delete clientOptions.modelKwargs.max_completion_tokens;
  }
  if (clientOptions.modelKwargs?.max_output_tokens != null) {
    delete clientOptions.modelKwargs.max_output_tokens;
  }

  clientOptions = Object.fromEntries(
    Object.entries(clientOptions).filter(([key]) => !omitTitleOptions.has(key)),
  ) as TitleClientOptions;

  if (
    provider === Providers.GOOGLE &&
    (endpointConfig?.titleMethod === TitleMethod.FUNCTIONS ||
      endpointConfig?.titleMethod === TitleMethod.STRUCTURED)
  ) {
    clientOptions.json = true;
  }

  if (clientOptions.configuration?.defaultHeaders != null) {
    clientOptions.configuration.defaultHeaders = resolveHeaders({
      headers: clientOptions.configuration.defaultHeaders as Record<string, string>,
      user: createSafeUser(req.user),
      body: headersBody,
    });
  }

  return {
    provider,
    clientOptions: clientOptions as ClientOptions,
    model: getBilledTitleModel(
      modelParameters.model,
      clientOptions.model,
      isDeploymentWireModel(endpoint, options, clientOptions, appConfig),
    ),
    endpointTokenConfig: options.endpointTokenConfig,
    titleMethod: endpointConfig?.titleMethod as TitleMethod | undefined,
    titlePrompt: endpointConfig?.titlePrompt ?? DEFAULT_TITLE_PROMPT,
    titlePromptTemplate: endpointConfig?.titlePromptTemplate,
  };
}
