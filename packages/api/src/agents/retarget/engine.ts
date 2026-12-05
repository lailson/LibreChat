import type {
  ModelRef,
  AgentPlan,
  TrailSink,
  TrailRecord,
  RetargetList,
  ModelCatalog,
  AgentSnapshot,
  RetargetEntry,
  RetargetReader,
  RetargetOutcome,
  RetargetSummary,
  AgentRevision,
  RetargetGateway,
  AgentModelUpdate,
  AgentObservation,
} from './types';
import type { TrailScope } from './intent';
import {
  trailScope,
  PROBE_FAILED,
  MANUAL_REVIEW,
  reviewPending,
  pendingIntent,
  rollbackSource,
  ROLLBACK_SOURCES,
  WRITE_UNCONFIRMED,
} from './intent';
import { RetargetGatewayError, RetargetSafeError } from './types';
import { changedFacets, observe } from './fingerprint';
import { planAgent } from './checks';

const DEFAULT_READ_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 500;
/** The server applied a write without confirming it checked the precondition. */
const PRECONDITION_NOT_APPLIED = 'precondition_not_applied';

export interface RetargetOptions {
  sink: TrailSink;
  /** HMAC key for every digest; the same key must be used for plan, apply, verify, rollback. */
  digestKey: Buffer;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  readAttempts?: number;
  retryBaseMs?: number;
}

export interface ApplyOptions extends RetargetOptions {
  /**
   * The existing trail. An agent is written only if its latest `plan` record (same stack,
   * origin, tenant and key) says `planned` and the agent has not changed since; an unresolved
   * `writing` intent is reconciled before anything else.
   */
  trail: TrailRecord[];
  /** Write or verification failures tolerated before the rest of the list is left alone. */
  maxFailures?: number;
  /** Restrict the run to these ids (a canary); the list still bounds what may change. */
  only?: ReadonlySet<string>;
}

const FAILURES: ReadonlySet<RetargetOutcome> = new Set([
  'failed',
  'rolled_back',
  'rollback_incomplete',
  'verify_failed',
]);

const NOT_OK: ReadonlySet<RetargetOutcome> = new Set([...FAILURES, 'not_attempted', 'blocked']);

const PLAN_OUTCOMES: Readonly<Record<AgentPlan['action'], RetargetOutcome>> = {
  migrate: 'planned',
  skip: 'skipped',
  block: 'blocked',
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function errorCode(error: unknown): string {
  return error instanceof RetargetGatewayError ? error.code : 'unexpected';
}

export async function withReadRetry<T>(
  read: () => Promise<T>,
  options: RetargetOptions,
): Promise<T> {
  const attempts = options.readAttempts ?? DEFAULT_READ_ATTEMPTS;
  const base = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      const retryable =
        error instanceof RetargetGatewayError &&
        (error.kind === 'transient' || error.kind === 'uncertain');
      if (!retryable || attempt >= attempts) throw error;
      await sleep(base * 2 ** (attempt - 1));
    }
  }
}

type RecordFields = Pick<TrailRecord, 'id' | 'outcome'> & Partial<TrailRecord>;

export class Recorder implements TrailScope {
  readonly counts: Partial<Record<RetargetOutcome, number>> = {};
  readonly keyId: string;
  readonly sameTarget: TrailScope['sameTarget'];
  readonly inScope: TrailScope['inScope'];
  failures = 0;
  /** Set when continuing could only write unprotected: the run stops, whatever the budget. */
  aborted = false;

  constructor(
    private readonly options: RetargetOptions,
    private readonly mode: TrailRecord['mode'],
    readonly list: RetargetList,
  ) {
    const scope = trailScope(list, options.digestKey);
    this.keyId = scope.keyId;
    this.sameTarget = scope.sameTarget;
    this.inScope = scope.inScope;
  }

  private build(fields: RecordFields): TrailRecord {
    return {
      at: (this.options.now?.() ?? new Date()).toISOString(),
      mode: this.mode,
      stack: this.list.stack,
      origin: this.list.origin,
      tenantId: this.list.tenantId,
      digestKeyId: this.keyId,
      reasons: [],
      warnings: [],
      from: null,
      target: null,
      before: null,
      after: null,
      ...fields,
    };
  }

  /** Written (and flushed by the file sink) before the write it announces; never counted. */
  async intent(fields: RecordFields): Promise<void> {
    await this.options.sink(this.build(fields));
  }

  async record(fields: RecordFields): Promise<TrailRecord> {
    const record = this.build(fields);
    this.counts[record.outcome] = (this.counts[record.outcome] ?? 0) + 1;
    if (FAILURES.has(record.outcome)) this.failures += 1;
    await this.options.sink(record);
    return record;
  }

  /** `empty` marks a run that had nothing to act on, which is never a success. */
  summary(halted = false, empty = false): RetargetSummary {
    const failed = Object.keys(this.counts).some((outcome) =>
      NOT_OK.has(outcome as RetargetOutcome),
    );
    return { counts: { ...this.counts }, ok: !failed && !halted && !empty, halted };
  }
}

function observeWith(options: RetargetOptions) {
  return (agent: AgentSnapshot) => observe(agent, options.digestKey);
}

/** Read-only pass over the list: what would change, and why anything would not. */
export async function planRetarget(
  list: RetargetList,
  reader: RetargetReader,
  options: RetargetOptions,
): Promise<{ summary: RetargetSummary; plans: AgentPlan[] }> {
  const recorder = new Recorder(options, 'plan', list);
  const catalog = await withReadRetry(() => reader.getCatalog(), options);
  const plans: AgentPlan[] = [];
  for (const entry of list.agents) {
    const agent = await withReadRetry(() => reader.getAgent(entry.id), options);
    const plan = planAgent(entry, agent, list.target, catalog, options.digestKey);
    plans.push(plan);
    await recorder.record({
      id: entry.id,
      outcome: PLAN_OUTCOMES[plan.action],
      reasons: plan.reasons,
      warnings: plan.warnings,
      from: entry.from,
      target: list.target,
      before: plan.before,
    });
  }
  return { summary: recorder.summary(), plans };
}

export function sameModel(observation: AgentObservation, ref: ModelRef): boolean {
  return observation.provider === ref.provider && observation.model === ref.model;
}

/** True when nothing but our own write could have happened between the two observations. */
function onlyOurWrite(before: AgentObservation, after: AgentObservation): boolean {
  return before.version != null && after.version === before.version + 1;
}

/** Postconditions of a migration write, relative to the observation taken just before it. */
function migrationProblems(
  before: AgentObservation,
  after: AgentObservation,
  target: ModelRef,
): string[] {
  const problems: string[] = [];
  if (!sameModel(after, target)) problems.push('model_not_applied');
  if (after.parameterModel !== before.parameterModel) problems.push('parameter_model_changed');
  for (const facet of changedFacets(before, after)) problems.push(`preserved_changed:${facet}`);
  if (before.version == null || after.version == null || after.version <= before.version) {
    problems.push('version_not_recorded');
  } else if (after.version > before.version + 1) {
    problems.push('concurrent_write');
  }
  return problems;
}

function sameRevision(a: AgentObservation, b: AgentObservation): boolean {
  return a.version === b.version && a.updatedAt === b.updatedAt && changedFacets(a, b).length === 0;
}

/** The PATCH precondition for a write decided on `observation`; null when it cannot be pinned. */
function revisionOf(observation: AgentObservation): AgentRevision | null {
  if (observation.updatedAt == null || observation.version == null) return null;
  if (observation.provider == null) return null;
  return {
    updatedAt: observation.updatedAt,
    version: observation.version,
    provider: observation.provider,
    model: observation.model,
  };
}

/** The record was written for this entry's approved source and this list's target. */
export function sameIntent(record: TrailRecord, entry: RetargetEntry, list: RetargetList): boolean {
  return sameRef(record.from, entry.from) && sameRef(record.target, list.target);
}

/** The decision gate: the agent was planned, under this key, and is unchanged since. */
function planGate(
  entry: RetargetEntry,
  now: AgentObservation,
  trail: TrailRecord[],
  recorder: Recorder,
): string | null {
  const reviewed = trail.filter(
    (record) => record.mode === 'plan' && record.id === entry.id && recorder.inScope(record),
  );
  const latest = reviewed[reviewed.length - 1];
  if (latest == null || latest.outcome !== 'planned' || latest.before == null) {
    return 'not_planned';
  }
  /** A plan reviewed for another source or target never authorizes this one. */
  if (!sameIntent(latest, entry, recorder.list)) return 'plan_target_mismatch';
  return sameRevision(latest.before, now) ? null : 'changed_since_plan';
}

interface RollbackResult {
  outcome: 'rolled_back' | 'rollback_incomplete';
  reasons: string[];
  after: AgentObservation | null;
}

/**
 * Writes `restore`'s provider/model back onto an agent observed as `current`. Clean only when
 * the model is back, exactly one version was added (no other writer landed in between), the
 * parameter model is untouched and every preserved facet matches `expected`.
 */
async function restoreModel(
  id: string,
  current: AgentObservation,
  restore: AgentObservation,
  expected: AgentObservation,
  gateway: RetargetGateway,
  options: RetargetOptions,
): Promise<RollbackResult> {
  if (restore.provider == null || restore.model == null) {
    return { outcome: 'rollback_incomplete', reasons: ['rollback_source_unknown'], after: current };
  }
  if (current.parameterModel !== restore.parameterModel) {
    /** Restoring it would mean sending `model_parameters` whole; that is the editor's call. */
    return {
      outcome: 'rollback_incomplete',
      reasons: ['parameter_model_changed', MANUAL_REVIEW],
      after: current,
    };
  }
  const restoreRef = { provider: restore.provider, model: restore.model };
  const revision = revisionOf(current);
  if (revision == null) {
    return {
      outcome: 'rollback_incomplete',
      reasons: ['revision_unknown', MANUAL_REVIEW],
      after: current,
    };
  }
  const reasons: string[] = [];
  try {
    await gateway.updateAgent(id, restoreRef, revision);
  } catch (error) {
    /** Never retried blind: the read below tells whether it landed. */
    if (error instanceof RetargetGatewayError && error.kind === 'unprotected') {
      reasons.push(PRECONDITION_NOT_APPLIED);
    } else if (!(error instanceof RetargetGatewayError) || error.kind === 'rejected') {
      const after = await readObservation(id, gateway, options);
      return {
        outcome: 'rollback_incomplete',
        reasons: [`rollback_rejected:${errorCode(error)}`, MANUAL_REVIEW],
        after,
      };
    }
  }
  const after = await readObservation(id, gateway, options);
  if (after == null || !sameModel(after, restoreRef)) reasons.push('rollback_model_not_restored');
  if (after != null) {
    if (!onlyOurWrite(current, after)) reasons.push('concurrent_write');
    if (after.parameterModel !== current.parameterModel) reasons.push('parameter_model_changed');
    for (const facet of changedFacets(expected, after)) {
      reasons.push(`rollback_preserved_differs:${facet}`);
    }
  }
  if (reasons.length > 0) reasons.push(MANUAL_REVIEW);
  return { outcome: reasons.length > 0 ? 'rollback_incomplete' : 'rolled_back', reasons, after };
}

export async function readObservation(
  id: string,
  reader: RetargetReader,
  options: RetargetOptions,
): Promise<AgentObservation | null> {
  const agent = await withReadRetry(() => reader.getAgent(id), options);
  return agent ? observeWith(options)(agent) : null;
}

type WriteResult =
  | { landed: true }
  | {
      landed: false;
      reason: string;
      /** The server wrote without confirming the precondition: the run must stop. */
      unprotected?: boolean;
      /** An earlier attempt of ours may still have landed: the next apply reconciles it. */
      unconfirmed?: boolean;
    };

/**
 * Applies the update at most twice: a second attempt only when a re-read proves the first
 * one did not land (same revision as before), never on a rejection. Both attempts carry the
 * revision of `before` as the PATCH precondition, so whichever reaches the server second (a
 * retry, or a timed-out first attempt that was still running) is refused instead of landing on
 * a revision it was not decided on.
 */
async function writeOnce(
  entry: RetargetEntry,
  update: AgentModelUpdate,
  before: AgentObservation,
  target: ModelRef,
  gateway: RetargetGateway,
  options: RetargetOptions,
): Promise<WriteResult> {
  const expected = revisionOf(before);
  if (expected == null) return { landed: false, reason: 'revision_unknown' };
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await gateway.updateAgent(entry.id, update, expected);
      return { landed: true };
    } catch (error) {
      if (error instanceof RetargetGatewayError && error.kind === 'unprotected') {
        /** It landed, but not on a checked revision: what it overwrote is unknown. */
        return {
          landed: false,
          reason: PRECONDITION_NOT_APPLIED,
          unprotected: true,
          unconfirmed: true,
        };
      }
      if (!(error instanceof RetargetGatewayError) || error.kind === 'rejected') {
        /**
         * A refused retry says nothing about the first attempt: it may have landed after the
         * re-read (which is exactly why the retry's precondition no longer matched).
         */
        return {
          landed: false,
          reason: `write_rejected:${errorCode(error)}`,
          unconfirmed: attempt > 1,
        };
      }
      let now: AgentObservation | null;
      try {
        now = await readObservation(entry.id, gateway, options);
      } catch {
        /** Neither confirmed nor refuted: the intent record is what recovers it. */
        return { landed: false, reason: `unverified_write:${errorCode(error)}` };
      }
      if (now != null && sameModel(now, target)) return { landed: true };
      const untouched = now != null && sameRevision(now, before);
      if (!untouched || attempt === 2) {
        return { landed: false, reason: `uncertain_write:${errorCode(error)}` };
      }
    }
  }
  return { landed: false, reason: 'uncertain_write' };
}

/**
 * Settles an intent left by an interrupted run before the agent is planned again, so a write
 * that landed is never mistaken for "already on target". Returns false only when the intent
 * provably never landed (same revision as recorded), letting the normal path proceed.
 */
async function reconcileIntent(
  intent: TrailRecord,
  agent: AgentSnapshot | null,
  ctx: MigrationContext,
): Promise<boolean> {
  const { list, recorder, options } = ctx;
  const before = intent.before as AgentObservation;
  const base = { id: intent.id, from: intent.from, target: list.target, before };
  if (!sameRef(intent.target, list.target)) {
    /** An interrupted write toward another target: only a human can tell what to keep. */
    await recorder.record({
      ...base,
      outcome: 'failed',
      reasons: ['unresolved_intent', 'intent_target_mismatch', MANUAL_REVIEW],
    });
    return true;
  }
  if (agent == null) {
    await recorder.record({
      ...base,
      outcome: 'failed',
      reasons: ['unresolved_intent', 'not_found', MANUAL_REVIEW],
    });
    return true;
  }
  const now = observeWith(options)(agent);
  if (sameRevision(before, now)) return false;
  const problems = sameModel(now, list.target)
    ? migrationProblems(before, now, list.target)
    : ['state_changed_after_intent'];
  if (problems.length === 0) {
    await recorder.record({
      ...base,
      outcome: 'migrated',
      reasons: ['reconciled_intent'],
      after: now,
    });
  } else {
    await recorder.record({
      ...base,
      outcome: 'failed',
      reasons: ['unresolved_intent', ...problems, MANUAL_REVIEW],
      after: now,
    });
  }
  return true;
}

interface MigrationContext {
  list: RetargetList;
  catalog: ModelCatalog;
  gateway: RetargetGateway;
  recorder: Recorder;
  options: ApplyOptions;
  /** Set once the server announced, on a read, that it checks the precondition. */
  probed: boolean;
}

/**
 * Asks the server, with a read (never a PATCH: a server without the precondition would apply
 * one unconditionally, whatever it holds), whether it checks the precondition. Returns the
 * reason to stop, or null. `recorder.aborted` is set when it does not: every later write
 * would land unconditionally.
 */
async function checkSupport(
  id: string,
  gateway: RetargetGateway,
  recorder: Recorder,
  options: RetargetOptions,
): Promise<string | null> {
  try {
    await withReadRetry(() => gateway.checkPreconditionSupport(id), options);
    return null;
  } catch (error) {
    if (error instanceof RetargetGatewayError && error.kind === 'unprotected') {
      recorder.aborted = true;
    }
    return `${PROBE_FAILED}:${errorCode(error)}`;
  }
}

/** Before the run's first write, once. */
async function probeOnce(entry: RetargetEntry, ctx: MigrationContext): Promise<string | null> {
  if (ctx.probed) return null;
  const problem = await checkSupport(entry.id, ctx.gateway, ctx.recorder, ctx.options);
  ctx.probed = problem == null;
  return problem;
}

async function migrateOne(entry: RetargetEntry, ctx: MigrationContext): Promise<void> {
  const { list, catalog, gateway, recorder, options } = ctx;
  const base = { id: entry.id, from: entry.from, target: list.target };
  let agent: AgentSnapshot | null;
  try {
    agent = await withReadRetry(() => gateway.getAgent(entry.id), options);
  } catch (error) {
    await recorder.record({
      ...base,
      outcome: 'failed',
      reasons: [`read_failed:${errorCode(error)}`],
    });
    return;
  }
  const pending = pendingIntent(entry.id, options.trail, recorder);
  if (pending != null) {
    const resolved = await reconcileIntent(pending, agent, ctx);
    if (resolved) return;
  } else if (reviewPending(entry.id, options.trail, recorder)) {
    /** Carries the marker itself, so a later run still finds the review pending. */
    await recorder.record({
      ...base,
      outcome: 'blocked',
      reasons: ['manual_review_pending', MANUAL_REVIEW],
      before: agent ? observeWith(options)(agent) : null,
    });
    return;
  }
  const plan = planAgent(entry, agent, list.target, catalog, options.digestKey);
  const planned = { ...base, warnings: plan.warnings, before: plan.before };
  if (plan.action !== 'migrate' || plan.before == null || plan.update == null) {
    const outcome = plan.action === 'skip' ? 'skipped' : 'blocked';
    await recorder.record({ ...planned, outcome, reasons: plan.reasons });
    return;
  }
  const gate = planGate(entry, plan.before, options.trail, recorder);
  if (gate != null) {
    await recorder.record({ ...planned, outcome: 'blocked', reasons: [gate] });
    return;
  }

  const probe = await probeOnce(entry, ctx);
  if (probe != null) {
    await recorder.record({ ...planned, outcome: 'failed', reasons: [probe] });
    return;
  }

  /** Durable before the PATCH, so an interrupted run still leaves what to roll back from. */
  await recorder.intent({ ...planned, outcome: 'writing' });
  const write = await writeOnce(entry, plan.update, plan.before, list.target, gateway, options);
  let after: AgentObservation | null;
  try {
    after = await readObservation(entry.id, gateway, options);
  } catch (error) {
    /** An unprotected write stops the run whether or not it can be read back. */
    if (!write.landed && write.unprotected) recorder.aborted = true;
    await recorder.record({
      ...planned,
      outcome: 'failed',
      reasons: [
        write.landed ? 'unverified_write' : write.reason,
        `read_failed:${errorCode(error)}`,
        WRITE_UNCONFIRMED,
        MANUAL_REVIEW,
      ],
    });
    return;
  }
  if (!write.landed && write.unprotected) {
    recorder.aborted = true;
    await recorder.record({
      ...planned,
      outcome: 'failed',
      reasons: [write.reason, WRITE_UNCONFIRMED, MANUAL_REVIEW],
      after,
    });
    return;
  }
  if (!write.landed) {
    const reasons = [write.reason];
    if (write.unconfirmed || !write.reason.startsWith('write_rejected')) {
      reasons.push(WRITE_UNCONFIRMED);
    }
    if (after == null || !sameRevision(plan.before, after)) {
      reasons.push('state_changed_after_failed_write', MANUAL_REVIEW);
    }
    await recorder.record({ ...planned, outcome: 'failed', reasons, after });
    return;
  }
  if (after == null) {
    await recorder.record({
      ...planned,
      outcome: 'failed',
      reasons: ['agent_missing_after_write', MANUAL_REVIEW],
    });
    return;
  }

  const problems = migrationProblems(plan.before, after, list.target);
  if (problems.length === 0) {
    await recorder.record({ ...planned, outcome: 'migrated', after });
    return;
  }
  /**
   * Another writer landed after our write and before our re-read (the precondition rules out
   * one before it). Whatever the restore would send, a human should decide what to keep from
   * that edit: stop and leave it to the version history.
   */
  if (!onlyOurWrite(plan.before, after) || !sameModel(after, list.target)) {
    await recorder.record({
      ...planned,
      outcome: 'failed',
      reasons: [...problems, MANUAL_REVIEW],
      after,
    });
    return;
  }
  const rollback = await restoreModel(entry.id, after, plan.before, plan.before, gateway, options);
  await recorder.record({
    ...planned,
    outcome: rollback.outcome,
    reasons: [...problems, ...rollback.reasons],
    after: rollback.after,
  });
}

/**
 * Migrates each listed agent through the gateway: decision gate against the reviewed plan,
 * intent record, single write, re-read, verify, and an individual rollback only when our write
 * was provably the only one. The catalog is read before the first write; failing to read it
 * aborts the run with nothing written.
 */
export async function applyRetarget(
  list: RetargetList,
  gateway: RetargetGateway,
  options: ApplyOptions,
): Promise<RetargetSummary> {
  const recorder = new Recorder(options, 'apply', list);
  const catalog = await withReadRetry(() => gateway.getCatalog(), options);
  const maxFailures = options.maxFailures ?? 0;
  const entries = list.agents.filter((entry) => options.only == null || options.only.has(entry.id));
  const ctx: MigrationContext = { list, catalog, gateway, recorder, options, probed: false };
  let halted = false;
  for (const entry of entries) {
    if (halted) {
      await recorder.record({
        id: entry.id,
        outcome: 'not_attempted',
        from: entry.from,
        target: list.target,
        reasons: ['halted'],
      });
      continue;
    }
    await migrateOne(entry, ctx);
    halted = recorder.aborted || recorder.failures > maxFailures;
  }
  return recorder.summary(halted, entries.length === 0);
}

/**
 * The record a rollback of `id` must start from: the latest migration (or interrupted intent),
 * looking past no-op applies, blocks, failures that wrote nothing and unconfirmed failures. A
 * clean rollback or a resolution recorded since is returned instead, so the engine refuses it.
 */
export function rollbackSourceRecord(
  list: RetargetList,
  trail: TrailRecord[],
  id: string,
  options: RetargetOptions,
): TrailRecord | undefined {
  return rollbackSource(id, trail, trailScope(list, options.digestKey));
}

function sameRef(a: ModelRef | null, b: ModelRef | null): boolean {
  return a != null && b != null && a.provider === b.provider && a.model === b.model;
}

/** Why `record` cannot be the source of a rollback for this list, or null when it can. */
function rollbackSourceProblem(
  record: TrailRecord,
  list: RetargetList,
  recorder: Recorder,
): string | null {
  if (record.mode !== 'apply' || !ROLLBACK_SOURCES.has(record.outcome) || record.before == null) {
    return 'record_not_migrated';
  }
  if (!recorder.inScope(record)) {
    return record.digestKeyId === recorder.keyId ? 'record_out_of_scope' : 'digest_key_mismatch';
  }
  const entry = list.agents.find((candidate) => candidate.id === record.id);
  if (entry == null || !sameRef(record.from, entry.from) || !sameRef(record.target, list.target)) {
    return 'record_not_in_list';
  }
  return null;
}

/**
 * Returns one agent to the model in its `migrated` (or interrupted `writing`) trail record.
 * The record must belong to this list's stack, origin, tenant, key and approved from/target.
 * Only provider/model are written, so edits made after the migration are kept; a changed
 * parameter model or a concurrent write ends `rollback_incomplete`, never `rolled_back`.
 */
export async function rollbackRetarget(
  list: RetargetList,
  record: TrailRecord,
  gateway: RetargetGateway,
  options: RetargetOptions,
): Promise<TrailRecord> {
  const recorder = new Recorder(options, 'rollback', list);
  const base = { id: record.id, from: record.from, target: record.target, before: record.before };
  const problem = rollbackSourceProblem(record, list, recorder);
  if (problem != null) {
    return recorder.record({ ...base, outcome: 'blocked', reasons: [problem] });
  }
  const before = record.before as AgentObservation;
  const current = await readObservation(record.id, gateway, options);
  if (current == null) {
    return recorder.record({ ...base, outcome: 'blocked', reasons: ['not_found'] });
  }
  if (!sameModel(current, list.target)) {
    return recorder.record({
      ...base,
      outcome: 'blocked',
      reasons: ['not_on_target'],
      after: current,
    });
  }
  const reference = record.after ?? before;
  const warnings = changedFacets(reference, current).length > 0 ? ['edited_since_migration'] : [];
  /** A rollback is a write too: on a server without the precondition it would land blind. */
  const probe = await checkSupport(record.id, gateway, recorder, options);
  if (probe != null) {
    return recorder.record({ ...base, outcome: 'blocked', reasons: [probe], after: current });
  }
  /** Durable before the PATCH, as in apply: an interrupted rollback still shows it was sent. */
  await recorder.intent({ ...base, outcome: 'writing', after: current });
  const rollback = await restoreModel(record.id, current, before, current, gateway, options);
  return recorder.record({
    ...base,
    outcome: rollback.outcome,
    reasons: rollback.reasons,
    warnings,
    after: rollback.after,
  });
}

/**
 * Records that an operator dealt with a failure that asked for manual review, with the agent's
 * observation at that moment. Read-only towards the stack. A later apply still needs a fresh
 * plan, since the agent changed since the last one.
 */
export async function resolveRetarget(
  list: RetargetList,
  id: string,
  reader: RetargetReader,
  options: RetargetOptions,
): Promise<TrailRecord> {
  const entry = list.agents.find((candidate) => candidate.id === id);
  if (entry == null) throw new RetargetSafeError('refused: the agent is not in the list');
  const recorder = new Recorder(options, 'resolve', list);
  const after = await readObservation(id, reader, options);
  return recorder.record({
    id,
    outcome: 'resolved',
    from: entry.from,
    target: list.target,
    reasons: after == null ? ['not_found'] : [],
    after,
  });
}
