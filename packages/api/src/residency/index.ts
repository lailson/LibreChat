import { unlink } from 'node:fs/promises';
import { Tools, Constants, isActionTool, splitMCPToolKey } from 'librechat-data-provider';
import type { NextFunction, Request, Response } from 'express';
import type { TCustomConfig } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import { UploadPermissionError } from '../files/upload/errors';

type ResidencyConfig = { config?: Pick<TCustomConfig, 'residency'> };
type ResidencyPolicy = NonNullable<NonNullable<TCustomConfig['residency']>['regions']>['eu'];
export interface ResidencyMetadata {
  residency?: {
    region: 'eu';
    warnings: { code: 'residency_tools_blocked'; capabilities: ResidencyCapability[] }[];
  };
}
export type ResidencyCapability =
  | 'web_search'
  | 'execute_code'
  | 'file_search'
  | 'speech'
  | 'actions'
  | 'mcp'
  | 'outsideAgents';

/** Request-local context shared with children, never stored on the conversation. */
export interface ResidencyTurn {
  endpoint: string;
  blocked: ResidencyCapability[];
}

export function resolveRegion(
  appConfig: ResidencyConfig | undefined,
  endpoint?: string | null,
): 'eu' | 'outro' {
  const residency = appConfig?.config?.residency;
  return residency?.enabled === true &&
    endpoint != null &&
    residency.regions?.eu?.endpoints?.includes(endpoint) === true
    ? 'eu'
    : 'outro';
}

export function resolveRegionPolicy(
  appConfig: ResidencyConfig | undefined,
  endpoint?: string | null,
): ResidencyPolicy {
  return resolveRegion(appConfig, endpoint) === 'eu'
    ? appConfig?.config?.residency?.regions?.eu
    : undefined;
}

export function createResidencyTurn(
  appConfig: ResidencyConfig | undefined,
  endpoint?: string,
): ResidencyTurn | undefined {
  return endpoint != null && resolveRegion(appConfig, endpoint) === 'eu'
    ? { endpoint, blocked: [] }
    : undefined;
}

function recordBlocked(turn: ResidencyTurn | undefined, capability: ResidencyCapability): void {
  if (turn != null && !turn.blocked.includes(capability)) turn.blocked.push(capability);
}

/** Complete decisions for built-in tool names; additions must be classified explicitly. */
export const residencyToolDecisions: Record<
  Tools | 'ask_user_question',
  ResidencyCapability | 'local'
> = {
  [Tools.execute_code]: 'execute_code',
  [Tools.code_interpreter]: 'execute_code',
  [Tools.bash_tool]: 'execute_code',
  [Tools.read_file]: 'local',
  [Tools.file_search]: 'file_search',
  [Tools.retrieval]: 'file_search',
  [Tools.web_search]: 'web_search',
  [Tools.function]: 'actions',
  [Tools.memory]: 'local',
  [Tools.ui_resources]: 'local',
  [Tools.skill]: 'local',
  ask_user_question: 'local',
};

export function residencyAllows(
  appConfig: ResidencyConfig | undefined,
  turn: ResidencyTurn | undefined,
  capability: ResidencyCapability,
): boolean {
  const policy = resolveRegionPolicy(appConfig, turn?.endpoint);
  if (policy == null) return true;
  return capability === 'mcp' ? false : policy.tools?.[capability] === true;
}

export function filterResidencyTools(
  appConfig: ResidencyConfig | undefined,
  turn: ResidencyTurn | undefined,
  tools: string[],
): string[] {
  const policy = resolveRegionPolicy(appConfig, turn?.endpoint);
  if (policy == null) return tools;
  const allowCapability = (capability: ResidencyCapability): boolean => {
    const allowed = residencyAllows(appConfig, turn, capability);
    if (!allowed) recordBlocked(turn, capability);
    return allowed;
  };
  return tools.filter((name) => {
    if (isActionTool(name)) return allowCapability('actions');
    if (name === Constants.mcp_all || name.includes(Constants.mcp_delimiter)) {
      const [, serverName] = splitMCPToolKey(name);
      if (serverName != null && policy.tools?.mcpServers?.includes(serverName)) return true;
      recordBlocked(turn, 'mcp');
      return false;
    }
    const capability = Object.prototype.hasOwnProperty.call(residencyToolDecisions, name)
      ? residencyToolDecisions[name as Tools]
      : undefined;
    // Unclassified integrations may send data externally: explicit opt-in is required.
    if (capability == null) {
      recordBlocked(turn, 'actions');
      return false;
    }
    return capability === 'local' || allowCapability(capability);
  });
}

export function isResidencyAgentAllowed(
  appConfig: ResidencyConfig | undefined,
  turn: ResidencyTurn | undefined,
  endpoint?: string | null,
): boolean {
  if (
    resolveRegionPolicy(appConfig, turn?.endpoint) == null ||
    resolveRegion(appConfig, endpoint) === 'eu'
  )
    return true;
  const allowed = residencyAllows(appConfig, turn, 'outsideAgents');
  if (!allowed) recordBlocked(turn, 'outsideAgents');
  return allowed;
}

/** Only stable codes/categories are emitted; never agent/tool names or submitted content. */
export function buildResidencyMetadata(turn?: ResidencyTurn): ResidencyMetadata {
  return turn == null
    ? {}
    : {
        residency: {
          region: 'eu',
          warnings:
            turn.blocked.length === 0
              ? []
              : [{ code: 'residency_tools_blocked', capabilities: [...turn.blocked] }],
        },
      };
}

export function assertResidencySpeechAllowed(
  appConfig: ResidencyConfig | undefined,
  endpoint?: string | null,
): void {
  const turn = createResidencyTurn(appConfig, endpoint ?? undefined);
  if (!residencyAllows(appConfig, turn, 'speech')) {
    throw new UploadPermissionError('residency_speech_blocked');
  }
}

/** While enabled, old speech callers must supply an endpoint before any external call. */
export async function residencySpeechGate(
  req: Pick<Request, 'body' | 'file'> & { config?: ResidencyConfig },
  res: Response,
  next: NextFunction,
): Promise<void> {
  const appConfig = req.config;
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : undefined;
  const policy = resolveRegionPolicy(appConfig, endpoint);
  let error: string | undefined;
  if (appConfig?.config?.residency?.enabled === true && !endpoint) {
    error = 'residency_endpoint_required';
  } else if (policy != null && policy.tools?.speech !== true) {
    error = 'residency_speech_blocked';
  }
  if (error == null) {
    next();
    return;
  }
  if (req.file?.path) {
    await unlink(req.file.path).catch(() => undefined);
  }
  res.status(error === 'residency_endpoint_required' ? 400 : 403).json({ error });
}

/** DB/principal overrides must not redefine the deployment's residency boundary. */
export function withBaseResidency(appConfig: AppConfig, base: AppConfig): AppConfig {
  if (appConfig.config?.residency === base.config?.residency) return appConfig;
  return { ...appConfig, config: { ...appConfig.config, residency: base.config?.residency } };
}

export function applyResidencyAgentTools<T extends { tools?: string[] | null }>(
  appConfig: ResidencyConfig | undefined,
  turn: ResidencyTurn | undefined,
  agent: T,
): T {
  if (turn == null) return agent;
  return { ...agent, tools: filterResidencyTools(appConfig, turn, agent.tools ?? []) };
}

/** Reject explicit external resource uploads before code storage or embeddings. */
export function assertResidencyUploadResourceAllowed(
  appConfig: ResidencyConfig | undefined,
  endpoint: string | undefined,
  resource: string | undefined,
  mimeType: string,
): void {
  const capability =
    resource === 'execute_code' || resource === 'file_search' ? resource : undefined;
  if (
    capability == null ||
    residencyAllows(appConfig, createResidencyTurn(appConfig, endpoint), capability)
  )
    return;
  const code =
    capability === 'execute_code'
      ? 'com_error_files_code_disabled'
      : 'com_error_files_file_search_disabled';
  throw new UploadPermissionError(code, mimeType);
}
