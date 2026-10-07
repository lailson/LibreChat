const request = require('supertest');
const express = require('express');

/** A fresh route (and limiter store) per app, so no test inherits another's request count. */
function createApp() {
  let jurisDocsRoute;
  jest.isolateModules(() => {
    jurisDocsRoute = require('../jurisDocs');
  });
  const app = express();
  /** Stands in for the global `cors()` the server mounts before every route. */
  app.use((_req, res, next) => {
    res.setHeader('access-control-allow-origin', '*');
    next();
  });
  app.use('/api/juris', jurisDocsRoute);
  return app;
}

describe('/api/juris/docs route', () => {
  const original = process.env.JURIS_DOCS_PROXY_UPSTREAM;
  beforeAll(() => {
    delete process.env.JURIS_DOCS_PROXY_UPSTREAM;
  });
  afterAll(() => {
    if (original !== undefined) {
      process.env.JURIS_DOCS_PROXY_UPSTREAM = original;
    }
  });

  it('never carries the global CORS header, and answers a browser with a page', async () => {
    const res = await request(createApp()).get('/api/juris/docs/abc').set('accept', 'text/html');
    expect(res.status).toBe(404);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
  });

  it('rate-limits per IP with the same page, still without CORS', async () => {
    const app = createApp();
    for (let i = 0; i < 60; i += 1) {
      await request(app).get('/api/juris/docs/abc');
    }
    const res = await request(app).get('/api/juris/docs/abc').set('accept', 'text/html');
    expect(res.status).toBe(429);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.text).toContain('Muitos documentos em pouco tempo');
  });
});
