import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { decodeJurisSubPath, resolveJurisDocTarget } from '../proxy';

/**
 * `proxyJurisDocument` is exercised through a real local HTTP upstream in the route-level suite
 * (`api/test`); this file pins the pure parts: the sub-path decoder and the target composition.
 */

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

  it('tolerates leading and trailing slashes and a query-like tail', () => {
    expect(decodeJurisSubPath('/x/inteiro-teor/')).toBe('x/inteiro-teor');
    expect(decodeJurisSubPath('/x/inteiro-teor?ignored')).toBe('x/inteiro-teor');
  });
});

describe('resolveJurisDocTarget', () => {
  const original = process.env.JURIS_DOCS_PROXY_UPSTREAM;

  beforeAll(() => {
    process.env.JURIS_DOCS_PROXY_UPSTREAM = 'https://api.vendor.example.com/v1/docs/';
  });
  afterAll(() => {
    if (original === undefined) {
      delete process.env.JURIS_DOCS_PROXY_UPSTREAM;
    } else {
      process.env.JURIS_DOCS_PROXY_UPSTREAM = original;
    }
  });

  it('composes the target without double slashes, whatever the base form', () => {
    expect(resolveJurisDocTarget('x/inteiro-teor')).toBe(
      'https://api.vendor.example.com/v1/docs/x/inteiro-teor',
    );
    process.env.JURIS_DOCS_PROXY_UPSTREAM = 'https://api.vendor.example.com';
    expect(resolveJurisDocTarget('x/inteiro-teor')).toBe(
      'https://api.vendor.example.com/x/inteiro-teor',
    );
  });

  it('returns nothing without an upstream or with an invalid sub-path', () => {
    delete process.env.JURIS_DOCS_PROXY_UPSTREAM;
    expect(resolveJurisDocTarget('x/inteiro-teor')).toBeUndefined();
    process.env.JURIS_DOCS_PROXY_UPSTREAM = 'https://api.vendor.example.com/v1/docs/';
    expect(resolveJurisDocTarget('../x')).toBeUndefined();
  });

  it('refuses loopback or private IP-literal upstreams and plain http in production', () => {
    process.env.JURIS_DOCS_PROXY_UPSTREAM = 'http://127.0.0.1:8811/v1/docs';
    expect(resolveJurisDocTarget('x/inteiro-teor')).toBeUndefined();
    process.env.JURIS_DOCS_PROXY_UPSTREAM = 'http://10.0.0.5/v1/docs';
    expect(resolveJurisDocTarget('x/inteiro-teor')).toBeUndefined();
    process.env.NODE_ENV = 'production';
    process.env.JURIS_DOCS_PROXY_UPSTREAM = 'http://vendor.example.com/v1/docs';
    try {
      expect(resolveJurisDocTarget('x/inteiro-teor')).toBeUndefined();
    } finally {
      delete process.env.NODE_ENV;
    }
  });
});

/** Pins the shape an HTTP route test relies on: a local upstream is reachable and answers once. */
describe('local upstream reachability (sanity for route tests)', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`path:${req.url}`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('answers', async () => {
    const response = await fetch(`${baseUrl}/v1/docs/x/inteiro-teor`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('path:/v1/docs/x/inteiro-teor');
  });
});
