import type {
  ModelRef,
  TrailRecord,
  RetargetList,
  ModelCatalog,
  RetargetReader,
  RetargetOutcome,
  RetargetSummary,
  AgentObservation,
} from './types';
import type { RetargetOptions } from './read';
import { sameModel, withReadRetry, readObservation } from './read';
import { Recorder, sameIntent } from './engine';
import { foreignPendingIntent } from './intent';
import { changedFacets } from './fingerprint';
import { catalogServes } from './checks';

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
    if (foreignPendingIntent(entry.id, records, recorder) != null) {
      await recorder.record({
        ...base,
        outcome: 'verify_failed',
        reasons: ['digest_key_mismatch'],
      });
      continue;
    }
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
