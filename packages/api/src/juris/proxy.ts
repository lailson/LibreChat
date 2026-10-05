import { logger } from '@librechat/data-schemas';
import type { Request, Response } from 'express';

/**
 * Serves jurisprudence document pages under this deployment's own host so the MCP output filter
 * can rewrite vendor URLs instead of blanking them (see `MCP_OUTPUT_URL_REWRITES`): a link the
 * model hands to the user must open, but must not carry the vendor's domain.
 *
 * Opt-in per deployment via `JURIS_DOCS_PROXY_UPSTREAM` (base URL whose document pages are
 * public — no credentials are attached). Document pages are self-contained HTML, so the proxy is
 * a byte-for-byte pass-through with a bounded body.
 */

const UPSTREAM_ENV = 'JURIS_DOCS_PROXY_UPSTREAM';
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_UPSTREAM_BYTES = 5 * 1024 * 1024;
/** Sub-path after the base: document ids and slugs only — no `..`, no query, no control chars. */
const SUB_PATH_PATTERN = /^(?!.*\/\.{1,2}(?:\/|$))[A-Za-z0-9._~/-]{1,300}$/;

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
  url.pathname = url.pathname.replace(/\/+$/, '');
  return url;
}

export function resolveJurisDocTarget(subPath: string): string | undefined {
  if (!SUB_PATH_PATTERN.test(subPath)) {
    return undefined;
  }
  const base = getJurisDocsUpstream();
  if (!base) {
    return undefined;
  }
  return `${base.href}/${subPath}`;
}

export async function proxyJurisDocument(req: Request, res: Response): Promise<void> {
  // Express 5 named wildcard (`/docs/*splat`); arrives as an array of path segments.
  const raw = req.params.splat ?? req.params[0] ?? '';
  const subPath = Array.isArray(raw) ? raw.filter(Boolean).join('/') : String(raw);
  const target = resolveJurisDocTarget(subPath);
  if (!target) {
    res.status(getJurisDocsUpstream() ? 400 : 404).json({
      message: getJurisDocsUpstream()
        ? 'Invalid document path'
        : 'Document proxy is not configured',
    });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(target, {
      method: 'GET',
      headers: { accept: 'text/html,application/pdf;q=0.9,*/*;q=0.8' },
      redirect: 'manual',
      signal: controller.signal,
    });
    if (!response.ok || !response.body) {
      logger.warn('[jurisDocs] Upstream rejected a document request', {
        status: response.status,
        target,
      });
      res.status(502).json({ message: 'Document is temporarily unavailable' });
      return;
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > MAX_UPSTREAM_BYTES) {
      logger.warn('[jurisDocs] Upstream document exceeds the size limit', {
        target,
        contentLength,
      });
      res.status(502).json({ message: 'Document is too large' });
      return;
    }

    const contentType = response.headers.get('content-type');
    if (contentType) {
      res.set('content-type', contentType);
    }
    res.set('cache-control', 'public, max-age=86400');
    res.status(response.status);

    /** Streams with a hard cap: `content-length` is advisory on a hostile upstream. */
    const reader = response.body.getReader();
    let sent = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      sent += value.byteLength;
      if (sent > MAX_UPSTREAM_BYTES) {
        controller.abort();
        res.destroy();
        logger.warn('[jurisDocs] Upstream document exceeded the size limit mid-stream', { target });
        return;
      }
      res.write(Buffer.from(value));
    }
    res.end();
  } catch (error) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    logger.warn('[jurisDocs] Failed to proxy a document', {
      error: error instanceof Error ? error.message : String(error),
      target,
    });
    res
      .status(controller.signal.aborted ? 504 : 502)
      .json({ message: 'Document is temporarily unavailable' });
  } finally {
    clearTimeout(timeout);
  }
}
