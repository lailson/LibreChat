/**
 * Operator entry point for moving an explicit list of agents to another model through the
 * app's own agents API. Behavior lives in `packages/api/src/agents/retarget`; this file only
 * opens the browser session. See docs/operations/agent-retarget.md before running it.
 *
 * The API rejects non-browser clients, so requests go through a real Chromium context.
 * Authentication comes from a Playwright storage-state file (RETARGET_STORAGE_STATE), never
 * from arguments, and no credential is printed or written to the trail.
 */
const { chromium } = require('@playwright/test');
const { runRetargetCli } = require('@librechat/api');

async function openSession(baseUrl, { readOnly }) {
  const storageState = process.env.RETARGET_STORAGE_STATE;
  if (!storageState) {
    throw new Error('RETARGET_STORAGE_STATE must point to a local Playwright storage-state file');
  }
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: baseUrl, storageState });
    const refresh = await context.request.post('/api/auth/refresh');
    const session = refresh.ok() ? await refresh.json().catch(() => null) : null;
    if (typeof session?.token !== 'string') {
      throw new Error(`could not open a session (refresh status ${refresh.status()})`);
    }
    const headers = { Authorization: `Bearer ${session.token}` };

    const request = async (method, path, body) => {
      if (readOnly && method !== 'GET') {
        throw new Error('read-only session refused a write');
      }
      const response = await context.request.fetch(path, {
        method,
        headers,
        data: body,
        failOnStatusCode: false,
        maxRedirects: 0,
      });
      return { status: response.status(), body: await response.json().catch(() => null) };
    };
    return { request, close: () => browser.close() };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

runRetargetCli(process.argv.slice(2), { openSession, out: (line) => console.log(line) })
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`error: ${error.message}`);
    process.exit(1);
  });
