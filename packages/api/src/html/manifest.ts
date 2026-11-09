import fs from 'fs';
import path from 'path';
import { logger } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';

const MANIFEST_FILE = 'manifest.webmanifest';

export interface TenantManifestSource {
  appTitle?: string | null;
  distDir: string;
}

const readManifest = (distDir: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(fs.readFileSync(path.join(distDir, MANIFEST_FILE), 'utf8'));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'invalid JSON';
    logger.warn(`[Manifest] Cannot load ${MANIFEST_FILE} (${code}); serving the build's file.`);
    return null;
  }
};

/**
 * Serves the build's web app manifest under the deployment's name; the image
 * ships one manifest for the whole fleet, named at build time.
 *
 * Passes through to the static file when there is no `APP_TITLE` to apply.
 * The manifest is resolved once, at boot, and `no-store` keeps a rebrand from
 * being pinned by an HTTP cache. It does not reach a page the service worker
 * controls: the precache answers that request with the build's copy.
 */
export const createTenantManifestHandler = (source: TenantManifestSource): RequestHandler => {
  const appTitle = source.appTitle?.trim();
  const manifest = appTitle ? readManifest(source.distDir) : null;
  if (manifest == null) {
    return (_req, _res, next) => next();
  }

  const body = JSON.stringify({ ...manifest, name: appTitle, short_name: appTitle });
  return (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.type('application/manifest+json');
    res.send(body);
  };
};
