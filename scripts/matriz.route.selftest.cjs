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

const http = require('node:http');
const { test } = require('node:test');
const { criarRotaTemporaria } = require('./lib/matriz.cjs');
test('temporary handler preserves control requests and own fetches over a local HTTP server', async () => {
  let observed = 0;
  const handler = criarRotaTemporaria({
    spec: { preset: { endpoint: 'custom' } },
    tipo: 'simples',
    caso: { saida: 128 },
    observada: () => observed++,
  });
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    try {
      await handler({
        request: () => ({
          method: () => req.method,
          headers: () => req.headers,
          url: () => `http://${req.headers.host}${req.url}`,
          postDataJSON: () => JSON.parse(body),
        }),
        continue: async (options) => {
          res.setHeader('Content-Type', 'application/json');
          res.end(options?.postData ?? body);
        },
        abort: async () => {
          res.statusCode = 400;
          res.end('{}');
        },
      });
    } catch {
      res.statusCode = 500;
      res.end('{}');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const route of [
      'abort',
      'resume',
      'queued-turns',
      'stream/id',
      'queued-turns/id/resume',
    ]) {
      const response = await fetch(`${base}/api/agents/chat/${route}`, {
        method: 'POST',
        body: '{"control":true}',
      });
      assert.deepEqual(await response.json(), { control: true });
    }
    const own = await fetch(`${base}/api/agents/chat/agents`, {
      method: 'POST',
      headers: { 'x-smoke-proprio': '1' },
      body: '{"own":true}',
    });
    assert.deepEqual(await own.json(), { own: true });
    assert.equal(observed, 0);
    const unexpected = await fetch(`${base}/api/agents/chat/unexpected-provider`, {
      method: 'POST',
      body: '{"text":"must not run"}',
    });
    assert.equal(unexpected.status, 400);
    assert.equal(observed, 0);
    const generation = await fetch(`${base}/api/agents/chat/agents`, {
      method: 'POST',
      body: '{"text":"OK"}',
    });
    const body = await generation.json();
    assert.equal(body.isTemporary, true);
    assert.equal(body.max_tokens, 128);
    assert.equal(observed, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
