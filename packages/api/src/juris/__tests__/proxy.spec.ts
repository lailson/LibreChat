import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { decodeJurisSubPath, isNonPublicAddress, resolveJurisDocTarget } from '../proxy';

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

describe('isNonPublicAddress', () => {
  it.each([
    ['public IPv4', '8.8.8.8', false],
    ['public IPv6', '2001:4860:4860::8888', false],
    ['private', '10.0.0.1', true],
    ['loopback', '127.0.0.1', true],
    ['CGNAT', '100.64.0.1', true],
    ['link-local', '169.254.1.1', true],
    ['range 172.16/12 head', '172.16.0.1', true],
    ['range 172.16/12 tail', '172.31.255.255', true],
    ['benchmarking /15', '198.19.5.5', true],
    ['TEST-NET-1', '192.0.2.1', true],
    ['multicast', '239.1.1.1', true],
    ['reserved', '240.0.0.1', true],
    ['v6 unspecified', '::', true],
    ['v6 loopback', '::1', true],
    ['v6 loopback bracketed', '[::1]', true],
    ['v6 link-local', 'fe80::1', true],
    ['v6 unique-local', 'fd12::1', true],
    ['v6 multicast', 'ff02::1', true],
    ['v6 documentation', '2001:db8::1', true],
    ['v6 6to4', '2002:0a00:0001::1', true],
    ['v4-mapped dotted', '::ffff:127.0.0.1', true],
    ['v4-mapped public', '::ffff:8.8.8.8', false],
    ['v4-mapped hex', '::ffff:7f00:1', true],
    ['v4-mapped dotted private', '::ffff:10.0.0.1', true],
    ['v4-mapped dotted overflow', '::ffff:999.1.1.1', true],
    ['NAT64 with dotted TEST-NET', '64:ff9b::192.0.2.1', true],
    ['v6-compatible dotted private', '::10.0.0.1', true],
    ['NAT64', '64:ff9b::1', true],
    ['discard', '100::1', true],
    ['not an address', 'example.host', true],
  ])('fences %s', (_case, address, expected) => {
    expect(isNonPublicAddress(address)).toBe(expected);
  });
});
