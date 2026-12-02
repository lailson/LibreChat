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
  RetargetGateway,
  AgentModelUpdate,
  AgentObservation,
} from './types';
import { changedFacets, observe } from './fingerprint';
import { catalogServes, planAgent } from './checks';
import { RetargetGatewayError } from './types';

const DEFAULT_READ_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 500;

export interface RetargetOptions {
  sink: TrailSink;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  readAttempts?: number;
  retryBaseMs?: number;
}

export interface ApplyOptions extends RetargetOptions {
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
      const retryable = error instanceof RetargetGatewayError && error.kind !== 'rejected';
      if (!retryable || attempt >= attempts) throw error;
      await sleep(base * 2 ** (attempt - 1));
    }
  }
}

class Recorder {
  readonly counts: Partial<Record<RetargetOutcome, number>> = {};
  failures = 0;

  constructor(
    private readonly options: RetargetOptions,
    private readonly mode: TrailRecord['mode'],
    private readonly stack: string,
  ) {}

  async record(
    fields: Pick<TrailRecord, 'id' | 'outcome'> & Partial<TrailRecord>,
  ): Promise<TrailRecord> {
    const record: TrailRecord = {
      at: (this.options.now?.() ?? new Date()).toISOString(),
      mode: this.mode,
      stack: this.stack,
      reasons: [],
      warnings: [],
      from: null,
      target: null,
      before: null,
      after: null,
      ...fields,
    };
    this.counts[record.outcome] = (this.counts[record.outcome] ?? 0) + 1;
    if (FAILURES.has(record.outcome)) this.failures += 1;
    await this.options.sink(record);
    return record;
  }

  summary(halted = false): RetargetSummary {
    const failed = Object.keys(this.counts).some(
      (outcome) =>
        FAILURES.has(outcome as RetargetOutcome) ||
        outcome === 'not_attempted' ||
        outcome === 'blocked',
    );
    return { counts: { ...this.counts }, ok: !failed && !halted, halted };
  }
}

/** Read-only pass over the list: what would change, and why anything would not. */
export async function planRetarget(
  list: RetargetList,
  reader: RetargetReader,
  options: RetargetOptions,
): Promise<{ summary: RetargetSummary; plans: AgentPlan[] }> {
  const recorder = new Recorder(options, 'plan', list.stack);
  const catalog = await withReadRetry(() => reader.getCatalog(), options);
  const plans: AgentPlan[] = [];
  for (const entry of list.agents) {
    const agent = await withReadRetry(() => reader.getAgent(entry.id), options);
    const plan = planAgent(entry, agent, list.target, catalog);
    plans.push(plan);
    const outcome = PLAN_OUTCOMES[plan.action];
    await recorder.record({
      id: entry.id,
      outcome,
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

/** Postconditions of a migration write, relative to the observation taken just before it. */
function migrationProblems(
  before: AgentObservation,
  after: AgentObservation,
  target: ModelRef,
  update: AgentModelUpdate,
): string[] {
  const problems: string[] = [];
  if (!sameModel(after, target)) problems.push('model_not_applied');
  const expectedParameterModel = update.model_parameters ? target.model : before.parameterModel;
  if (after.parameterModel !== expectedParameterModel) problems.push('parameter_model_not_applied');
  for (const facet of changedFacets(before, after)) problems.push(`preserved_changed:${facet}`);
  if (before.version == null || after.version == null || after.version <= before.version) {
    problems.push('version_not_recorded');
  } else if (after.version > before.version + 1) {
    problems.push('concurrent_write');
  }
  return problems;
}

/** Puts back provider/model (and the parameter model) without touching anything else. */
function restoreUpdate(current: AgentSnapshot, restore: AgentObservation): AgentModelUpdate {
  const update: AgentModelUpdate = {
    provider: restore.provider ?? '',
    model: restore.model ?? '',
  };
  const currentParameterModel = current.model_parameters?.model;
  if (currentParameterModel != null && currentParameterModel !== restore.parameterModel) {
    const { model: _model, ...rest } = current.model_parameters ?? {};
    update.model_parameters =
      restore.parameterModel == null ? rest : { ...rest, model: restore.parameterModel };
  }
  return update;
}

interface RollbackResult {
  outcome: 'rolled_back' | 'rollback_incomplete';
  reasons: string[];
  after: AgentObservation | null;
}

/**
 * Restores `restore`'s provider/model on an agent currently observed as `current`. Clean only
 * when the model is back AND every preserved facet matches `expected`; otherwise the record
 * points the operator at the version history instead of guessing.
 */
async function restoreModel(
  id: string,
  current: AgentSnapshot,
  restore: AgentObservation,
  expected: AgentObservation,
  gateway: RetargetGateway,
  options: RetargetOptions,
): Promise<RollbackResult> {
  if (restore.provider == null || restore.model == null) {
    return {
      outcome: 'rollback_incomplete',
      reasons: ['rollback_source_unknown'],
      after: observe(current),
    };
  }
  try {
    await gateway.updateAgent(id, restoreUpdate(current, restore));
  } catch (error) {
    /** Never retried blind: the read below tells whether it landed. */
    if (!(error instanceof RetargetGatewayError) || error.kind === 'rejected') {
      const after = await readObservation(id, gateway, options);
      return {
        outcome: 'rollback_incomplete',
        reasons: [`rollback_rejected:${errorCode(error)}`],
        after,
      };
    }
  }
  const after = await readObservation(id, gateway, options);
  const reasons: string[] = [];
  if (after == null || !sameModel(after, { provider: restore.provider, model: restore.model })) {
    reasons.push('rollback_model_not_restored');
  }
  if (after != null) {
    for (const facet of changedFacets(expected, after))
      reasons.push(`rollback_preserved_differs:${facet}`);
  }
  if (reasons.length > 0) reasons.push('manual_review_version_history');
  return { outcome: reasons.length > 0 ? 'rollback_incomplete' : 'rolled_back', reasons, after };
}

async function readObservation(
  id: string,
  reader: RetargetReader,
  options: RetargetOptions,
): Promise<AgentObservation | null> {
  const agent = await withReadRetry(() => reader.getAgent(id), options);
  return agent ? observe(agent) : null;
}

type WriteResult = { landed: true } | { landed: false; reason: string };

/**
 * Applies the update at most twice: a second attempt only when a re-read proves the first
 * one did not land (same revision as before), never on a rejection.
 */
async function writeOnce(
  entry: RetargetEntry,
  plan: AgentPlan,
  target: ModelRef,
  gateway: RetargetGateway,
  options: RetargetOptions,
): Promise<WriteResult> {
  const update = plan.update as AgentModelUpdate;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await gateway.updateAgent(entry.id, update);
      return { landed: true };
    } catch (error) {
      if (!(error instanceof RetargetGatewayError) || error.kind === 'rejected') {
        return { landed: false, reason: `write_rejected:${errorCode(error)}` };
      }
      const now = await readObservation(entry.id, gateway, options);
      if (now != null && sameModel(now, target)) return { landed: true };
      const untouched = now != null && now.updatedAt === plan.before?.updatedAt;
      if (!untouched || attempt === 2) {
        return { landed: false, reason: `uncertain_write:${errorCode(error)}` };
      }
    }
  }
  return { landed: false, reason: 'uncertain_write' };
}

async function migrateOne(
  entry: RetargetEntry,
  list: RetargetList,
  catalog: ModelCatalog,
  gateway: RetargetGateway,
  recorder: Recorder,
  options: RetargetOptions,
): Promise<void> {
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
  const plan = planAgent(entry, agent, list.target, catalog);
  const planned = { ...base, warnings: plan.warnings, before: plan.before };
  if (plan.action !== 'migrate' || agent == null || plan.before == null || plan.update == null) {
    const outcome = plan.action === 'skip' ? 'skipped' : 'blocked';
    await recorder.record({ ...planned, outcome, reasons: plan.reasons });
    return;
  }

  const write = await writeOnce(entry, plan, list.target, gateway, options);
  let after: AgentObservation | null;
  try {
    after = await readObservation(entry.id, gateway, options);
  } catch (error) {
    await recorder.record({
      ...planned,
      outcome: 'failed',
      reasons: [
        write.landed ? 'unverified_write' : write.reason,
        `read_failed:${errorCode(error)}`,
      ],
    });
    return;
  }
  if (!write.landed) {
    const reasons = [write.reason];
    if (
      after == null ||
      changedFacets(plan.before, after).length > 0 ||
      !sameModel(after, entry.from)
    ) {
      reasons.push('state_changed_after_failed_write');
    }
    await recorder.record({ ...planned, outcome: 'failed', reasons, after });
    return;
  }

  const problems = after
    ? migrationProblems(plan.before, after, list.target, plan.update)
    : ['agent_missing_after_write'];
  if (problems.length === 0) {
    await recorder.record({ ...planned, outcome: 'migrated', after });
    return;
  }

  const current = await withReadRetry(() => gateway.getAgent(entry.id), options);
  if (current == null || !sameModel(observe(current), list.target)) {
    /** Our write did not hold; there is nothing of ours to undo. */
    await recorder.record({ ...planned, outcome: 'failed', reasons: problems, after });
    return;
  }
  const rollback = await restoreModel(
    entry.id,
    current,
    plan.before,
    plan.before,
    gateway,
    options,
  );
  await recorder.record({
    ...planned,
    outcome: rollback.outcome,
    reasons: [...problems, ...rollback.reasons],
    after: rollback.after,
  });
}

/**
 * Migrates each listed agent through the gateway: plan, single write, re-read, verify, and an
 * individual rollback on any failed postcondition. The catalog is read once up front, and any
 * failure to read it aborts the run before the first write.
 */
export async function applyRetarget(
  list: RetargetList,
  gateway: RetargetGateway,
  options: ApplyOptions,
): Promise<RetargetSummary> {
  const recorder = new Recorder(options, 'apply', list.stack);
  const catalog = await withReadRetry(() => gateway.getCatalog(), options);
  const maxFailures = options.maxFailures ?? 0;
  const entries = list.agents.filter((entry) => options.only == null || options.only.has(entry.id));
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
    await migrateOne(entry, list, catalog, gateway, recorder, options);
    halted = recorder.failures > maxFailures;
  }
  return recorder.summary(halted);
}

/**
 * Returns one agent to the model recorded in its `migrated` trail record. Only provider/model
 * (and the parameter model) are written, so edits made after the migration are kept.
 */
export async function rollbackRetarget(
  stack: string,
  record: TrailRecord,
  gateway: RetargetGateway,
  options: RetargetOptions,
): Promise<TrailRecord> {
  const recorder = new Recorder(options, 'rollback', stack);
  const base = { id: record.id, from: record.from, target: record.target, before: record.before };
  if (record.outcome !== 'migrated' || record.before == null || record.target == null) {
    return recorder.record({ ...base, outcome: 'blocked', reasons: ['record_not_migrated'] });
  }
  const current = await withReadRetry(() => gateway.getAgent(record.id), options);
  if (current == null) {
    return recorder.record({ ...base, outcome: 'blocked', reasons: ['not_found'] });
  }
  const observed = observe(current);
  if (!sameModel(observed, record.target)) {
    return recorder.record({
      ...base,
      outcome: 'blocked',
      reasons: ['not_on_target'],
      after: observed,
    });
  }
  const warnings =
    record.after != null && changedFacets(record.after, observed).length > 0
      ? ['edited_since_migration']
      : [];
  const rollback = await restoreModel(
    record.id,
    current,
    record.before,
    observed,
    gateway,
    options,
  );
  return recorder.record({
    ...base,
    outcome: rollback.outcome,
    reasons: rollback.reasons,
    warnings,
    after: rollback.after,
  });
}

/**
 * Read-only conference after a migration: each migrated agent opens, is on the target, the
 * stack serves the target, and its preserved facets equal the pre-migration observation.
 */
export async function verifyRetarget(
  stack: string,
  records: TrailRecord[],
  reader: RetargetReader,
  options: RetargetOptions,
): Promise<RetargetSummary> {
  const recorder = new Recorder(options, 'verify', stack);
  const catalog = await withReadRetry(() => reader.getCatalog(), options);
  const latest = new Map<string, TrailRecord>();
  for (const record of records) {
    if (record.mode === 'apply' && record.outcome === 'migrated') latest.set(record.id, record);
    if (record.mode === 'rollback' && record.outcome === 'rolled_back') latest.delete(record.id);
  }
  for (const record of latest.values()) {
    const base = { id: record.id, from: record.from, target: record.target, before: record.before };
    const after = await readObservation(record.id, reader, options);
    const reasons: string[] = [];
    if (after == null) reasons.push('not_found');
    if (record.target == null || !catalogServes(catalog, record.target))
      reasons.push('target_not_in_catalog');
    if (after != null && record.target != null && !sameModel(after, record.target))
      reasons.push('not_on_target');
    if (after != null && record.before != null) {
      for (const facet of changedFacets(record.before, after))
        reasons.push(`preserved_changed:${facet}`);
    }
    await recorder.record({
      ...base,
      outcome: reasons.length ? 'verify_failed' : 'verified',
      reasons,
      after,
    });
  }
  return recorder.summary();
}
