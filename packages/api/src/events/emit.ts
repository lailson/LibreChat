import { createHmac } from 'crypto';
import type { ObservabilityConfig } from 'librechat-data-provider';
import type {
  ProviderEvent,
  ProviderEventPhase,
  ProviderRequestCost,
  ProviderEventEmitter,
} from './types';

/** Schema version: bumps only when a field leaves or changes meaning. */
export const PROVIDER_EVENT_VERSION = 1;

const MAX_PROVIDER_CHARS = 64;
const MAX_MODEL_CHARS = 128;
const UID_HEX_CHARS = 16;
const PHASES: ReadonlySet<ProviderEventPhase> = new Set(['chat', 'title', 'summary', 'tool']);
const COST_SOURCES: ReadonlySet<ProviderRequestCost['cost_source']> = new Set([
  'provider',
  'table',
  'default',
]);

export interface EventEmitterOptions {
  enabled: boolean;
  /** Line sink; production passes `process.stdout.write`, never the winston logger. */
  write: (line: string) => unknown;
  /** Per-tenant HMAC key for `uid`; without it `uid` is omitted. */
  salt?: string;
  logger?: { debug: (message: string) => void };
}

function boundedString(value: unknown, max: number): string {
  return typeof value === 'string' && value !== '' ? value.slice(0, max) : 'unknown';
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function deriveUid(userId: unknown, salt: string | undefined): string | undefined {
  if (!salt || typeof userId !== 'string' || userId === '') {
    return undefined;
  }
  return createHmac('sha256', salt).update(userId).digest('hex').slice(0, UID_HEX_CHARS);
}

function eventFields(event: ProviderEvent): Record<string, unknown> | null {
  if (event.event === 'provider_rate_limited') {
    return {
      code: finiteNumber(event.code),
      retry_after_s: finiteNumber(event.retry_after_s),
    };
  }
  if (event.event === 'provider_request_cost') {
    return {
      cost_usd: finiteNumber(event.cost_usd),
      cost_source: COST_SOURCES.has(event.cost_source) ? event.cost_source : null,
      search_cost_usd: finiteNumber(event.search_cost_usd),
      prompt_tokens: finiteNumber(event.prompt_tokens),
      completion_tokens: finiteNumber(event.completion_tokens),
    };
  }
  return null;
}

/**
 * Builds the line from typed fields only: nothing is spread from the input, so
 * an extra property (an error message, a provider body) can never reach it. An
 * unknown discriminator yields null, and nothing is written.
 */
function toRecord(event: ProviderEvent, salt: string | undefined): Record<string, unknown> | null {
  const fields = eventFields(event);
  if (fields == null) {
    return null;
  }
  const record: Record<string, unknown> = {
    event: event.event,
    v: PROVIDER_EVENT_VERSION,
    ts: new Date().toISOString(),
    provider: boundedString(event.provider, MAX_PROVIDER_CHARS).toLowerCase(),
    model: boundedString(event.model, MAX_MODEL_CHARS),
    ...fields,
    phase: PHASES.has(event.phase) ? event.phase : 'unknown',
  };
  const uid = deriveUid(event.userId, salt);
  if (uid != null) {
    record.uid = uid;
  }
  return record;
}

/**
 * Emits one JSON object per line for the log pipe. Disabled, it writes nothing;
 * a failure to build or write a line is dropped, never thrown into the request.
 */
export function createEventEmitter({
  enabled,
  write,
  salt,
  logger,
}: EventEmitterOptions): ProviderEventEmitter {
  return Object.freeze({
    emit(event: ProviderEvent) {
      if (!enabled) {
        return;
      }
      try {
        const record = toRecord(event, salt);
        if (record == null) {
          logger?.debug('[events] Dropped an event with an unknown discriminator');
          return;
        }
        write(`${JSON.stringify(record)}\n`);
      } catch {
        logger?.debug('[events] Dropped a provider event that could not be written');
      }
    },
  });
}

export interface ConfiguredEventEmitterOptions {
  config?: { observability?: ObservabilityConfig };
  salt?: string;
  output: { write: (line: string) => unknown };
  logger?: { debug: (message: string) => void };
}

/**
 * The emitter for one request, or `undefined` while `observability.events.enabled` is off
 * (the default), so a disabled deployment builds nothing per request.
 */
export function createConfiguredEventEmitter({
  config,
  salt,
  output,
  logger,
}: ConfiguredEventEmitterOptions): ProviderEventEmitter | undefined {
  if (config?.observability?.events?.enabled !== true) {
    return undefined;
  }
  return createEventEmitter({ enabled: true, write: (line) => output.write(line), salt, logger });
}
