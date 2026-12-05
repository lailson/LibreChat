import type {
  ModelRef,
  AgentRevision,
  RetargetEntry,
  RetargetGateway,
  AgentModelUpdate,
  AgentObservation,
} from './types';
import type { RetargetOptions } from './read';
import { errorCode, sameModel, observeWith, withReadRetry, readObservation } from './read';
import { MANUAL_REVIEW, WRITE_UNCONFIRMED } from './intent';
import { RetargetGatewayError } from './types';
import { changedFacets } from './fingerprint';

/**
 * The tool's writes: every PATCH (the migration, its retry, the automatic restore and the
 * rollback) is decided on a read made right before it, and is sent only when the server that
 * answered that read announced the precondition. A server swapped mid-run is found there.
 */

/** The server applied a write without confirming it checked the precondition. */
export const PRECONDITION_NOT_APPLIED = 'precondition_not_applied';
/** The read before a write did not announce the precondition: nothing is sent. */
export const UNSUPPORTED = 'precondition_unsupported';

/** True when nothing but our own write could have happened between the two observations. */
export function onlyOurWrite(before: AgentObservation, after: AgentObservation): boolean {
  return before.version != null && after.version === before.version + 1;
}

export function sameRevision(a: AgentObservation, b: AgentObservation): boolean {
  return a.version === b.version && a.updatedAt === b.updatedAt && changedFacets(a, b).length === 0;
}

/** The PATCH precondition for a write decided on `observation`; null when it cannot be pinned. */
export function revisionOf(observation: AgentObservation): AgentRevision | null {
  if (observation.updatedAt == null || observation.version == null) return null;
  if (observation.provider == null) return null;
  return {
    updatedAt: observation.updatedAt,
    version: observation.version,
    provider: observation.provider,
    model: observation.model,
  };
}

export interface RollbackResult {
  outcome: 'rolled_back' | 'rollback_incomplete';
  reasons: string[];
  after: AgentObservation | null;
  /** The server could only take the restore unprotected, or took it so: stop the run. */
  abort?: boolean;
  /** The restore landed on a response that confirmed the precondition. */
  landed?: boolean;
}

/** An observation of the agent from the read a write is decided on. */
export interface WriteBasis {
  observation: AgentObservation | null;
  /** The server that answered that read announced the precondition. */
  supported: boolean;
}

/** The read every PATCH is decided on: the agent, and whether that server checks `expected`. */
export async function readForWrite(
  id: string,
  gateway: RetargetGateway,
  options: RetargetOptions,
): Promise<WriteBasis> {
  const read = await withReadRetry(() => gateway.readAgent(id), options);
  return {
    observation: read.agent ? observeWith(options)(read.agent) : null,
    supported: read.preconditionSupported,
  };
}

/**
 * Whether a restore refused with 429 may be sent again: only when a re-read shows the agent
 * still at the revision the restore was decided on and announces the precondition.
 */
async function restoreRetry(
  id: string,
  current: AgentObservation,
  gateway: RetargetGateway,
  options: RetargetOptions,
): Promise<'yes' | 'no' | 'unsupported'> {
  let basis: WriteBasis;
  try {
    basis = await readForWrite(id, gateway, options);
  } catch {
    return 'no';
  }
  if (basis.observation == null || !sameRevision(basis.observation, current)) return 'no';
  return basis.supported ? 'yes' : 'unsupported';
}

/**
 * Writes `restore`'s provider/model back onto an agent observed as `current`. Clean only when
 * the model is back, exactly one version was added (no other writer landed in between), the
 * parameter model is untouched and every preserved facet matches `expected`. Nothing is sent
 * when the read `current` came from did not announce the precondition.
 */
export async function restoreModel(
  id: string,
  { current, supported }: { current: AgentObservation; supported: boolean },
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
  if (!supported) {
    return {
      outcome: 'rollback_incomplete',
      reasons: [`rollback_refused:${UNSUPPORTED}`, MANUAL_REVIEW],
      after: current,
      abort: true,
    };
  }
  const reasons: string[] = [];
  let abort = false;
  let landed = false;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await gateway.updateAgent(id, restoreRef, revision);
      landed = true;
      break;
    } catch (error) {
      if (error instanceof RetargetGatewayError && error.kind === 'unprotected') {
        reasons.push(PRECONDITION_NOT_APPLIED);
        abort = true;
        break;
      }
      if (error instanceof RetargetGatewayError && error.kind === 'uncertain') {
        /**
         * No response confirmed the precondition: even a clean re-read cannot tell whether a
         * handler without it took the restore. Reported unconfirmed, and the run stops.
         */
        reasons.push(`rollback_unconfirmed:${errorCode(error)}`, WRITE_UNCONFIRMED);
        abort = true;
        break;
      }
      /** A 429 was refused before any handler: retried once, under the write's rules. */
      const retry =
        error instanceof RetargetGatewayError && error.kind === 'transient' && attempt === 1
          ? await restoreRetry(id, current, gateway, options)
          : 'no';
      if (retry === 'yes') continue;
      if (retry === 'unsupported') {
        return {
          outcome: 'rollback_incomplete',
          reasons: [`rollback_refused:${UNSUPPORTED}`, MANUAL_REVIEW],
          after: current,
          abort: true,
        };
      }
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
  const outcome = reasons.length > 0 ? 'rollback_incomplete' : 'rolled_back';
  return { outcome, reasons, after, abort, landed };
}

export type WriteResult =
  | { landed: true }
  | {
      landed: false;
      reason: string;
      /** The server wrote without confirming the precondition: the run must stop. */
      unprotected?: boolean;
      /** Nothing more may be sent to this server: the run must stop. */
      abort?: boolean;
      /** A read after refusal observed that another writer changed the agent. */
      stateChanged?: boolean;
      /**
       * An attempt of ours may have landed without a response confirming the precondition:
       * the run stops, and the next apply reconciles it.
       */
      unconfirmed?: boolean;
    };

/**
 * Applies the update at most twice: a second attempt only after a 429, which the server refused
 * before any handler saw it, and only when a re-read shows the agent unchanged and announces the
 * precondition. A second 429 is a rejection that wrote nothing (`write_rejected:http_429`).
 * Never retried after a rejection or a lost answer. Only a response that confirmed the
 * precondition counts as landed: after a lost answer, even an agent read back on the target may
 * have been written by a handler without it, so that is `unconfirmed`. Both attempts carry the
 * revision of `before` as the PATCH precondition, so a late attempt is refused, on a server with
 * the precondition, instead of landing on a revision it was not decided on.
 */
export async function writeOnce(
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
         * Refused, nothing written. A retry follows only a 429, which no handler saw, so a
         * refused retry leaves nothing of ours either.
         */
        return { landed: false, reason: `write_rejected:${errorCode(error)}` };
      }
      let basis: WriteBasis;
      try {
        basis = await readForWrite(entry.id, gateway, options);
      } catch {
        /** Neither confirmed nor refuted: the intent record is what recovers it. */
        return {
          landed: false,
          reason: `unverified_write:${errorCode(error)}`,
          unconfirmed: true,
        };
      }
      const now = basis.observation;
      if (error.kind === 'transient') {
        /** A 429: refused before any handler saw it, so nothing of ours landed. */
        const untouched = now != null && sameRevision(now, before);
        if (!untouched || attempt === 2) {
          return {
            landed: false,
            reason: `write_rejected:${errorCode(error)}`,
            stateChanged: !untouched,
          };
        }
        if (!basis.supported) {
          /** The retry would reach a server without the precondition: never sent. */
          return { landed: false, reason: `retry_refused:${UNSUPPORTED}`, abort: true };
        }
        continue;
      }
      /**
       * Any other lost answer: an unchanged re-read proves nothing, since the PATCH may still be
       * in flight, possibly towards a handler without the precondition. Never retried.
       */
      if (now != null && sameModel(now, target)) {
        /** It landed, but no response said under which handler. */
        return {
          landed: false,
          reason: `unconfirmed_write:${errorCode(error)}`,
          unconfirmed: true,
        };
      }
      return { landed: false, reason: `uncertain_write:${errorCode(error)}`, unconfirmed: true };
    }
  }
  return { landed: false, reason: 'uncertain_write', unconfirmed: true };
}
