import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { chromium } from '@playwright/test';
import type { AddressInfo } from 'node:net';
import type { BrowserLike } from './session';
import { openBrowserSession } from './session';

/**
 * The session layer against a real headless Chromium and a synthetic stack that behaves like
 * the app where it matters: non-browser clients are refused, and a refresh rotates the
 * refresh cookie and invalidates the previous one. Skipped when Chromium is not installed.
 */
/** Headless launches use the headless shell build of the same revision, when installed. */
function chromiumInstalled(): boolean {
  const executable = chromium.executablePath();
  if (fs.existsSync(executable)) return true;
  const build = executable.split(path.sep).find((part) => /^chromium-\d+$/.test(part));
  if (!build) return false;
  const shell = build.replace('chromium-', 'chromium_headless_shell-');
  const browsers = executable.slice(0, executable.indexOf(build));
  return fs.existsSync(path.join(browsers, shell));
}

const hasChromium = chromiumInstalled();
const maybe = hasChromium ? describe : describe.skip;

/** What the app's `uaParser` accepts from this launcher: a Chromium user agent. */
const BROWSER_UA = /\b(?:HeadlessChrome|Chrome)\/\d+/;

interface Stack {
  url: string;
  nonBrowser: number;
  refreshes: number;
  close(): Promise<void>;
}

function cookieValue(header: string | undefined): string | undefined {
  return header
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('refreshToken='))
    ?.slice('refreshToken='.length);
}

async function startStack(mode: 'rotate' | 'reset'): Promise<Stack> {
  let valid = 'synthetic-cookie-0';
  const state = { nonBrowser: 0, refreshes: 0 };
  const server = http.createServer((req, res) => {
    if (!BROWSER_UA.test(req.headers['user-agent'] ?? '')) {
      state.nonBrowser += 1;
      res.writeHead(403).end();
      return;
    }
    if (req.method === 'POST' && req.url === '/api/auth/refresh') {
      if (mode === 'reset') {
        req.socket.destroy();
        return;
      }
      if (cookieValue(req.headers.cookie) !== valid) {
        res.writeHead(401).end('Refresh token expired');
        return;
      }
      state.refreshes += 1;
      valid = `synthetic-cookie-${state.refreshes}`;
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': `refreshToken=${valid}; Path=/; HttpOnly`,
      });
      res.end(JSON.stringify({ token: 'synthetic-access', user: { tenantId: null } }));
      return;
    }
    const authorized = req.headers.authorization === 'Bearer synthetic-access';
    res.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ openAI: ['m'] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    get nonBrowser() {
      return state.nonBrowser;
    },
    get refreshes() {
      return state.refreshes;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

maybe('openBrowserSession with a real Chromium', () => {
  let root: string;
  let storageState: string;
  const launch = () => chromium.launch() as unknown as Promise<BrowserLike>;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'retarget-chromium-'));
    storageState = path.join(root, 'state.json');
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function writeState(url: string) {
    const domain = new URL(url).hostname;
    const cookie = {
      name: 'refreshToken',
      value: 'synthetic-cookie-0',
      domain,
      path: '/',
      expires: -1,
      httpOnly: true,
      secure: false,
      sameSite: 'Lax',
    };
    fs.writeFileSync(storageState, JSON.stringify({ cookies: [cookie], origins: [] }), {
      mode: 0o600,
    });
  }

  it('keeps working across consecutive commands although each refresh rotates the cookie', async () => {
    const stack = await startStack('rotate');
    writeState(stack.url);
    try {
      for (let command = 0; command < 2; command++) {
        const session = await openBrowserSession(launch, stack.url, {
          readOnly: true,
          storageState,
        });
        const read = await session.request('GET', '/api/models');
        await expect(session.request('PATCH', '/api/agents/agent_a', {})).rejects.toThrow(
          'read-only',
        );
        await session.close();
        expect(read.status).toBe(200);
      }
      expect(stack.refreshes).toBe(2);
      expect(stack.nonBrowser).toBe(0);
      expect(fs.readFileSync(storageState, 'utf8')).toContain('synthetic-cookie-2');
      expect(fs.statSync(storageState).mode & 0o077).toBe(0);
    } finally {
      await stack.close();
    }
  }, 60000);

  it('never puts the cookie in the error when the refresh connection is reset', async () => {
    const stack = await startStack('reset');
    writeState(stack.url);
    try {
      const attempt = openBrowserSession(launch, stack.url, { readOnly: true, storageState });

      const error = await attempt.catch((caught: Error) => caught);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('could not open a session (refresh failed)');
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(
        'synthetic-cookie',
      );
    } finally {
      await stack.close();
    }
  }, 60000);
});
