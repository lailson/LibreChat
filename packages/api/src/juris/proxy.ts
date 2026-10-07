import { isIP } from 'node:net';
import { Agent, fetch } from 'undici';
import { pipeline } from 'node:stream/promises';
import { logger } from '@librechat/data-schemas';
import { Readable, Transform } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { Response as UpstreamResponse } from 'undici';
import type { Request, Response } from 'express';
import { decodePathSegments, parsePlainHttpUrl } from '~/utils/url';
import { createSSRFSafeUndiciConnect, isPrivateIP } from '~/auth';
import { registerUrlRewriteSource } from '~/mcp/outputFilter';
import { removePorts } from '~/utils/ports';

/**
 * Serves jurisprudence document pages under this deployment's own host so the MCP output filter
 * can rewrite vendor URLs instead of blanking them (see `MCP_OUTPUT_URL_REWRITES`): a link the
 * model hands to the user must open, but must not carry the vendor's domain.
 *
 * Opt-in per deployment via `JURIS_DOCS_PROXY_UPSTREAM` (base URL whose document pages are
 * public — no credentials are attached). Document pages are self-contained HTML, so the proxy is
 * a bounded pass-through. The upstream's HTML is third-party content served on this origin, so
 * the response carries a sandboxing CSP (no scripts, no same-origin access) and a content-type
 * allowlist, and the route is bounded in time, size and concurrency (the per-IP rate limit is
 * the route's, `jurisDocsLimiter`). The upstream connection goes through the
 * SSRF-safe dispatcher, which checks every resolved address at connect time.
 */

const UPSTREAM_ENV = 'JURIS_DOCS_PROXY_UPSTREAM';
/** Where `api/server/index.js` mounts the route (`/api/juris`) plus the router's `/docs`. */
export const JURIS_DOCS_ROUTE = '/api/juris/docs';
/** Until the upstream answers with headers, then between two chunks, waiting on either side. */
const IDLE_TIMEOUT_MS = 10_000;
/** Whole transfer: a 5 MB document at ~400 kbit/s, so a slot is never held indefinitely. */
const TRANSFER_TIMEOUT_MS = 120_000;
const MAX_UPSTREAM_BYTES = 5 * 1024 * 1024;
const MAX_CONCURRENCY = 30;
/**
 * One client must not hold every slot by reading slowly — but one key is a whole office behind a
 * NAT opening several decisions in tabs, so the bound is loose.
 */
const MAX_CONCURRENCY_PER_IP = 10;
/** Only types this proxy is willing to serve on the operator's origin. */
const ALLOWED_CONTENT_TYPE = /^(?:text\/html|application\/pdf)\s*(?:;|$)/i;

let inFlight = 0;
const inFlightByIp = new Map<string, number>();
let dispatcher: Agent | undefined;
let configuredKey: string | undefined;
let configuredUpstream: URL | undefined;
let configuredPairKey: string | undefined;
let configuredPair: string | undefined;

function getDispatcher(): Agent {
  dispatcher ??= new Agent({ connect: createSSRFSafeUndiciConnect() });
  return dispatcher;
}

function parseUpstream(value: string | undefined): URL | undefined {
  if (!value) {
    return undefined;
  }
  const url = parsePlainHttpUrl(value);
  if (!url) {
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
  /** The dispatcher's lookup never runs for an IP literal, so a literal is fenced here. */
  if (isIP(url.hostname.replace(/^\[|\]$/g, '')) > 0 && isPrivateIP(url.hostname)) {
    logger.warn(
      `[${UPSTREAM_ENV}] must not point at a private, loopback or link-local address; jurisprudence document proxy disabled`,
    );
    return undefined;
  }
  return url;
}

/** Parsed once per configuration: a bad value warns once, not on every public request. */
export function getJurisDocsUpstream(): URL | undefined {
  const value = process.env[UPSTREAM_ENV]?.trim();
  const key = `${process.env.NODE_ENV ?? ''}\0${value ?? ''}`;
  if (key !== configuredKey) {
    configuredKey = key;
    configuredUpstream = parseUpstream(value);
  }
  return configuredUpstream;
}

/**
 * The `MCP_OUTPUT_URL_REWRITES` pair that points the vendor's document URLs at this proxy, on
 * this deployment's own `DOMAIN_SERVER`. Derived here, so configuring the proxy is all it takes
 * for the links to follow, and the link and the route cannot drift apart.
 */
export function getJurisDocsRewritePair(): string | undefined {
  const upstream = getJurisDocsUpstream();
  const domain = process.env.DOMAIN_SERVER?.trim();
  const key = `${upstream?.href ?? ''}\0${domain ?? ''}`;
  if (key !== configuredPairKey) {
    configuredPairKey = key;
    configuredPair = deriveRewritePair(upstream, domain);
  }
  return configuredPair;
}

/**
 * `hostname`, not `host`: an origin with a port is not a hostname and the pair would be dropped.
 * Links the tool hands out with an explicit port are therefore not rewritten (erased, as before).
 */
function deriveRewritePair(
  upstream: URL | undefined,
  domain: string | undefined,
): string | undefined {
  if (!upstream) {
    return undefined;
  }
  const server = domain ? parsePlainHttpUrl(domain) : undefined;
  if (!server) {
    logger.warn(
      `[${UPSTREAM_ENV}] is set but DOMAIN_SERVER is not a plain http(s) URL: the proxy serves documents, but no link is rewritten to it`,
    );
    return undefined;
  }
  /** Keeps a sub-path deployment's prefix (`https://host/sub`), like every `${DOMAIN_SERVER}/api/…`. */
  const base = `${server.origin}${server.pathname}`.replace(/\/+$/, '');
  const prefix = `${upstream.hostname}${upstream.pathname}`.replace(/\/+$/, '');
  return `${prefix}=${base}${JURIS_DOCS_ROUTE}`;
}

registerUrlRewriteSource(getJurisDocsRewritePair);

/** The document sub-path under the route, validated by the rule the link rewrite also applies. */
export function decodeJurisSubPath(rawPath: string): string | undefined {
  return decodePathSegments(rawPath)?.join('/');
}

/**
 * Joins a sub-path already validated by `decodeJurisSubPath` to the upstream base — from origin and
 * path, not `href`, which keeps an empty `?` or `#` — keeping a trailing `/` the link carried.
 */
export function joinJurisDocTarget(base: URL, subPath: string, trailingSlash = false): string {
  const root = `${base.origin}${base.pathname}`.replace(/\/+$/, '');
  return `${root}/${subPath}${trailingSlash ? '/' : ''}`;
}

/** The body grew past `MAX_UPSTREAM_BYTES` while streaming: `content-length` is advisory. */
class DocumentTooLargeError extends Error {}

/**
 * Why a document could not be served. The route is opened by a person clicking a link in the
 * chat, so a browser gets a short page in Portuguese; any other client gets the JSON message.
 */
export type JurisDocsError =
  | 'invalid'
  | 'not_found'
  | 'unavailable'
  | 'timeout'
  | 'too_large'
  | 'busy'
  | 'rate'
  | 'off'
  | 'method';

const UNAVAILABLE = {
  message: 'Document is temporarily unavailable',
  title: 'Documento temporariamente indisponível',
  detail: 'Não foi possível carregar o documento agora. Tente novamente em alguns minutos.',
};

const ERRORS: Record<
  JurisDocsError,
  { status: number; message: string; title: string; detail: string }
> = {
  invalid: {
    status: 400,
    message: 'Invalid document link',
    title: 'Link de documento inválido',
    detail:
      'O endereço deste documento está incompleto ou foi alterado. Volte à conversa e peça o link novamente.',
  },
  not_found: {
    status: 404,
    message: 'Document not found',
    title: 'Documento não encontrado',
    detail: 'Este documento não está mais disponível. Volte à conversa e peça uma nova pesquisa.',
  },
  unavailable: { status: 502, ...UNAVAILABLE },
  timeout: { status: 504, ...UNAVAILABLE },
  too_large: {
    status: 502,
    message: 'Document is too large',
    title: 'Documento grande demais',
    detail: 'Este documento excede o tamanho que podemos exibir.',
  },
  busy: {
    status: 503,
    message: 'Document proxy is busy',
    title: 'Muitos documentos abertos ao mesmo tempo',
    detail: 'Aguarde alguns segundos e tente novamente.',
  },
  rate: {
    status: 429,
    message: 'Too many document requests',
    title: 'Muitos documentos em pouco tempo',
    detail: 'Aguarde um minuto e tente novamente.',
  },
  off: {
    status: 404,
    message: 'Document proxy is not configured',
    title: 'Documento não encontrado',
    detail: 'Os documentos não estão disponíveis neste ambiente.',
  },
  method: {
    status: 405,
    message: 'Method not allowed',
    title: 'Método não permitido',
    detail: 'Abra o link do documento no navegador.',
  },
};

/** Static text only (no request data is ever interpolated), under a CSP that loads nothing. */
const PAGES = Object.fromEntries(
  Object.entries(ERRORS).map(([kind, { title, detail }]) => [
    kind,
    `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem;color:#222}h1{font-size:1.4rem}p{color:#555;line-height:1.5}</style></head><body><h1>${title}</h1><p>${detail}</p></body></html>`,
  ]),
) as Record<JurisDocsError, string>;

/**
 * Headers a relayed document may have set before the relay failed: an error must not keep them.
 * `nosniff` and `referrer-policy` stay — helmet sets them on every response.
 */
const DOCUMENT_HEADERS = ['content-type', 'cache-control', 'content-security-policy'] as const;

/** Public pages for a person's browser, not an API: no other site may read them through here. */
function stripJurisCors(res: Response): void {
  res.removeHeader('access-control-allow-origin');
}

export function sendJurisError(req: Request, res: Response, kind: JurisDocsError): void {
  const error = ERRORS[kind];
  DOCUMENT_HEADERS.forEach((header) => res.removeHeader(header));
  stripJurisCors(res);
  res.status(error.status);
  res.vary('Accept');
  res.setHeader('cache-control', 'no-store');
  /** HTML unless JSON is asked for: an in-app browser sending `*\/*` is still a person. */
  if (req.accepts(['html', 'json']) === 'json') {
    res.json({ message: error.message });
    return;
  }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader(
    'content-security-policy',
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  );
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.end(req.method === 'HEAD' ? undefined : PAGES[kind]);
}

/**
 * A decision id that lost its trailing `-AAAAMMDD` date (`<court>-acordao-<20-digit CNJ>` with
 * nothing after it): the form the model was measured shortening links into.
 */
const DATELESS_DECISION_ID = /^[a-z0-9-]+-acordao-\d{20}(?:\/|$)/;

/**
 * One event per document link a person opened (GET): relayed, or refused and why. The share of
 * `datelessId` among them is how the copy-the-link-verbatim instruction is measured. At `warn`
 * on purpose: production logs nothing below it and the Prometheus metrics are off on the fleet.
 */
function recordLinkOutcome(req: Request, subPath: string, outcome: string): void {
  if (req.method !== 'GET') {
    return;
  }
  logger.warn('[jurisDocs] Document link outcome', {
    outcome,
    subPath,
    datelessId: DATELESS_DECISION_ID.test(subPath),
  });
}

type UpstreamVerdict = { body: UpstreamResponse['body'] } | { error: JurisDocsError };

/**
 * Either the body that may be streamed, or why the response is refused before any byte is
 * relayed. A HEAD is relayed as HEAD, so its answer carries no body.
 */
function checkUpstreamResponse(
  response: UpstreamResponse,
  subPath: string,
  isHead: boolean,
): UpstreamVerdict {
  /** The vendor's own split: 400 is a malformed id, 404/410 a well-formed one that is not there. */
  if (response.status === 400) {
    return { error: 'invalid' };
  }
  if (response.status === 404 || response.status === 410) {
    return { error: 'not_found' };
  }
  if (!response.ok || (!isHead && !response.body)) {
    logger.warn('[jurisDocs] Upstream rejected a document request', {
      status: response.status,
      subPath,
    });
    return { error: 'unavailable' };
  }
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > MAX_UPSTREAM_BYTES) {
    logger.warn('[jurisDocs] Upstream document exceeds the size limit', { subPath, contentLength });
    return { error: 'too_large' };
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!ALLOWED_CONTENT_TYPE.test(contentType)) {
    logger.warn('[jurisDocs] Upstream document has an unsupported content type', {
      subPath,
      contentType,
    });
    return { error: 'unavailable' };
  }
  return { body: response.body };
}

export async function proxyJurisDocument(req: Request, res: Response): Promise<void> {
  stripJurisCors(res);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.set('allow', 'GET, HEAD');
    sendJurisError(req, res, 'method');
    return;
  }
  /** The rate limiter's key: no port, IPv6 grouped by prefix, so one client is one key. */
  const ip = removePorts(req);
  const ipInFlight = inFlightByIp.get(ip) ?? 0;
  if (inFlight >= MAX_CONCURRENCY || ipInFlight >= MAX_CONCURRENCY_PER_IP) {
    res.set('retry-after', '5');
    sendJurisError(req, res, 'busy');
    return;
  }
  const upstream = getJurisDocsUpstream();
  if (!upstream) {
    sendJurisError(req, res, 'off');
    return;
  }
  const subPath = decodeJurisSubPath(req.path);
  if (!subPath) {
    sendJurisError(req, res, 'invalid');
    return;
  }
  /** A decision id without its date is refused by the vendor: answer it here, without the trip. */
  if (DATELESS_DECISION_ID.test(subPath)) {
    recordLinkOutcome(req, subPath, 'invalid');
    sendJurisError(req, res, 'invalid');
    return;
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  const idle = setTimeout(abort, IDLE_TIMEOUT_MS);
  const transfer = setTimeout(abort, TRANSFER_TIMEOUT_MS);
  const rearmIdle = () => idle.refresh();
  /** A client that walks away must not keep the upstream request alive. */
  const onClose = () => {
    if (!res.writableEnded) {
      abort();
    }
  };
  /** `res`, not `req`: a request's `close` fires once its body is consumed, not when the client leaves. */
  res.on('close', onClose);
  inFlight += 1;
  inFlightByIp.set(ip, ipInFlight + 1);
  try {
    const response = await fetch(joinJurisDocTarget(upstream, subPath, req.path.endsWith('/')), {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: { accept: 'text/html,application/pdf;q=0.9,*/*;q=0.8' },
      redirect: 'manual',
      signal: controller.signal,
      dispatcher: getDispatcher(),
    });
    const isHead = req.method === 'HEAD';
    const verdict = checkUpstreamResponse(response, subPath, isHead);
    if ('error' in verdict) {
      void response.body?.cancel().catch(() => undefined);
      if (verdict.error === 'invalid' || verdict.error === 'not_found') {
        recordLinkOutcome(req, subPath, verdict.error);
      }
      sendJurisError(req, res, verdict.error);
      return;
    }
    recordLinkOutcome(req, subPath, 'relayed');
    const { body } = verdict;

    /**
     * `setHeader`, not `res.set`: Express would append a charset the upstream never declared. No
     * `content-length`: undici decodes a compressed body but keeps the compressed length.
     */
    res.setHeader('content-type', response.headers.get('content-type') ?? '');
    /** Private and short: a body cut mid-stream still went out as a 200 and must not be shared. */
    res.setHeader('cache-control', 'private, max-age=3600');
    /** Third-party HTML on this origin: sandboxed (no scripts, no same-origin access), not sniffable. */
    res.setHeader('content-security-policy', 'sandbox');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.status(response.status);
    if (isHead || !body) {
      void body?.cancel().catch(() => undefined);
      res.end();
      return;
    }

    let sent = 0;
    const capped = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        rearmIdle();
        sent += chunk.byteLength;
        if (sent > MAX_UPSTREAM_BYTES) {
          callback(new DocumentTooLargeError());
          return;
        }
        callback(null, chunk);
      },
    });
    rearmIdle();
    await pipeline(Readable.fromWeb(body as WebReadableStream<Uint8Array>), capped, res, {
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof DocumentTooLargeError) {
      logger.warn('[jurisDocs] Upstream document exceeded the size limit mid-stream', { subPath });
    }
    if (res.headersSent || res.destroyed) {
      res.destroy();
      return;
    }
    logger.warn('[jurisDocs] Failed to proxy a document', {
      error: error instanceof Error ? error.message : String(error),
      subPath,
    });
    sendJurisError(req, res, controller.signal.aborted ? 'timeout' : 'unavailable');
  } finally {
    inFlight -= 1;
    const remaining = (inFlightByIp.get(ip) ?? 1) - 1;
    if (remaining > 0) {
      inFlightByIp.set(ip, remaining);
    } else {
      inFlightByIp.delete(ip);
    }
    clearTimeout(idle);
    clearTimeout(transfer);
    res.off('close', onClose);
  }
}
