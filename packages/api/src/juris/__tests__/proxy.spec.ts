import express from 'express';
import request from 'supertest';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { ReadableStream } from 'node:stream/web';
import { fetch as undiciFetch, Response as UndiciResponse } from 'undici';
import type { Express, Request, Response } from 'express';
import {
  joinJurisDocTarget,
  decodeJurisSubPath,
  proxyJurisDocument,
  getJurisDocsUpstream,
  getJurisDocsRewritePair,
} from '../proxy';

jest.mock('undici', () => ({ ...jest.requireActual('undici'), fetch: jest.fn() }));

const UPSTREAM = 'https://api.vendor.example.com/v1/docs';

function setUpstream(value: string | undefined): void {
  if (value === undefined) {
    delete process.env.JURIS_DOCS_PROXY_UPSTREAM;
  } else {
    process.env.JURIS_DOCS_PROXY_UPSTREAM = value;
  }
}

describe('decodeJurisSubPath', () => {
  it('decodes valid document ids', () => {
    expect(decodeJurisSubPath('/trf1-acordao-10052945020254019999-20250716/inteiro-teor')).toBe(
      'trf1-acordao-10052945020254019999-20250716/inteiro-teor',
    );
  });

  it.each([
    ['leading ..', '/../secret'],
    ['encoded leading ..', '/%2e%2e/secret'],
    ['encoded separator', '/..%2Fsecret'],
    ['double-encoded', '/%2e%2e%2fsecret'],
    ['empty segment', '/good//inteiro-teor'],
    ['dot segment', '/good/./inteiro-teor'],
    ['no sub-path', '/'],
    ['invalid escape', '/goo%zzd/inteiro-teor'],
    ['encoded slash inside a segment', '/x%2Fy'],
  ])('rejects %s', (_case, path) => {
    expect(decodeJurisSubPath(path)).toBeUndefined();
  });

  it('tolerates leading and trailing slashes', () => {
    expect(decodeJurisSubPath('/x/inteiro-teor/')).toBe('x/inteiro-teor');
  });
});

describe('getJurisDocsUpstream / joinJurisDocTarget', () => {
  const original = process.env.JURIS_DOCS_PROXY_UPSTREAM;
  afterAll(() => setUpstream(original));

  it('composes the target without double slashes, whatever the base form', () => {
    setUpstream(`${UPSTREAM}/`);
    const base = getJurisDocsUpstream();
    expect(base && joinJurisDocTarget(base, 'x/inteiro-teor')).toBe(`${UPSTREAM}/x/inteiro-teor`);
    setUpstream('https://api.vendor.example.com');
    const root = getJurisDocsUpstream();
    expect(root && joinJurisDocTarget(root, 'x')).toBe('https://api.vendor.example.com/x');
  });

  it.each([
    ['unset', undefined],
    ['loopback literal', 'http://127.0.0.1:8811/v1/docs'],
    ['private literal', 'http://10.0.0.5/v1/docs'],
    ['bracketed v6 loopback', 'http://[::1]/v1/docs'],
    ['credentials', 'https://u:p@api.vendor.example.com/v1/docs'],
    ['query', `${UPSTREAM}?a=1`],
    ['not a URL', 'nope'],
  ])('refuses %s', (_case, value) => {
    setUpstream(value);
    expect(getJurisDocsUpstream()).toBeUndefined();
  });

  it('derives the rewrite pair from the upstream and DOMAIN_SERVER', () => {
    setUpstream(`${UPSTREAM}/`);
    process.env.DOMAIN_SERVER = 'https://app.example.com/';
    try {
      expect(getJurisDocsRewritePair()).toBe(
        'api.vendor.example.com/v1/docs=https://app.example.com/api/juris/docs',
      );
      setUpstream('https://api.vendor.example.com:8443/v1/docs');
      expect(getJurisDocsRewritePair()).toBe(
        'api.vendor.example.com/v1/docs=https://app.example.com/api/juris/docs',
      );
      process.env.DOMAIN_SERVER = 'https://app.example.com/sub/';
      expect(getJurisDocsRewritePair()).toBe(
        'api.vendor.example.com/v1/docs=https://app.example.com/sub/api/juris/docs',
      );
      setUpstream('http://10.0.0.5/v1/docs');
      expect(getJurisDocsRewritePair()).toBeUndefined();
    } finally {
      delete process.env.DOMAIN_SERVER;
    }
    setUpstream(UPSTREAM);
    expect(getJurisDocsRewritePair()).toBeUndefined();
  });

  it('accepts a hostname that merely starts like a private IPv6 prefix', () => {
    setUpstream('https://fdocs.vendor.example.com/v1/docs');
    expect(getJurisDocsUpstream()?.hostname).toBe('fdocs.vendor.example.com');
  });

  it('refuses plain http in production', () => {
    process.env.NODE_ENV = 'production';
    setUpstream('http://vendor.example.com/v1/docs');
    try {
      expect(getJurisDocsUpstream()).toBeUndefined();
    } finally {
      delete process.env.NODE_ENV;
    }
  });
});

describe('proxyJurisDocument', () => {
  const original = process.env.JURIS_DOCS_PROXY_UPSTREAM;
  const fetchSpy = jest.mocked(undiciFetch);
  let app: Express;

  function upstreamAnswers(
    body: ConstructorParameters<typeof UndiciResponse>[0],
    init: ConstructorParameters<typeof UndiciResponse>[1],
  ): void {
    fetchSpy.mockResolvedValue(new UndiciResponse(body, init));
  }

  beforeEach(() => {
    setUpstream(UPSTREAM);
    fetchSpy.mockReset();
    app = express();
    /** Stands in for the global `cors()` the server mounts before every route. */
    app.use((_req, res, next) => {
      res.setHeader('access-control-allow-origin', '*');
      next();
    });
    app.use('/api/juris/docs', proxyJurisDocument);
  });
  afterAll(() => setUpstream(original));

  it('relays an HTML document sandboxed, through the SSRF-safe dispatcher', async () => {
    upstreamAnswers('<h1>Acórdão</h1>', { status: 200, headers: { 'content-type': 'text/html' } });
    const res = await request(app).get('/api/juris/docs/abc/inteiro-teor');
    expect(res.status).toBe(200);
    expect(res.text).toBe('<h1>Acórdão</h1>');
    expect(res.headers['content-security-policy']).toBe('sandbox');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['cache-control']).toBe('private, max-age=3600');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledWith(
      `${UPSTREAM}/abc/inteiro-teor`,
      expect.objectContaining({ redirect: 'manual', dispatcher: expect.anything() }),
    );
  });

  it('keeps the upstream content type as declared, without an added charset', async () => {
    upstreamAnswers('ok', { status: 200, headers: { 'content-type': 'text/html' } });
    const res = await request(app).get('/api/juris/docs/abc');
    expect(res.headers['content-type']).toBe('text/html');
  });

  it('answers HEAD with the headers only, without relaying the body', async () => {
    const cancel = jest.fn().mockResolvedValue(undefined);
    const body = new ReadableStream<Uint8Array>({ cancel });
    upstreamAnswers(body, { status: 200, headers: { 'content-type': 'text/html' } });
    const res = await request(app).head('/api/juris/docs/abc');
    expect(res.status).toBe(200);
    expect(res.headers['content-security-policy']).toBe('sandbox');
    expect(cancel).toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ method: 'HEAD' }),
    );
  });

  it('answers a browser that sends */* with the page too (in-app browsers)', async () => {
    upstreamAnswers('x', { status: 400, headers: { 'content-type': 'text/html' } });
    const res = await request(app).get('/api/juris/docs/abc').set('accept', '*/*');
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers.vary).toMatch(/Accept/);
  });

  it('answers HEAD on an error with the status and no body', async () => {
    upstreamAnswers(null, { status: 404 });
    const res = await request(app).head('/api/juris/docs/abc');
    expect(res.status).toBe(404);
    expect(res.text).toBeUndefined();
  });

  it('answers 405 to other methods without calling the upstream', async () => {
    const res = await request(app).post('/api/juris/docs/abc');
    expect(res.status).toBe(405);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('never relays the upstream content-length (undici decodes a compressed body)', async () => {
    upstreamAnswers('<p>decoded and longer</p>', {
      status: 200,
      headers: { 'content-type': 'text/html', 'content-length': '7' },
    });
    const res = await request(app).get('/api/juris/docs/abc');
    expect(res.text).toBe('<p>decoded and longer</p>');
  });

  it('keeps the trailing slash the link carried, and never an empty ? or # of the base', async () => {
    setUpstream(`${UPSTREAM}#`);
    upstreamAnswers('ok', { status: 200, headers: { 'content-type': 'text/html' } });
    await request(app).get('/api/juris/docs/abc/inteiro-teor/');
    expect(fetchSpy).toHaveBeenCalledWith(`${UPSTREAM}/abc/inteiro-teor/`, expect.anything());
  });

  it('answers a browser with a Portuguese page, never with the vendor body', async () => {
    upstreamAnswers('<title>vendor error</title>', {
      status: 400,
      headers: { 'content-type': 'text/html' },
    });
    const res = await request(app)
      .get('/api/juris/docs/trf1-acordao-10034800320254019999/inteiro-teor')
      .set('accept', 'text/html,application/xhtml+xml,*/*;q=0.8');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['content-security-policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    );
    expect(res.text).toContain('Link de documento inválido');
    expect(res.text).not.toContain('vendor error');
  });

  it.each([
    [400, 400, 'Invalid document link'],
    [404, 404, 'Document not found'],
    [500, 502, 'Document is temporarily unavailable'],
  ])('maps the vendor %i to %i for an API client', async (vendor, ours, message) => {
    upstreamAnswers('x', { status: vendor, headers: { 'content-type': 'text/html' } });
    const res = await request(app).get('/api/juris/docs/abc').set('accept', 'application/json');
    expect(res.status).toBe(ours);
    expect(res.body).toEqual({ message });
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers.vary).toMatch(/Accept/);
  });

  it('maps a vendor 410 to not found', async () => {
    upstreamAnswers(null, { status: 410 });
    const res = await request(app).get('/api/juris/docs/abc').set('accept', 'application/json');
    expect(res.status).toBe(404);
  });

  it('keeps the global nosniff on a JSON error', async () => {
    const withHelmet = express();
    withHelmet.use((_req, res, next) => {
      res.setHeader('x-content-type-options', 'nosniff');
      next();
    });
    withHelmet.use('/api/juris/docs', proxyJurisDocument);
    upstreamAnswers(null, { status: 404 });
    const res = await request(withHelmet)
      .get('/api/juris/docs/abc')
      .set('accept', 'application/json');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('keeps a document id that starts with "docs"', async () => {
    upstreamAnswers('ok', { status: 200, headers: { 'content-type': 'text/html' } });
    await request(app).get('/api/juris/docs/docs-123/inteiro-teor');
    expect(fetchSpy).toHaveBeenCalledWith(`${UPSTREAM}/docs-123/inteiro-teor`, expect.anything());
  });

  it('answers 400 on a traversal without calling the upstream', async () => {
    const res = await request(app).get('/api/juris/docs/..%2Fsecret/x');
    expect(res.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('answers 404 when the proxy is not configured', async () => {
    setUpstream(undefined);
    const res = await request(app).get('/api/juris/docs/abc');
    expect(res.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing document', null, { status: 404 }, 404],
    ['an upstream error', 'x', { status: 500, headers: { 'content-type': 'text/html' } }, 502],
    ['a redirect', null, { status: 302, headers: { location: 'http://169.254.169.254/' } }, 502],
    [
      'an unsupported type',
      '{}',
      { status: 200, headers: { 'content-type': 'application/json' } },
      502,
    ],
    [
      'a look-alike type',
      'x',
      { status: 200, headers: { 'content-type': 'text/html-sandboxed' } },
      502,
    ],
    [
      'a declared oversized body',
      'x',
      { status: 200, headers: { 'content-type': 'text/html', 'content-length': '6000000' } },
      502,
    ],
  ])('maps %s without relaying it', async (_case, body, init, expected) => {
    upstreamAnswers(body, init);
    const res = await request(app).get('/api/juris/docs/abc');
    expect(res.status).toBe(expected);
    expect(res.headers['content-security-policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    );
  });

  it('cuts a body that exceeds the cap mid-stream', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
    });
    upstreamAnswers(stream, { status: 200, headers: { 'content-type': 'text/html' } });
    await expect(request(app).get('/api/juris/docs/abc')).rejects.toThrow();
  });

  it('answers 502 when the dispatcher refuses the connection', async () => {
    fetchSpy.mockRejectedValue(new TypeError('fetch failed'));
    const res = await request(app).get('/api/juris/docs/abc');
    expect(res.status).toBe(502);
  });
});

describe('juris transfer admission bounds', () => {
  const fetchSpy = undiciFetch as jest.MockedFunction<typeof undiciFetch>;
  const requestFor = (ip: string) =>
    ({ method: 'HEAD', ip, path: '/doc', headers: {}, accepts: () => 'json' }) as Request;
  const responseFor = () =>
    Object.assign(new EventEmitter(), {
      removeHeader: jest.fn(),
      setHeader: jest.fn(),
      set: jest.fn(),
      status: jest.fn().mockReturnThis(),
      end: jest.fn(),
      vary: jest.fn(),
      json: jest.fn(),
      writableEnded: false,
    }) as unknown as Response;

  beforeEach(() => setUpstream(UPSTREAM));
  afterEach(() => jest.useRealTimers());

  it('admits only three transfers per IP while keeping thirty global slots', async () => {
    const release: Array<() => void> = [];
    fetchSpy.mockImplementation(
      () =>
        new Promise((resolve) => {
          release.push(() =>
            resolve(new UndiciResponse(null, { headers: { 'content-type': 'text/html' } })),
          );
        }),
    );
    const pending: Promise<void>[] = [];
    try {
      for (let ip = 1; ip <= 10; ip++) {
        for (let slot = 0; slot < 3; slot++) {
          pending.push(proxyJurisDocument(requestFor(`203.0.113.${ip}`), responseFor()));
        }
        const refused = responseFor();
        const attempt = proxyJurisDocument(requestFor(`203.0.113.${ip}`), refused);
        pending.push(attempt);
        expect(refused.status).toHaveBeenCalledWith(503);
      }
      const full = responseFor();
      await proxyJurisDocument(requestFor('203.0.113.50'), full);
      expect(full.status).toHaveBeenCalledWith(503);
      expect(release).toHaveLength(30);
    } finally {
      release.forEach((done) => done());
      await Promise.all(pending);
    }
    fetchSpy.mockResolvedValue(
      new UndiciResponse(null, { headers: { 'content-type': 'text/html' } }),
    );
    const resumed = responseFor();
    await proxyJurisDocument(requestFor('203.0.113.1'), resumed);
    expect(resumed.status).toHaveBeenCalledWith(200);
  });

  it('aborts a nonresponding upstream within thirty seconds and frees its slot', async () => {
    jest.useFakeTimers();
    let upstreamSignal: AbortSignal | undefined;
    fetchSpy.mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          upstreamSignal = options?.signal ?? undefined;
          upstreamSignal?.addEventListener('abort', () => reject(new Error('Aborted')), {
            once: true,
          });
        }),
    );
    const response = responseFor();
    const pending = proxyJurisDocument(requestFor('203.0.113.1'), response);
    await jest.advanceTimersByTimeAsync(9_999);
    expect(upstreamSignal?.aborted).toBe(false);
    // A silent upstream hits the stricter ten-second idle cap before the total deadline.
    await jest.advanceTimersByTimeAsync(20_001);
    await pending;
    expect(upstreamSignal?.aborted).toBe(true);
    expect(response.status).toHaveBeenCalledWith(504);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('aborts an active but endless transfer at exactly thirty seconds', async () => {
    jest.useFakeTimers();
    let upstreamSignal: AbortSignal | undefined;
    let producer: ReturnType<typeof setInterval>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        producer = setInterval(() => controller.enqueue(new Uint8Array([120])), 5_000);
      },
      cancel() {
        clearInterval(producer);
      },
    });
    fetchSpy.mockImplementation(async (_url, options) => {
      upstreamSignal = options?.signal ?? undefined;
      return new UndiciResponse(body, { headers: { 'content-type': 'text/html' } });
    });
    const stream = new PassThrough();
    stream.resume();
    const response = Object.assign(stream, {
      removeHeader: jest.fn(),
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      headersSent: true,
    });
    const req = requestFor('203.0.113.2');
    req.method = 'GET';
    const pending = proxyJurisDocument(req, response as unknown as Response);
    try {
      await jest.advanceTimersByTimeAsync(29_999);
      expect(upstreamSignal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await pending;
      expect(upstreamSignal?.aborted).toBe(true);
      expect(stream.destroyed).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      clearInterval(producer!);
      stream.destroy();
    }
  });

  it('sets a thirty-second absolute transfer deadline', async () => {
    jest.useFakeTimers();
    const timers = jest.spyOn(global, 'setTimeout');
    fetchSpy.mockResolvedValue(
      new UndiciResponse(null, { headers: { 'content-type': 'text/html' } }),
    );
    await proxyJurisDocument(requestFor('203.0.113.1'), responseFor());
    expect(timers).toHaveBeenCalledWith(expect.any(Function), 30_000);
    expect(jest.getTimerCount()).toBe(0);
  });
});
