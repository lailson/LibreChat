import type { ModelRef, TrailSink, AgentSnapshot, RetargetReader, AgentObservation } from './types';
import { RetargetGatewayError } from './types';
import { observe } from './fingerprint';

/** What every mode shares: its options, the read retry and the observation of an agent. */

const DEFAULT_READ_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 500;

export interface RetargetOptions {
  sink: TrailSink;
  /** HMAC key for every digest; the same key must be used for plan, apply, verify, rollback. */
  digestKey: Buffer;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  readAttempts?: number;
  retryBaseMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function errorCode(error: unknown): string {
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

export function observeWith(options: RetargetOptions): (agent: AgentSnapshot) => AgentObservation {
  return (agent: AgentSnapshot) => observe(agent, options.digestKey);
}

export async function readObservation(
  id: string,
  reader: RetargetReader,
  options: RetargetOptions,
): Promise<AgentObservation | null> {
  const agent = await withReadRetry(() => reader.getAgent(id), options);
  return agent ? observeWith(options)(agent) : null;
}

export function sameModel(observation: AgentObservation, ref: ModelRef): boolean {
  return observation.provider === ref.provider && observation.model === ref.model;
}
