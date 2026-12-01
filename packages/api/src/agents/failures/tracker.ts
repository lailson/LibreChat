import { readModelLabel } from './report';

const MAX_ERROR_GRAPH_NODES = 32;
const MAX_AGGREGATE_ENTRIES_INSPECTED = 32;

type ObjectLike = object | ((...args: never[]) => unknown);

/** In-flight calls a tracker remembers; a run past this many concurrent calls forgets the oldest. */
export const MAX_CALLS_IN_FLIGHT = 256;

/** Which provider and model a failed call went to, as LangChain reports it at call start. */
export interface ModelIdentity {
  readonly provider?: string;
  readonly model?: string;
}

export interface ModelErrorTrackerCallback {
  readonly name: 'librechat-upstream-model-error-tracker';
  readonly awaitHandlers: true;
  readonly handleChatModelStart: (
    llm: unknown,
    messages: unknown,
    runId?: string,
    parentRunId?: string,
    extraParams?: unknown,
    tags?: unknown,
    metadata?: Record<string, unknown>,
  ) => void;
  readonly handleLLMEnd: (output: unknown, runId?: string) => void;
  readonly handleLLMError: (error: unknown, runId?: string) => void;
}

export interface ModelErrorTracker {
  readonly callback: ModelErrorTrackerCallback;
  readonly getUpstreamModelError: (error: unknown) => object | null;
  readonly getModelIdentity: (error: object) => ModelIdentity | undefined;
}

function readModelIdentity(
  metadata: Record<string, unknown> | undefined,
): ModelIdentity | undefined {
  if (metadata == null || typeof metadata !== 'object') {
    return undefined;
  }
  const provider = readModelLabel(readProperty(metadata, 'ls_provider'));
  const model = readModelLabel(readProperty(metadata, 'ls_model_name'));
  if (provider == null && model == null) {
    return undefined;
  }
  return {
    ...(provider != null ? { provider } : {}),
    ...(model != null ? { model } : {}),
  };
}

function isObjectLike(value: unknown): value is ObjectLike {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function readProperty(value: ObjectLike, property: PropertyKey): unknown {
  try {
    return Reflect.get(value, property);
  } catch {
    return undefined;
  }
}

function isArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

/**
 * Tracks errors observed at the chat-model callback boundary. Hosts consult
 * the tracker only after the complete graph rejects, so retries and fallbacks
 * that recover never classify an otherwise successful run as upstream.
 */
export function createModelErrorTracker(): ModelErrorTracker {
  const modelErrors = new WeakSet<object>();
  /** In-flight calls only: an entry leaves when its call ends or fails. */
  const callsInFlight = new Map<string, ModelIdentity>();
  const errorIdentities = new WeakMap<object, ModelIdentity>();

  const callback: ModelErrorTrackerCallback = Object.freeze({
    name: 'librechat-upstream-model-error-tracker',
    awaitHandlers: true,
    handleChatModelStart(
      _llm: unknown,
      _messages: unknown,
      runId?: string,
      _parentRunId?: string,
      _extraParams?: unknown,
      _tags?: unknown,
      metadata?: Record<string, unknown>,
    ) {
      const identity = readModelIdentity(metadata);
      if (typeof runId !== 'string' || identity == null) {
        return;
      }
      if (callsInFlight.size >= MAX_CALLS_IN_FLIGHT) {
        const oldest = callsInFlight.keys().next();
        if (oldest.done !== true) {
          callsInFlight.delete(oldest.value);
        }
      }
      callsInFlight.set(runId, identity);
    },
    handleLLMEnd(_output: unknown, runId?: string) {
      if (typeof runId === 'string') {
        callsInFlight.delete(runId);
      }
    },
    handleLLMError(error: unknown, runId?: string) {
      const identity = typeof runId === 'string' ? callsInFlight.get(runId) : undefined;
      if (typeof runId === 'string') {
        callsInFlight.delete(runId);
      }
      if (isObjectLike(error)) {
        modelErrors.add(error);
        if (identity != null) {
          errorIdentities.set(error, identity);
        }
      }
    },
  });

  const getUpstreamModelError = (error: unknown): object | null => {
    if (!isObjectLike(error)) {
      return null;
    }

    const pendingCauses: ObjectLike[] = [error];
    const pendingAggregates: ObjectLike[] = [];
    const queued = new WeakSet<object>([error]);
    let visitedCount = 0;
    let aggregateEntriesInspected = 0;

    while (
      (pendingCauses.length > 0 || pendingAggregates.length > 0) &&
      visitedCount < MAX_ERROR_GRAPH_NODES
    ) {
      const current = pendingCauses.pop() ?? pendingAggregates.pop();
      if (current == null) {
        continue;
      }
      visitedCount += 1;

      if (modelErrors.has(current)) {
        return current;
      }

      const cause = readProperty(current, 'cause');
      const errors = readProperty(current, 'errors');

      /** Aggregate entries use a secondary worklist, so even a maximally wide
       * aggregate cannot consume the node budget before the standard cause
       * chain is examined. */
      if (isArray(errors)) {
        const length = readProperty(errors, 'length');
        const boundedLength =
          typeof length === 'number' && Number.isSafeInteger(length) && length > 0
            ? Math.min(length, MAX_AGGREGATE_ENTRIES_INSPECTED)
            : 0;
        for (
          let index = boundedLength - 1;
          index >= 0 && aggregateEntriesInspected < MAX_AGGREGATE_ENTRIES_INSPECTED;
          index -= 1
        ) {
          aggregateEntriesInspected += 1;
          const nested = readProperty(errors, index);
          if (isObjectLike(nested) && !queued.has(nested)) {
            queued.add(nested);
            pendingAggregates.push(nested);
          }
        }
      }

      if (isObjectLike(cause) && !queued.has(cause)) {
        queued.add(cause);
        pendingCauses.push(cause);
      }
    }

    return null;
  };

  const getModelIdentity = (error: object): ModelIdentity | undefined => errorIdentities.get(error);

  return Object.freeze({ callback, getUpstreamModelError, getModelIdentity });
}
