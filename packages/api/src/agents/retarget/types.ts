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
 * `model_parameters` is never sent: the API replaces it whole, so sending it could overwrite a
 * parameter an editor saved after our read.
 */
export interface AgentModelUpdate {
  provider: string;
  model: string;
}

/**
 * The revision a write was decided on, sent as the PATCH's `expected` precondition: the server
 * applies the write only if the agent still has this revision, provider and model, atomically.
 * A write that arrives late (a timed-out request still running) therefore cannot land on a
 * revision it never saw. See docs/agent-update-precondition.md.
 */
export interface AgentRevision {
  updatedAt: string;
  version: number;
  provider: string;
  model: string | null;
}

/** `GET /api/models`: model names served per endpoint by the stack. */
export type ModelCatalog = Record<string, string[]>;

export interface RetargetReader {
  getAgent(id: string): Promise<AgentSnapshot | null>;
  getCatalog(): Promise<ModelCatalog>;
}

/** An agent read that also tells whether the server that answered checks the precondition. */
export interface AgentRead {
  agent: AgentSnapshot | null;
  /** The response announced `X-Agent-Precondition: supported`. */
  preconditionSupported: boolean;
}

export interface RetargetGateway extends RetargetReader {
  updateAgent(id: string, update: AgentModelUpdate, expected: AgentRevision): Promise<void>;
  /**
   * The read that comes right before every PATCH: the same `GET /expanded`, plus whether the
   * server that answered announced the precondition. Each write is decided on its own read, so
   * a server swapped mid-run (a mixed pool, an image rolled back) is found before the write.
   */
  readAgent(id: string): Promise<AgentRead>;
}

/**
 * - `transient`: nothing was applied (or it was a read); safe to retry.
 * - `uncertain`: a write may or may not have landed; re-read before deciding.
 * - `rejected`: the server refused the request (validation, ACL, auth, a failed precondition);
 *   nothing was applied; never retry.
 * - `unprotected`: the write landed but the server did not confirm it checked the precondition
 *   (a server without conditional updates); stop the run.
 */
export type GatewayErrorKind = 'transient' | 'uncertain' | 'rejected' | 'unprotected';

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
  | 'verify_failed'
  | 'resolved';

/** One JSON line of the before/after trail. */
export interface TrailRecord {
  at: string;
  /** `resolve`: an operator recorded that a failure needing manual review was dealt with. */
  mode: 'plan' | 'apply' | 'rollback' | 'verify' | 'resolve';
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
