import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserLike, ResponseLike } from './session';
import { openBrowserSession } from './session';

/** H2 and H6: the session layer, with a browser stand-in recording what it is asked to do. */
function response(status: number, body: unknown): ResponseLike {
  return {
    ok: () => status >= 200 && status < 300,
    status: () => status,
    json: async () => body,
    headers: () => ({}),
  };
}

function fakeBrowser(
  refresh: ResponseLike = response(200, { token: 'synthetic-token', user: { tenantId: null } }),
) {
  const calls: Array<{ url: string; method?: string; headers?: Record<string, string> }> = [];
  const state = { closed: false, contextOptions: null as unknown };
  const browser: BrowserLike = {
    async newContext(options) {
      state.contextOptions = options;
      return {
        request: {
          post: async (url) => {
            calls.push({ url, method: 'POST' });
            return refresh;
          },
          fetch: async (url, init) => {
            calls.push({ url, method: init.method, headers: init.headers });
            return response(200, { ok: true });
          },
        },
        storageState: async () => ({ cookies: [{ name: 'refreshToken', value: 'rotated' }] }),
      };
    },
    async close() {
      state.closed = true;
    },
  };
  return { browser, calls, state, launch: async () => browser };
}

describe('openBrowserSession', () => {
  let root: string;
  let storageState: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'retarget-session-'));
    storageState = path.join(root, 'state.json');
    fs.writeFileSync(storageState, '{"cookies":[],"origins":[]}', { mode: 0o600 });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('refuses a storage state inside a git working tree before launching a browser', async () => {
    fs.mkdirSync(path.join(root, '.git'));
    const fake = fakeBrowser();
    const launch = jest.fn(fake.launch);

    await expect(
      openBrowserSession(launch, 'https://stack.example', { readOnly: true, storageState }),
    ).rejects.toThrow('inside a git working tree');
    expect(launch).not.toHaveBeenCalled();
  });

  it('refuses a storage state other users can read', async () => {
    fs.chmodSync(storageState, 0o644);
    const fake = fakeBrowser();

    await expect(
      openBrowserSession(fake.launch, 'https://stack.example', { readOnly: true, storageState }),
    ).rejects.toThrow('readable by other users');
  });

  it('refuses a missing storage state', async () => {
    const fake = fakeBrowser();

    await expect(
      openBrowserSession(fake.launch, 'https://stack.example', {
        readOnly: true,
        storageState: '',
      }),
    ).rejects.toThrow('RETARGET_STORAGE_STATE');
  });

  it('authenticates with the refreshed token and refuses writes when read-only', async () => {
    const fake = fakeBrowser();

    const session = await openBrowserSession(fake.launch, 'https://stack.example', {
      readOnly: true,
      storageState,
    });
    const read = await session.request('GET', '/api/models');

    expect(read.status).toBe(200);
    expect(fake.calls[1]).toEqual({
      url: '/api/models',
      method: 'GET',
      headers: { Authorization: 'Bearer synthetic-token' },
    });
    await expect(session.request('PATCH', '/api/agents/agent_a', {})).rejects.toThrow('read-only');
    expect(fake.calls).toHaveLength(2);
    await session.close();
    expect(fake.state.closed).toBe(true);
  });

  it('closes the browser and does not echo the body when the refresh fails', async () => {
    const fake = fakeBrowser(response(200, 'Refresh token not provided'));

    const attempt = openBrowserSession(fake.launch, 'https://stack.example', {
      readOnly: false,
      storageState,
    });

    await expect(attempt).rejects.toThrow('could not open a session (refresh status 200)');
    expect(fake.state.closed).toBe(true);
  });
});
