/** A provider/model pair as the agent document stores it. */
export interface ModelRef {
  provider: string;
  model: string;
}

/** One approved agent and the model it is expected to be on before the change. */
export interface RetargetEntry {
  id: string;
  from: ModelRef;
}

/** The closed, operator-supplied list for one stack. It lives outside the repository. */
export interface RetargetList {
  stack: string;
  /** The stack's base URL; the CLI refuses any other `--base-url` for this list. */
  origin: string;
  /**
   * The tenant the approved agents belong to (`null` on a stack without tenants). The session's
   * authenticated user must belong to it: agent ids are unique per tenant, not globally.
   */
  tenantId: string | null;
  target: ModelRef;
  agents: RetargetEntry[];
}

/**
 * The agent as `GET /api/agents/:id/expanded` returns it. Only the fields the engine reads are
 * typed; every other field still takes part in the preservation digest.
 */
export interface AgentSnapshot {
  id: string;
  provider?: string;
  model?: string | null;
  model_parameters?: Record<string, unknown> | null;
  tools?: string[];
  tool_resources?: Record<string, unknown> | null;
  mcpServerNames?: string[];
  actions?: string[];
  subagents?: unknown;
  edges?: unknown;
  version?: number;
  updatedAt?: string;
  [key: string]: unknown;
}

/**
 * The only write the engine performs: `PATCH /api/agents/:id` with exactly these two fields.
 * `model_parameters` is never sent: the API replaces it whole and has no compare-and-swap, so
 * sending it could overwrite a parameter an editor saved between our read and our write.
 */
export interface AgentModelUpdate {
  provider: string;
  model: string;
}

/** `GET /api/models`: model names served per endpoint by the stack. */
export type ModelCatalog = Record<string, string[]>;

export interface RetargetReader {
  getAgent(id: string): Promise<AgentSnapshot | null>;
  getCatalog(): Promise<ModelCatalog>;
}

export interface RetargetGateway extends RetargetReader {
  updateAgent(id: string, update: AgentModelUpdate): Promise<void>;
}

/**
 * - `transient`: nothing was applied (or it was a read); safe to retry.
 * - `uncertain`: a write may or may not have landed; re-read before deciding.
 * - `rejected`: the server refused the request (validation, ACL, auth); never retry.
 */
export type GatewayErrorKind = 'transient' | 'uncertain' | 'rejected';

/**
 * An error whose message was written by this module and is safe to print: it carries no
 * driver output, request headers, cookies, tokens or file content.
 */
export class RetargetSafeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetargetSafeError';
  }
}

export class RetargetGatewayError extends Error {
  readonly kind: GatewayErrorKind;
  readonly code: string;

  constructor(kind: GatewayErrorKind, code: string) {
    super(`${kind}:${code}`);
    this.name = 'RetargetGatewayError';
    this.kind = kind;
    this.code = code;
  }
}

export type FacetName = 'tools' | 'mcp' | 'files' | 'graph' | 'parameters' | 'document';

export interface FacetDigest {
  count: number;
  digest: string;
}

/**
 * What the trail records about an agent at one moment. It deliberately carries no name,
 * instructions, author, contact or file content: counts and digests only.
 */
export interface AgentObservation {
  provider: string | null;
  model: string | null;
  parameterModel: string | null;
  version: number | null;
  updatedAt: string | null;
  facets: Record<FacetName, FacetDigest>;
}

export type PlanAction = 'migrate' | 'skip' | 'block';

export interface AgentPlan {
  id: string;
  action: PlanAction;
  reasons: string[];
  warnings: string[];
  before: AgentObservation | null;
  update: AgentModelUpdate | null;
}

export type RetargetOutcome =
  | 'writing'
  | 'planned'
  | 'skipped'
  | 'blocked'
  | 'migrated'
  | 'failed'
  | 'rolled_back'
  | 'rollback_incomplete'
  | 'not_attempted'
  | 'verified'
  | 'verify_failed';

/** One JSON line of the before/after trail. */
export interface TrailRecord {
  at: string;
  mode: 'plan' | 'apply' | 'rollback' | 'verify';
  stack: string;
  origin: string;
  tenantId: string | null;
  /** Identifies the HMAC key the digests were made with, never the key itself. */
  digestKeyId: string;
  id: string;
  outcome: RetargetOutcome;
  reasons: string[];
  warnings: string[];
  from: ModelRef | null;
  target: ModelRef | null;
  before: AgentObservation | null;
  after: AgentObservation | null;
}

export type TrailSink = (record: TrailRecord) => void | Promise<void>;

export interface RetargetSummary {
  counts: Partial<Record<RetargetOutcome, number>>;
  /** True when every agent ended in a non-failure outcome for the mode. */
  ok: boolean;
  halted: boolean;
}
