import type { TrailRecord, RetargetList, RetargetOutcome } from './types';
import { digestKeyId } from './fingerprint';

/**
 * What the trail says about an agent's earlier writes: which intent is still unsettled, which
 * failure still waits for a human, and which record a rollback starts from. Pure functions over
 * the records; the engine decides what to do with the answers.
 */

export const MANUAL_REVIEW = 'manual_review_version_history';
/** A write was sent and its effect is unknown; the next apply reconciles it first. */
export const WRITE_UNCONFIRMED = 'write_unconfirmed';
/**
 * A run whose own write was refused (nothing of it landed) found an earlier write still
 * unconfirmed: the record keeps that write pending, since an agent read unchanged does not
 * prove a PATCH still in flight never lands.
 */
export const EARLIER_WRITE_UNCONFIRMED = 'earlier_write_unconfirmed';
/** Prefix of the reason recorded when the capability check before a write failed. */
export const PROBE_FAILED = 'probe_failed';

/** Which records belong to a list: its stack, origin and tenant, and (in scope) its key. */
export interface TrailScope {
  readonly keyId: string;
  /** Written for this list's stack, origin and tenant, whatever its key. */
  sameTarget(record: TrailRecord): boolean;
  /** Written for this list's stack, origin and tenant, under this key. */
  inScope(record: TrailRecord): boolean;
}

export function trailScope(list: RetargetList, digestKey: Buffer): TrailScope {
  const keyId = digestKeyId(digestKey);
  const sameTarget = (record: TrailRecord) =>
    record.stack === list.stack &&
    record.origin === list.origin &&
    record.tenantId === list.tenantId;
  return {
    keyId,
    sameTarget,
    inScope: (record) => sameTarget(record) && record.digestKeyId === keyId,
  };
}

/** Records that say nothing new about the agent: the record before them still stands. */
export const PASSIVE: ReadonlySet<RetargetOutcome> = new Set([
  'writing',
  'blocked',
  'not_attempted',
]);

/**
 * A failure recorded before anything was sent for the agent: a read that failed before it
 * observed the agent, or a capability check that refused the run. It says nothing about an
 * earlier write.
 */
function wroteNothing(record: TrailRecord): boolean {
  if (record.outcome !== 'failed') return false;
  return record.before == null || record.reasons.some((r) => r.startsWith(`${PROBE_FAILED}:`));
}

/** A later record that tells whether the write of an earlier intent landed, or undid it. */
function settlesIntent(record: TrailRecord): boolean {
  if (PASSIVE.has(record.outcome) || wroteNothing(record)) return false;
  return !record.reasons.some((r) => r === WRITE_UNCONFIRMED || r === EARLIER_WRITE_UNCONFIRMED);
}

/** This list's actions on the agent (any key: rotating it must not hide a pending review). */
export function actionsOn(id: string, trail: TrailRecord[], scope: TrailScope): TrailRecord[] {
  return trail.filter(
    (record) =>
      record.id === id &&
      scope.sameTarget(record) &&
      (record.mode === 'apply' || record.mode === 'rollback' || record.mode === 'resolve'),
  );
}

/**
 * The agent's latest apply intent in scope, when that write's effect is still unknown: no
 * later record settled it. A later run that halted before the agent (`not_attempted`), could
 * not read it (`read_failed`), stopped at the capability check (`probe_failed`), left its own
 * write unconfirmed or had it refused over this one (`earlier_write_unconfirmed`) does not
 * settle it; a reconciliation, a rollback or a resolution recorded since does.
 */
export function pendingIntent(
  id: string,
  trail: TrailRecord[],
  scope: TrailScope,
): TrailRecord | null {
  const actions = actionsOn(id, trail, scope).filter((record) => scope.inScope(record));
  let index = actions.length - 1;
  while (index >= 0 && !(actions[index].mode === 'apply' && actions[index].outcome === 'writing')) {
    index--;
  }
  if (index < 0) return null;
  const intent = actions[index];
  if (intent.before == null) return null;
  return actions.slice(index + 1).some(settlesIntent) ? null : intent;
}

/** A later action under another key cannot settle an intent whose digest it cannot check. */
export function foreignPendingIntent(
  id: string,
  trail: TrailRecord[],
  scope: TrailScope,
): TrailRecord | null {
  const keys = new Set(
    actionsOn(id, trail, scope)
      .filter((record) => record.digestKeyId !== scope.keyId)
      .map((record) => record.digestKeyId),
  );
  for (const keyId of keys) {
    const foreignScope: TrailScope = {
      keyId,
      sameTarget: scope.sameTarget,
      inScope: (record) => scope.sameTarget(record) && record.digestKeyId === keyId,
    };
    const pending = pendingIntent(id, trail, foreignScope);
    if (pending != null) return pending;
  }
  return null;
}

/**
 * True when the agent's latest meaningful action asked for manual review and no operator has
 * recorded a resolution since. Re-running apply must not turn that into a skip or a success.
 */
export function reviewPending(id: string, trail: TrailRecord[], scope: TrailScope): boolean {
  /** A run that could not read the agent or check the stack wrote nothing: the review stands. */
  const meaningful = actionsOn(id, trail, scope).filter(
    (r) => !PASSIVE.has(r.outcome) && !wroteNothing(r),
  );
  const latest = meaningful[meaningful.length - 1];
  return latest != null && latest.mode !== 'resolve' && latest.reasons.includes(MANUAL_REVIEW);
}

export const ROLLBACK_SOURCES: ReadonlySet<RetargetOutcome> = new Set(['migrated', 'writing']);

/**
 * The record a rollback of `id` must start from: the latest migration (or interrupted intent),
 * looking past no-op applies, blocks, failures that wrote nothing and unconfirmed failures
 * recorded after it. A clean rollback or a resolution recorded since is returned instead, so
 * the engine refuses it rather than restoring from a migration already undone or accepted.
 */
export function rollbackSource(
  id: string,
  trail: TrailRecord[],
  scope: TrailScope,
): TrailRecord | undefined {
  const actions = actionsOn(id, trail, scope);
  for (let index = actions.length - 1; index >= 0; index--) {
    const record = actions[index];
    if (record.mode === 'resolve') return record;
    if (record.mode === 'rollback') {
      if (record.outcome === 'rolled_back') return record;
      continue;
    }
    if (ROLLBACK_SOURCES.has(record.outcome)) return record;
    const unconfirmed =
      record.outcome === 'failed' &&
      record.reasons.some((r) => r === WRITE_UNCONFIRMED || r === EARLIER_WRITE_UNCONFIRMED);
    const passive = PASSIVE.has(record.outcome) || wroteNothing(record);
    if (record.outcome === 'skipped' || passive || unconfirmed) continue;
    return record;
  }
  return undefined;
}
