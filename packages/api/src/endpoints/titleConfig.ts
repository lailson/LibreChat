import { logger } from '@librechat/data-schemas';
import { Providers, TitleMethod } from '@librechat/agents';
import { Constants, EModelEndpoint } from 'librechat-data-provider';
import type { ClientOptions, OpenAIClientOptions } from '@librechat/agents';
import type { AppConfig } from '@librechat/data-schemas';
import type { TEndpoint } from 'librechat-data-provider';
import type { RequestBody, ServerRequest, EndpointDbMethods, EndpointTokenConfig } from '~/types';
import { resolveRequestTenantId } from '~/middleware/tenant';
import { resolveConfigHeaders } from '~/utils/headers';
import { getSafeErrorMetadata } from '~/utils/errors';
import { omitTitleOptions } from '~/agents/client';
import { createSafeUser } from '~/utils/env';
import { getProviderConfig } from './config';
import { getBilledModel } from './billed';

/** Mutable view of the title client options as resolved/manipulated below. */
type TitleClientOptions = ClientOptions & {
  model?: string;
  modelName?: string;
  maxTokens?: number;
  json?: boolean;
  azureOpenAIApiInstanceName?: string;
  modelKwargs?: { max_completion_tokens?: number; max_output_tokens?: number };
  configuration?: OpenAIClientOptions['configuration'];
  clientOptions?: { defaultHeaders?: unknown };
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
  endpoint: string;
  provider: string;
  clientOptions: ClientOptions;
  /** Model the title is generated with; its usage is billed on it. */
  model?: string;
  /** Price card of the endpoint that generates the title, when it declares one. */
  endpointTokenConfig?: EndpointTokenConfig;
  /** True when the title runs on the requested endpoint (no `titleEndpoint` switch),
   *  so an `undefined` card may still inherit the caller's own. */
  sameEndpoint: boolean;
  titleMethod?: TitleMethod;
  /** As configured; each caller picks its own default when unset. */
  titlePrompt?: string;
  titlePromptTemplate?: string;
}

/**
 * Resolves the provider/model/options used for conversation title generation,
 * honoring per-endpoint `titleConvo`/`titleEndpoint`/`titleModel`/`titleMethod`/
 * `titlePrompt`/`titlePromptTemplate` settings from the app config.
 *
 * Single source for both title paths — the live auto-title (`AgentClient#titleConvo`)
 * and on-demand regeneration (`generateConversationTitle`) — so both bill the same
 * model against the same price card. Returns `null` when title generation is
 * disabled for the endpoint.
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

  if (!endpointConfig) {
    logger.debug(`[resolveTitleConfig] No endpoint config for "${endpoint}"`);
  }

  if (endpointConfig?.titleConvo === false) {
    logger.debug(`[resolveTitleConfig] Title generation disabled for endpoint "${endpoint}"`);
    return null;
  }

  if (endpointConfig?.titleEndpoint && endpointConfig.titleEndpoint !== endpoint) {
    try {
      titleProviderConfig = getProviderConfig({
        provider: endpointConfig.titleEndpoint,
        appConfig,
      });
      endpoint = endpointConfig.titleEndpoint;
    } catch (error) {
      logger.warn(
        `[resolveTitleConfig] Error getting title endpoint config for "${endpointConfig.titleEndpoint}", falling back to default`,
        getSafeErrorMetadata(error),
      );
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

  /** `omitTitleOptions` drops the Anthropic `clientOptions` carrier, which holds client
   *  CONSTRUCTION options: gateway `defaultHeaders` and, for user-provided base URLs,
   *  the SSRF-safe `fetchOptions` — so restore it whenever it exists, as the activity
   *  labels do. The SAME object, not a copy: the Vertex `createClient` closure from
   *  `getLLMConfig` closes over it, so header resolution must mutate it. */
  const anthropicClientOptions = clientOptions.clientOptions;

  clientOptions = Object.fromEntries(
    Object.entries(clientOptions).filter(([key]) => !omitTitleOptions.has(key)),
  ) as TitleClientOptions;

  if (anthropicClientOptions != null && clientOptions.clientOptions == null) {
    clientOptions.clientOptions = anthropicClientOptions;
  }

  if (
    provider === Providers.GOOGLE &&
    (endpointConfig?.titleMethod === TitleMethod.FUNCTIONS ||
      endpointConfig?.titleMethod === TitleMethod.STRUCTURED)
  ) {
    clientOptions.json = true;
  }

  /** OpenAI `configuration.defaultHeaders`, Anthropic `clientOptions.defaultHeaders`
   *  (restored above) and Google `customHeaders`. */
  resolveConfigHeaders({
    llmConfig: clientOptions,
    user: createSafeUser(req.user),
    tenantId: resolveRequestTenantId(req),
    body: headersBody,
  });

  return {
    endpoint,
    provider,
    clientOptions: clientOptions as ClientOptions,
    /** What the endpoint runs (`addParams`/`dropParams` applied), unless the provider
     *  reports that the wire model is not what runs or no price table knows it. */
    model: getBilledModel(clientOptions, options.billingModel, modelParameters.model),
    endpointTokenConfig: options.endpointTokenConfig,
    sameEndpoint: endpoint === params.endpoint,
    titleMethod: endpointConfig?.titleMethod as TitleMethod | undefined,
    titlePrompt: endpointConfig?.titlePrompt,
    titlePromptTemplate: endpointConfig?.titlePromptTemplate,
  };
}
