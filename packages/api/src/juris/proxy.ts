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
/** Only types this proxy is willing to serve on the operator's origin. */
const ALLOWED_CONTENT_TYPE = /^(?:text\/html|application\/pdf)\b/i;
/** Loopback, link-local, private and other non-public ranges, for IP-literal upstream hosts. */
const NON_PUBLIC_IP =
  /^(?:127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|22[4-9]\.|23[0-9]\.|::1|f[cd][0-9a-f]{2}:|fe80:)/i;
/** Document ids and slugs: one path label per segment — no `.`/`..`, no empty, no separators. */
const SUB_PATH_SEGMENT = /^[A-Za-z0-9._~-]{1,63}$/;

let inFlight = 0;
const rateBuckets = new Map<string, { count: number; windowStart: number }>();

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
  const host = url.hostname.toLowerCase();
  if (NON_PUBLIC_IP.test(host)) {
    logger.warn(
      `[${UPSTREAM_ENV}] must not point at a private, loopback or link-local address; jurisprudence document proxy disabled`,
    );
    return undefined;
  }
  return url;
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

/** Awaits the socket's drain event after a `write` returned `false` (backpressure). */
function drain(res: Response): Promise<void> {
  return new Promise((resolve) => {
    res.once('drain', resolve);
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
  const target = subPath ? resolveJurisDocTarget(subPath) : undefined;
  if (!subPath || !target) {
    const configured = getJurisDocsUpstream() != null;
    res.status(configured ? 400 : 404).json({
      message: configured ? 'Invalid document path' : 'Document proxy is not configured',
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
    /** Third-party HTML on this origin: sandboxed (no scripts, no same-origin), not sniffable. */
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
        await drain(res);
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
