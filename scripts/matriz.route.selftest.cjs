#!/usr/bin/env node
// Real Playwright routing matcher, no browser, network or provider call.
const assert = require('node:assert/strict');
const path = require('node:path');
const { iso } = require(
  path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib/coreBundle.js'),
);
const { ROTA_CHAT, CANARIO } = require('./lib/matriz.cjs');
assert.equal(iso.urlMatches(undefined, `${CANARIO}/api/agents/chat/agents`, ROTA_CHAT), true);
assert.equal(
  iso.urlMatches(undefined, `${CANARIO}/api/agents/chat/agents`, '**/api/agents/chat'),
  false,
);
assert.equal(iso.urlMatches(undefined, `${CANARIO}/api/agents/chat/stream/id`, ROTA_CHAT), false);
console.log('3 real Playwright routing assertions passed');
