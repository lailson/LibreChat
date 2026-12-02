/**
 * Operator entry point for moving an explicit list of agents to another model through the
 * app's own agents API. Behavior lives in `packages/api/src/agents/retarget`; this file only
 * supplies the browser. See docs/agent-retarget-cli.md before running it.
 *
 * Authentication comes from a Playwright storage-state file (RETARGET_STORAGE_STATE). Only
 * messages the module wrote are printed: driver errors can carry request headers.
 */
const { chromium } = require('@playwright/test');
const {
  RetargetExit,
  runRetargetCli,
  openBrowserSession,
  describeRetargetFailure,
} = require('@librechat/api');

const openSession = (baseUrl, { readOnly }) =>
  openBrowserSession(() => chromium.launch(), baseUrl, {
    readOnly,
    storageState: process.env.RETARGET_STORAGE_STATE,
  });

runRetargetCli(process.argv.slice(2), { openSession, out: (line) => console.log(line) })
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`error: ${describeRetargetFailure(error)}`);
    process.exit(RetargetExit.refused);
  });
