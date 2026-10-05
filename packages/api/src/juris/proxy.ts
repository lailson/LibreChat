import * as dns from 'node:dns/promises';
import net from 'node:net';
import { logger } from '@librechat/data-schemas';
import type { Request, Response } from 'express';

/**
 * Serves jurisprudence document pages under this deployment's own host so the MCP output filter
 * can rewrite vendor URLs instead of blanking them (see `MCP_OUTPUT_URL_REWRITES`): a link the
 * model hands to the user must open, but must not carry the vendor's domain.
 *
 * Opt-in per deployment via `JURIS_DOCS_PROXY_UPSTREAM` (base URL whose document pages are
 * public — no credentials are attached). Document pages are self-contained HTML, so the proxy is
 * a bounded pass-through. The upstream's HTML is third-party content served on this origin, so
 * the response carries a sandboxing CSP (no scripts, no same-origin access) and a content-type
 * allowlist, and the route is bounded in time, size, per-IP rate and concurrency.
 */

const UPSTREAM_ENV = 'JURIS_DOCS_PROXY_UPSTREAM';
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_UPSTREAM_BYTES = 5 * 1024 * 1024;
const MAX_CONCURRENCY = 30;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 60;
const RATE_MAX_TRACKED_IPS = 10_000;
const DNS_CACHE_MS = 5 * 60_000;
/** Only types this proxy is willing to serve on the operator's origin. */
const ALLOWED_CONTENT_TYPE = /^(?:text\/html|application\/pdf)\b/i;
/** Document ids and slugs: one path label per segment — no `.`/`..`, no empty, no separators. */
const SUB_PATH_SEGMENT = /^[A-Za-z0-9._~-]{1,63}$/;

let inFlight = 0;
const rateBuckets = new Map<string, { count: number; windowStart: number }>();
const upstreamAddressChecks = new Map<string, { at: number; ok: boolean }>();

function takeRateSlot(ip: string): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.windowStart >= RATE_WINDOW_MS) {
    if (rateBuckets.size >= RATE_MAX_TRACKED_IPS) {
      rateBuckets.clear();
    }
    rateBuckets.set(ip, { count: 1, windowStart: now });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= RATE_MAX_REQUESTS;
}

/** IPv4 second-octet prefixes an upstream must never sit in, keyed by first octet. */
const NON_PUBLIC_V4_PREFIXES = new Set([
  '0.0', // "this network" (whole /8, kept simple)
  '100.64', // CGNAT shared
  '169.254', // link-local
  '192.0', // IETF assignments + TEST-NET-1
  '192.168', // private
  '198.18', // benchmarking /15 (198.19 via range below)
  '198.51', // TEST-NET-2
  '203.0', // TEST-NET-3
]);

/**
 * An IPv6 address as two 64-bit halves, so range checks are plain BigInt comparisons. A trailing
 * IPv4 dotted quad (`::ffff:8.8.8.8`) folds into its two hex groups before parsing, so a public
 * mapped address is not failed closed.
 */
function parseIPv6(address: string): [bigint, bigint] | undefined {
  const normalized = address.replace(
    /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/,
    (_match, head: string, v4: string) => {
      const octets = v4.split('.').map(Number);
      if (!octets.every((octet) => octet <= 255)) {
        return address;
      }
      const hex = octets.map((octet) => octet.toString(16).padStart(2, '0'));
      return `${head}${hex[0]}${hex[1]}:${hex[2]}${hex[3]}`;
    },
  );
  const [head, tail = ''] = normalized.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  if (headGroups.length + tailGroups.length > 8) {
    return undefined;
  }
  const missing = 8 - headGroups.length - tailGroups.length;
  if (missing < 0 || (missing > 0 && !normalized.includes('::'))) {
    return undefined;
  }
  const groups = [...headGroups, ...Array.from({ length: missing }, () => '0'), ...tailGroups];
  if (groups.length !== 8) {
    return undefined;
  }
  let value = BigInt(0);
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) {
      return undefined;
    }
    value = (value << BigInt(16)) | BigInt(parseInt(group, 16));
  }
  return [value >> BigInt(64), value & BigInt('0xffffffffffffffff')];
}

/** Fails closed on anything not clearly a public unicast address. */
export function isNonPublicAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '');
  if (net.isIPv4(bare)) {
    const [a, b] = bare.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 || // multicast, reserved, broadcast
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 198 && b >= 18 && b <= 19) ||
      NON_PUBLIC_V4_PREFIXES.has(`${a}.${b}`)
    );
  }
  if (net.isIPv6(bare)) {
    const halves = parseIPv6(bare.toLowerCase());
    if (!halves) {
      return true;
    }
    const [hi, lo] = halves;
    /** v4-mapped in hex form (`::ffff:7f00:1`): fence on the embedded address. */
    if (hi === BigInt(0) && lo >> BigInt(32) === BigInt('0xffff')) {
      const embedded = [BigInt(24), BigInt(16), BigInt(8), BigInt(0)]
        .map((shift) => Number((lo >> shift) & BigInt('0xff')))
        .join('.');
      return isNonPublicAddress(embedded);
    }
    return (
      (hi === BigInt(0) && lo < BigInt(1) << BigInt(32)) || // ::, ::1 and ::/96 legacy compat
      hi >> BigInt(48) === BigInt('0x2002') || // 2002::/16 6to4
      hi >> BigInt(32) === BigInt('0x20010db8') || // 2001:db8::/32 documentation
      hi === BigInt('0x0064ff9b00000000') || // 64:ff9b::/96 NAT64 (blocked to the /64)
      hi === BigInt('0x0100000000000000') || // 100::/64 discard
      (hi >= BigInt('0xfc00000000000000') && hi < BigInt('0xfe00000000000000')) || // fc00::/7 unique-local
      (hi >= BigInt('0xfe80000000000000') && hi < BigInt('0xfec0000000000000')) || // fe80::/10 link-local
      hi >= BigInt('0xff00000000000000') // ff00::/8 multicast
    );
  }
  return true;
}

/** IP-literal upstream hosts are checked by form; hostnames are checked after resolution. */
function isNonPublicLiteralHostname(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '');
  return net.isIP(bare) > 0 && isNonPublicAddress(bare);
}

export function getJurisDocsUpstream(): URL | undefined {
  const value = process.env[UPSTREAM_ENV]?.trim();
  if (!value) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    logger.warn(`[${UPSTREAM_ENV}] is not a valid URL; jurisprudence document proxy disabled`);
    return undefined;
  }
  const plainHttp =
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash;
  if (!plainHttp) {
    logger.warn(
      `[${UPSTREAM_ENV}] must be a plain http(s) URL without credentials, query or fragment; jurisprudence document proxy disabled`,
    );
    return undefined;
  }
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') {
    logger.warn(
      `[${UPSTREAM_ENV}] must use https in production; jurisprudence document proxy disabled`,
    );
    return undefined;
  }
  if (isNonPublicLiteralHostname(url.hostname)) {
    logger.warn(
      `[${UPSTREAM_ENV}] must not point at a private, loopback or link-local address; jurisprudence document proxy disabled`,
    );
    return undefined;
  }
  return url;
}

/**
 * An operator-controlled hostname can still resolve into the deployment's own network: resolve
 * it and refuse the request when ANY address it would answer on is not public. Fails closed on
 * a lookup that errors or stalls — except that a host that simply does not resolve is left for
 * the fetch to fail on its own, which it always would. Not pinned to the resolved address, so a
 * rebinding in the DNS TTL window remains possible; the threat being fenced here is a mistaken
 * or hostile ENV, not a runtime MITM.
 */
export async function upstreamResolvesToPublicAddresses(hostname: string): Promise<boolean> {
  const bare = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(bare) > 0) {
    return !isNonPublicAddress(bare);
  }
  const cached = upstreamAddressChecks.get(bare);
  if (cached && Date.now() - cached.at < DNS_CACHE_MS) {
    return cached.ok;
  }
  let ok = false;
  try {
    const addresses = await Promise.race([
      dns.lookup(bare, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('dns timeout')), 3_000)),
    ]);
    ok = addresses.length > 0 && addresses.every((entry) => !isNonPublicAddress(entry.address));
  } catch {
    ok = false;
  }
  upstreamAddressChecks.set(bare, { at: Date.now(), ok });
  return ok;
}

/**
 * Decodes each raw segment separately (an encoded `%2F` must not become a separator) and
 * validates it, so no `..` — leading or not, encoded or not — and no empty segment (`a//b`)
 * ever reaches the upstream join. Leading/trailing slashes are tolerated.
 */
export function decodeJurisSubPath(rawPath: string): string | undefined {
  const clean = rawPath
    .split('?')[0]
    .split('#')[0]
    .replace(/^\/+|\/+$/g, '');
  if (!clean) {
    return undefined;
  }
  const segments: string[] = [];
  for (const rawSegment of clean.split('/')) {
    let segment: string;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      return undefined;
    }
    if (segment === '.' || segment === '..' || !SUB_PATH_SEGMENT.test(segment)) {
      return undefined;
    }
    segments.push(segment);
  }
  return segments.join('/');
}

export function resolveJurisDocTarget(subPath: string): string | undefined {
  const base = getJurisDocsUpstream();
  if (!base) {
    return undefined;
  }
  const valid = subPath
    .split('/')
    .every((segment) => segment !== '.' && segment !== '..' && SUB_PATH_SEGMENT.test(segment));
  if (!valid) {
    return undefined;
  }
  return `${base.href.replace(/\/+$/, '')}/${subPath}`;
}

/**
 * Awaits the socket's drain after a `write` returned `false` — but never hangs: a response that
 * closed, errored or was aborted resolves instead, so the caller's `finally` always runs and the
 * concurrency slot is released.
 */
function drain(res: Response, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const settle = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      res.off('error', onError);
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const onDrain = settle;
    const onClose = settle;
    const onError = settle;
    const onAbort = settle;
    if (res.destroyed || res.writableEnded || signal.aborted) {
      settle();
      return;
    }
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function proxyJurisDocument(req: Request, res: Response): Promise<void> {
  if (!takeRateSlot(String(req.ip ?? ''))) {
    res.status(429).set('retry-after', '10').json({ message: 'Too many document requests' });
    return;
  }
  if (inFlight >= MAX_CONCURRENCY) {
    res.status(503).set('retry-after', '5').json({ message: 'Document proxy is busy' });
    return;
  }
  // Mounted with `use` under `/docs`: the raw (still encoded) path is decoded per segment here.
  const subPath = decodeJurisSubPath(req.path.replace(/^\/?docs\/?/, ''));
  const upstream = getJurisDocsUpstream();
  const target = subPath && upstream ? resolveJurisDocTarget(subPath) : undefined;
  if (!subPath || !upstream || !target) {
    res.status(upstream ? 400 : 404).json({
      message: upstream ? 'Invalid document path' : 'Document proxy is not configured',
    });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  /** A client that walks away must not keep the upstream request alive. */
  const onClose = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  req.on('close', onClose);
  inFlight += 1;
  try {
    if (!(await upstreamResolvesToPublicAddresses(upstream.hostname))) {
      logger.warn('[jurisDocs] Upstream does not resolve to public addresses', {
        subPath,
      });
      res.status(502).json({ message: 'Document is temporarily unavailable' });
      return;
    }
    const response = await fetch(target, {
      method: 'GET',
      headers: { accept: 'text/html,application/pdf;q=0.9,*/*;q=0.8' },
      redirect: 'manual',
      signal: controller.signal,
    });
    const discard = () => {
      void response.body?.cancel().catch(() => undefined);
    };
    if (!response.ok || !response.body) {
      discard();
      if (response.status === 404) {
        res.status(404).json({ message: 'Document not found' });
        return;
      }
      logger.warn('[jurisDocs] Upstream rejected a document request', {
        status: response.status,
        subPath,
      });
      res.status(502).json({ message: 'Document is temporarily unavailable' });
      return;
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > MAX_UPSTREAM_BYTES) {
      discard();
      logger.warn('[jurisDocs] Upstream document exceeds the size limit', {
        subPath,
        contentLength,
      });
      res.status(502).json({ message: 'Document is too large' });
      return;
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!ALLOWED_CONTENT_TYPE.test(contentType)) {
      discard();
      logger.warn('[jurisDocs] Upstream document has an unsupported content type', {
        subPath,
        contentType,
      });
      res.status(502).json({ message: 'Document is temporarily unavailable' });
      return;
    }

    res.set('content-type', contentType);
    res.set('cache-control', 'public, max-age=86400');
    /** Third-party HTML on this origin: sandboxed (no scripts, no same-origin access), not sniffable. */
    res.set('content-security-policy', 'sandbox');
    res.set('x-content-type-options', 'nosniff');
    res.set('referrer-policy', 'no-referrer');
    res.status(response.status);

    /** Streams with a hard cap: `content-length` is advisory on a hostile upstream. */
    const reader = response.body.getReader();
    let sent = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (res.destroyed || res.writableEnded) {
        return;
      }
      sent += value.byteLength;
      if (sent > MAX_UPSTREAM_BYTES) {
        controller.abort();
        res.destroy();
        logger.warn('[jurisDocs] Upstream document exceeded the size limit mid-stream', {
          subPath,
        });
        return;
      }
      if (!res.write(Buffer.from(value))) {
        await drain(res, controller.signal);
      }
    }
    res.end();
  } catch (error) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    logger.warn('[jurisDocs] Failed to proxy a document', {
      error: error instanceof Error ? error.message : String(error),
      subPath,
    });
    res
      .status(controller.signal.aborted ? 504 : 502)
      .json({ message: 'Document is temporarily unavailable' });
  } finally {
    inFlight -= 1;
    clearTimeout(timeout);
    req.off('close', onClose);
  }
}
