import type {
  ModelRef,
  AgentPlan,
  TrailRecord,
  RetargetList,
  ModelCatalog,
  AgentSnapshot,
  RetargetEntry,
  RetargetReader,
  RetargetOutcome,
  RetargetSummary,
  RetargetGateway,
  AgentObservation,
} from './types';
import type { RetargetOptions } from './read';
import type { TrailScope } from './intent';
import {
  trailScope,
  PROBE_FAILED,
  EARLIER_WRITE_UNCONFIRMED,
  MANUAL_REVIEW,
  reviewPending,
  pendingIntent,
  foreignPendingIntent,
  rollbackSource,
  ROLLBACK_SOURCES,
  WRITE_UNCONFIRMED,
} from './intent';
import {
  UNSUPPORTED,
  writeOnce,
  onlyOurWrite,
  sameRevision,
  readForWrite,
  restoreModel,
} from './write';
import { sameModel, errorCode, observeWith, withReadRetry, readObservation } from './read';
import { changedFacets } from './fingerprint';
import { RetargetSafeError } from './types';
import { planAgent } from './checks';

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

/** The code a 409 maps to (`http.ts`): the revision the write was decided on is gone. */
const PRECONDITION_FAILED = 'precondition_failed';

/** A run wrote an agent whose earlier write was never confirmed and could still land. */
const REWROTE_OVER_UNCONFIRMED = 'rewrote_over_unconfirmed';

/**
 * Settles an intent left by an interrupted run before the agent is planned again, so a write
 * that landed is never mistaken for "already on target". Returns false when the agent reads
 * at the revision the intent recorded: the write has not landed so far, letting the normal path
 * proceed. That does not prove it never will (a PATCH may still be in flight), so the caller
 * marks the rewrite with `rewrote_over_unconfirmed`.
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
}

async function migrateOne(entry: RetargetEntry, ctx: MigrationContext): Promise<void> {
  const { list, catalog, gateway, recorder, options } = ctx;
  const base = { id: entry.id, from: entry.from, target: list.target };
  if (foreignPendingIntent(entry.id, options.trail, recorder) != null) {
    await recorder.record({ ...base, outcome: 'blocked', reasons: ['digest_key_mismatch'] });
    return;
  }
  let agent: AgentSnapshot | null;
  /** This read is the one the PATCH is decided on, capability included. */
  let supported: boolean;
  try {
    ({ agent, preconditionSupported: supported } = await withReadRetry(
      () => gateway.readAgent(entry.id),
      options,
    ));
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

  if (!supported) {
    /** Every later write would land unconditionally too: stop, whatever the budget. */
    recorder.aborted = true;
    await recorder.record({
      ...planned,
      outcome: 'failed',
      reasons: [`${PROBE_FAILED}:${UNSUPPORTED}`],
    });
    return;
  }

  /** Durable before the PATCH, so an interrupted run still leaves what to roll back from. */
  await recorder.intent({ ...planned, outcome: 'writing' });
  const write = await writeOnce(entry, plan.update, plan.before, list.target, gateway, options);
  /**
   * The earlier write read as not landed, but it may still: a write of this run that landed, or
   * may have, went over it. A write refused before anything landed did not.
   */
  const sent = write.landed || write.unconfirmed === true;
  const written =
    pending != null && sent
      ? { ...planned, warnings: [...plan.warnings, REWROTE_OVER_UNCONFIRMED] }
      : planned;
  /**
   * An unprotected or unconfirmed write, or a server that lost the precondition, stops the
   * run: at most one write per run goes without a response confirming the precondition.
   */
  if (!write.landed && (write.unprotected || write.abort || write.unconfirmed)) {
    recorder.aborted = true;
  }
  let after: AgentObservation | null;
  let afterSupported: boolean;
  try {
    ({ observation: after, supported: afterSupported } = await readForWrite(
      entry.id,
      gateway,
      options,
    ));
  } catch (error) {
    /** A write refused outright left nothing of ours: only an earlier one may be pending. */
    const refused = !write.landed && !write.unconfirmed;
    const reason = write.landed ? 'unverified_write' : write.reason;
    const read = `read_failed:${errorCode(error)}`;
    if (!refused) {
      await recorder.record({
        ...written,
        outcome: 'failed',
        reasons: [reason, read, WRITE_UNCONFIRMED, MANUAL_REVIEW],
      });
      return;
    }
    /**
     * Nothing was written, so no review is owed for the agent's state: the next run decides on
     * its own read, under the precondition. A 409 is the exception: it proves another writer
     * changed the agent, which asks a review as it does when the re-read succeeds.
     */
    const reasons = [reason, read];
    if (pending != null) reasons.push(EARLIER_WRITE_UNCONFIRMED);
    if (
      reason === `write_rejected:${PRECONDITION_FAILED}` ||
      (!write.landed && write.stateChanged)
    ) {
      reasons.push('state_changed_after_failed_write', MANUAL_REVIEW);
    }
    await recorder.record({ ...written, outcome: 'failed', reasons });
    return;
  }
  if (!write.landed && write.unprotected) {
    await recorder.record({
      ...written,
      outcome: 'failed',
      reasons: [write.reason, WRITE_UNCONFIRMED, MANUAL_REVIEW],
      after,
    });
    return;
  }
  if (!write.landed) {
    const reasons = [write.reason];
    if (write.unconfirmed) reasons.push(WRITE_UNCONFIRMED);
    /** Nothing of this run landed, so the earlier write it went over is still unconfirmed. */ else if (
      pending != null
    )
      reasons.push(EARLIER_WRITE_UNCONFIRMED);
    if (write.stateChanged || after == null || !sameRevision(plan.before, after)) {
      reasons.push('state_changed_after_failed_write', MANUAL_REVIEW);
    }
    await recorder.record({ ...written, outcome: 'failed', reasons, after });
    return;
  }
  if (after == null) {
    await recorder.record({
      ...written,
      outcome: 'failed',
      reasons: ['agent_missing_after_write', MANUAL_REVIEW],
    });
    return;
  }

  const problems = migrationProblems(plan.before, after, list.target);
  if (problems.length === 0) {
    await recorder.record({ ...written, outcome: 'migrated', after });
    return;
  }
  /**
   * Another writer landed after our write and before our re-read (the precondition rules out
   * one before it). Whatever the restore would send, a human should decide what to keep from
   * that edit: stop and leave it to the version history.
   */
  if (!onlyOurWrite(plan.before, after) || !sameModel(after, list.target)) {
    await recorder.record({
      ...written,
      outcome: 'failed',
      reasons: [...problems, MANUAL_REVIEW],
      after,
    });
    return;
  }
  const rollback = await restoreModel(
    entry.id,
    { current: after, supported: afterSupported },
    plan.before,
    plan.before,
    gateway,
    options,
  );
  if (rollback.abort) recorder.aborted = true;
  await recorder.record({
    ...written,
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
  const ctx: MigrationContext = { list, catalog, gateway, recorder, options };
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
  const scope = trailScope(list, options.digestKey);
  return foreignPendingIntent(id, trail, scope) ?? rollbackSource(id, trail, scope);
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
  /** The read the rollback's PATCH is decided on, capability included. */
  const { observation: current, supported } = await readForWrite(record.id, gateway, options);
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
  if (!supported) {
    return recorder.record({
      ...base,
      outcome: 'blocked',
      reasons: [`${PROBE_FAILED}:${UNSUPPORTED}`],
      after: current,
    });
  }
  /** Durable before the PATCH, as in apply: an interrupted rollback still shows it was sent. */
  await recorder.intent({ ...base, outcome: 'writing', after: current });
  const rollback = await restoreModel(
    record.id,
    { current, supported },
    before,
    current,
    gateway,
    options,
  );
  /**
   * From an interrupted intent, the apply write is still unconfirmed: a restore that did not land
   * on a confirmed response leaves it so, and the next apply still reconciles it.
   */
  const keepsPending =
    record.outcome === 'writing' &&
    !rollback.landed &&
    !rollback.reasons.includes(WRITE_UNCONFIRMED);
  return recorder.record({
    ...base,
    outcome: rollback.outcome,
    reasons: keepsPending ? [...rollback.reasons, EARLIER_WRITE_UNCONFIRMED] : rollback.reasons,
    warnings,
    after: rollback.after,
  });
}

/**
 * Records that an operator dealt with a failure that asked for manual review, with the agent's
 * observation at that moment. Read-only towards the stack. A later apply still needs a fresh
 * plan, since the agent changed since the last one. An interrupted write no run has examined
 * yet is refused: a resolution settles it, so the apply that reconciles it must come first.
 */
export async function resolveRetarget(
  list: RetargetList,
  id: string,
  reader: RetargetReader,
  options: RetargetOptions & { trail: TrailRecord[] },
): Promise<TrailRecord> {
  const entry = list.agents.find((candidate) => candidate.id === id);
  if (entry == null) throw new RetargetSafeError('refused: the agent is not in the list');
  const recorder = new Recorder(options, 'resolve', list);
  if (foreignPendingIntent(id, options.trail, recorder) != null) {
    throw new RetargetSafeError('refused: digest_key_mismatch; restore the original trail key');
  }
  const intent = pendingIntent(id, options.trail, recorder);
  if (intent != null) {
    /** Examined: a later run reached this agent (read it, checked it or wrote it). */
    const examined = options.trail
      .slice(options.trail.lastIndexOf(intent) + 1)
      .some(
        (record) =>
          record.id === id &&
          record.mode === 'apply' &&
          recorder.inScope(record) &&
          record.outcome !== 'not_attempted',
      );
    throw new RetargetSafeError(
      examined
        ? 'refused: the last write to the agent is still unconfirmed; run apply where the agent can be read and written, on a server with the precondition, to reconcile it (if its write keeps being refused, fix that cause first, or leave the agent out of the run with --only or a new list)'
        : 'refused: an interrupted write for the agent was never examined; run apply first',
    );
  }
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
