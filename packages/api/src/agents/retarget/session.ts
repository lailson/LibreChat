import type { HttpRequest } from './http';
import { assertSecretFile, writeSecretFile } from './trail';
import { RetargetSafeError } from './types';

/** The slice of a Playwright `APIResponse` the session reads. */
export interface ResponseLike {
  ok(): boolean;
  status(): number;
  json(): Promise<unknown>;
  /** Playwright's `APIResponse.headers()`: names in lower case. */
  headers(): Record<string, string>;
}

export interface ContextLike {
  request: {
    post(url: string): Promise<ResponseLike>;
    fetch(
      url: string,
      init: {
        method: string;
        headers: Record<string, string>;
        data?: unknown;
        failOnStatusCode: boolean;
        maxRedirects: number;
      },
    ): Promise<ResponseLike>;
  };
  /** Playwright's `BrowserContext.storageState()`: cookies after the refresh rotated them. */
  storageState(): Promise<unknown>;
}

/** The slice of a Playwright `Browser` the session uses; the caller launches it. */
export interface BrowserLike {
  newContext(options: { baseURL: string; storageState: string }): Promise<ContextLike>;
  close(): Promise<void>;
}

export interface BrowserSessionOptions {
  readOnly: boolean;
  /** Playwright storage state of an account that logged in through the UI. */
  storageState: string | undefined;
}

/** Who the session authenticated as, reduced to what scopes the approved list. */
export interface RetargetIdentity {
  tenantId: string | null;
}

/** A session against the stack. `readOnly` sessions must refuse anything but GET. */
export interface RetargetSession {
  request: HttpRequest;
  identity: RetargetIdentity;
  close(): Promise<void>;
}

function storageStatePath(file: string | undefined): string {
  if (!file) {
    throw new RetargetSafeError(
      'RETARGET_STORAGE_STATE must point to a local Playwright storage-state file',
    );
  }
  return assertSecretFile(file);
}

/**
 * Runs one driver step and replaces any failure with a fixed code. Driver messages can carry
 * the request's call log, including the Cookie header of the refresh: they are never printed.
 */
async function step<T>(stage: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof RetargetSafeError) throw error;
    throw new RetargetSafeError(`could not open a session (${stage} failed)`);
  }
}

function identityOf(body: unknown): RetargetIdentity | null {
  const user = (body as { user?: { tenantId?: unknown } } | null)?.user;
  if (user == null || typeof user !== 'object') return null;
  const tenantId = user.tenantId;
  if (tenantId == null) return { tenantId: null };
  return typeof tenantId === 'string' ? { tenantId } : null;
}

/**
 * Opens an authenticated session inside a real browser context: the API bans clients whose
 * User-Agent is not a browser. The storage state is checked before anything is launched; the
 * refresh persists the rotated cookie back to it atomically; the access token stays in memory;
 * a read-only session refuses every method but GET.
 */
export async function openBrowserSession(
  launch: () => Promise<BrowserLike>,
  baseUrl: string,
  options: BrowserSessionOptions,
): Promise<RetargetSession> {
  const storageState = storageStatePath(options.storageState);
  const browser = await step('launch', launch);
  try {
    const context = await step('context', () =>
      browser.newContext({ baseURL: baseUrl, storageState }),
    );
    const refresh = await step('refresh', () => context.request.post('/api/auth/refresh'));
    const body = refresh.ok() ? await refresh.json().catch(() => null) : null;
    const token = (body as { token?: unknown } | null)?.token;
    const identity = identityOf(body);
    if (typeof token !== 'string' || token.length === 0 || identity == null) {
      throw new RetargetSafeError(`could not open a session (refresh status ${refresh.status()})`);
    }
    const rotated = await step('persist', () => context.storageState());
    await step('persist', async () => writeSecretFile(storageState, JSON.stringify(rotated)));

    const headers = { Authorization: `Bearer ${token}` };
    return {
      identity,
      async request(method, path, data) {
        if (options.readOnly && method !== 'GET') {
          throw new RetargetSafeError('read-only session refused a write');
        }
        const response = await context.request.fetch(path, {
          method,
          headers,
          data,
          failOnStatusCode: false,
          maxRedirects: 0,
        });
        return {
          status: response.status(),
          body: await response.json().catch(() => null),
          headers: response.headers(),
        };
      },
      close: () => browser.close(),
    };
  } catch (error) {
    await browser.close().catch(() => undefined);
    throw error;
  }
}
