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
import { changedFacets, digestKeyId, observe } from './fingerprint';
import { RetargetGatewayError, RetargetSafeError } from './types';
import { catalogServes, planAgent } from './checks';

const DEFAULT_READ_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 500;
const MANUAL_REVIEW = 'manual_review_version_history';
/** A write was sent and its effect is unknown; the next apply reconciles it first. */
const WRITE_UNCONFIRMED = 'write_unconfirmed';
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

async function withReadRetry<T>(read: () => Promise<T>, options: RetargetOptions): Promise<T> {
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

class Recorder {
  readonly counts: Partial<Record<RetargetOutcome, number>> = {};
  readonly keyId: string;
  failures = 0;
  /** Set when continuing could only write unprotected: the run stops, whatever the budget. */
  aborted = false;

  constructor(
    private readonly options: RetargetOptions,
    private readonly mode: TrailRecord['mode'],
    readonly list: RetargetList,
  ) {
    this.keyId = digestKeyId(options.digestKey);
  }

  /** A record written for this list's stack, origin and tenant, whatever its key. */
  sameTarget(record: TrailRecord): boolean {
    return (
      record.stack === this.list.stack &&
      record.origin === this.list.origin &&
      record.tenantId === this.list.tenantId
    );
  }

  /** A record written for this list's stack, origin and tenant, under this key. */
  inScope(record: TrailRecord): boolean {
    return this.sameTarget(record) && record.digestKeyId === this.keyId;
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

function sameModel(observation: AgentObservation, ref: ModelRef): boolean {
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
function sameIntent(record: TrailRecord, entry: RetargetEntry, list: RetargetList): boolean {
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

async function readObservation(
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

/** Records that say nothing new about the agent: the record before them still stands. */
const PASSIVE: ReadonlySet<RetargetOutcome> = new Set(['writing', 'blocked', 'not_attempted']);

/** A failure recorded before the agent could even be read: it observed nothing. */
function readFailure(record: TrailRecord): boolean {
  return record.outcome === 'failed' && record.before == null;
}

/** An apply record that tells whether the write of an earlier intent landed. */
function settlesIntent(record: TrailRecord): boolean {
  if (PASSIVE.has(record.outcome) || readFailure(record)) return false;
  return !record.reasons.includes(WRITE_UNCONFIRMED);
}

/**
 * The agent's latest intent in scope, when that write's effect is still unknown: nothing
 * after it settled it. A later run that halted before the agent (`not_attempted`), could not
 * read it (`read_failed`) or left its own write unconfirmed does not settle it.
 */
function pendingIntent(
  entry: RetargetEntry,
  trail: TrailRecord[],
  recorder: Recorder,
): TrailRecord | null {
  const applied = trail.filter(
    (record) => record.mode === 'apply' && record.id === entry.id && recorder.inScope(record),
  );
  let index = applied.length - 1;
  while (index >= 0 && applied[index].outcome !== 'writing') index--;
  if (index < 0) return null;
  const intent = applied[index];
  if (intent.before == null) return null;
  return applied.slice(index + 1).some(settlesIntent) ? null : intent;
}

/** This list's actions on the agent (any key: rotating it must not hide a pending review). */
function actionsOn(id: string, trail: TrailRecord[], recorder: Recorder): TrailRecord[] {
  return trail.filter(
    (record) =>
      record.id === id &&
      recorder.sameTarget(record) &&
      (record.mode === 'apply' || record.mode === 'rollback' || record.mode === 'resolve'),
  );
}

/**
 * True when the agent's latest meaningful action asked for manual review and no operator has
 * recorded a resolution since. Re-running apply must not turn that into a skip or a success.
 */
function reviewPending(entry: RetargetEntry, trail: TrailRecord[], recorder: Recorder): boolean {
  const meaningful = actionsOn(entry.id, trail, recorder).filter((r) => !PASSIVE.has(r.outcome));
  const latest = meaningful[meaningful.length - 1];
  return latest != null && latest.mode !== 'resolve' && latest.reasons.includes(MANUAL_REVIEW);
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
  /** Set once the server confirmed, with nothing written, that it checks the precondition. */
  probed: boolean;
}

/**
 * Before the run's first write: asks the server to check `before`'s revision with nothing to
 * write. Returns the reason to stop this agent, or null. A server that does not confirm it
 * would apply every write unconditionally, so the run stops there with nothing written.
 */
async function probeOnce(
  entry: RetargetEntry,
  before: AgentObservation,
  ctx: MigrationContext,
): Promise<string | null> {
  const expected = revisionOf(before);
  if (ctx.probed || expected == null) return null;
  try {
    await withReadRetry(() => ctx.gateway.probePrecondition(entry.id, expected), ctx.options);
  } catch (error) {
    if (error instanceof RetargetGatewayError && error.kind === 'unprotected') {
      ctx.recorder.aborted = true;
    }
    return `probe_failed:${errorCode(error)}`;
  }
  ctx.probed = true;
  return null;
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
  const pending = pendingIntent(entry, options.trail, recorder);
  if (pending != null) {
    const resolved = await reconcileIntent(pending, agent, ctx);
    if (resolved) return;
  } else if (reviewPending(entry, options.trail, recorder)) {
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

  const probe = await probeOnce(entry, plan.before, ctx);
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

const ROLLBACK_SOURCES: ReadonlySet<RetargetOutcome> = new Set(['migrated', 'writing']);

/**
 * The record a rollback of `id` must start from: the latest migration (or interrupted intent),
 * looking past no-op applies, blocks and unconfirmed failures recorded after it. A clean
 * rollback or a resolution recorded since is returned instead, so the engine refuses it rather
 * than restoring from a migration that was already undone or accepted.
 */
export function rollbackSourceRecord(
  list: RetargetList,
  trail: TrailRecord[],
  id: string,
  options: RetargetOptions,
): TrailRecord | undefined {
  const recorder = new Recorder(options, 'rollback', list);
  const actions = actionsOn(id, trail, recorder);
  for (let index = actions.length - 1; index >= 0; index--) {
    const record = actions[index];
    if (record.mode === 'resolve') return record;
    if (record.mode === 'rollback') {
      if (record.outcome === 'rolled_back') return record;
      continue;
    }
    if (ROLLBACK_SOURCES.has(record.outcome)) return record;
    const unconfirmed = record.outcome === 'failed' && record.reasons.includes(WRITE_UNCONFIRMED);
    const passive = PASSIVE.has(record.outcome) || readFailure(record);
    if (record.outcome === 'skipped' || passive || unconfirmed) continue;
    return record;
  }
  return undefined;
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

/** The latest apply or rollback record per agent of the list, within scope. */
function latestActions(records: TrailRecord[], recorder: Recorder): Map<string, TrailRecord> {
  const latest = new Map<string, TrailRecord>();
  for (const record of records) {
    if ((record.mode === 'apply' || record.mode === 'rollback') && recorder.inScope(record)) {
      latest.set(record.id, record);
    }
  }
  return latest;
}

function verifyReasons(
  record: TrailRecord,
  after: AgentObservation | null,
  target: ModelRef,
  catalog: ModelCatalog,
): string[] {
  const reasons: string[] = [];
  if (!catalogServes(catalog, target)) reasons.push('target_not_in_catalog');
  if (after == null) return [...reasons, 'not_found'];
  if (!sameModel(after, target)) reasons.push('not_on_target');
  /** The runtime and traces read `model_parameters.model` before `model`. */
  if (after.parameterModel != null && after.parameterModel !== target.model) {
    reasons.push('parameter_model_not_target');
  }
  /** A skip recorded the agent as it found it: that is the baseline to hold it to. */
  if ((record.outcome === 'migrated' || record.outcome === 'skipped') && record.before != null) {
    for (const facet of changedFacets(record.before, after)) {
      reasons.push(`preserved_changed:${facet}`);
    }
  }
  return reasons;
}

/** Outcomes whose agent `verify` checks; anything else is reported as not migrated. */
const VERIFIABLE: ReadonlySet<RetargetOutcome> = new Set(['migrated', 'skipped']);

/**
 * Read-only conference over every agent of the list: its latest action in the trail (same
 * stack, origin, tenant, key) must be a migration (or a skip because it already was on the
 * target), the agent opens, is on the target in `model` and in `model_parameters.model`, the
 * stack serves the target, and a migrated agent kept every preserved facet. An agent with no
 * such record is a failure, so an empty or foreign trail can never certify a stack.
 */
export async function verifyRetarget(
  list: RetargetList,
  records: TrailRecord[],
  reader: RetargetReader,
  options: RetargetOptions,
): Promise<RetargetSummary> {
  const recorder = new Recorder(options, 'verify', list);
  const latest = latestActions(records, recorder);
  const catalog = await withReadRetry(() => reader.getCatalog(), options);
  for (const entry of list.agents) {
    const record = latest.get(entry.id);
    const base = {
      id: entry.id,
      from: entry.from,
      target: list.target,
      before: record?.before ?? null,
    };
    if (record == null || record.mode !== 'apply' || !VERIFIABLE.has(record.outcome)) {
      const status = record == null ? 'none' : record.outcome;
      let reason = status === 'writing' ? 'unresolved_intent' : `not_migrated:${status}`;
      const foreignKey = records.some(
        (r) => r.id === entry.id && recorder.sameTarget(r) && r.digestKeyId !== recorder.keyId,
      );
      if (record == null && foreignKey) {
        reason = 'digest_key_mismatch';
      }
      await recorder.record({ ...base, outcome: 'verify_failed', reasons: [reason] });
      continue;
    }
    if (!sameIntent(record, entry, list)) {
      await recorder.record({ ...base, outcome: 'verify_failed', reasons: ['target_mismatch'] });
      continue;
    }
    const after = await readObservation(entry.id, reader, options);
    const reasons = verifyReasons(record, after, list.target, catalog);
    const warnings: string[] = [];
    if (record.outcome === 'skipped' && record.before == null) warnings.push('no_baseline');
    if (after != null && record.after != null && after.version !== record.after.version) {
      warnings.push('edited_since_migration');
    }
    await recorder.record({
      ...base,
      outcome: reasons.length ? 'verify_failed' : 'verified',
      reasons,
      warnings,
      after,
    });
  }
  return recorder.summary();
}
