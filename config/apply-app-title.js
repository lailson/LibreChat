#!/usr/bin/env node

/**
 * Runtime app-title rewrite.
 *
 * Patches client/dist/manifest.webmanifest (name, short_name) so a single
 * image built with the placeholder "LabsChat" can be rebranded per deployment
 * via the APP_TITLE env var. Must run before pwa-bust-cache.js so the
 * service-worker precache revision reflects the patched manifest.
 *
 * Idempotent: re-running with the same APP_TITLE is a no-op.
 *
 * Runs at container entrypoint (plain node, prod deps only). Functions are
 * exported and take explicit args so they can be unit-tested against a tmp
 * manifest fixture; `run()` reads APP_TITLE and is the CLI entry.
 */

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_MANIFEST_PATH = path.resolve(
  __dirname,
  '..',
  'client',
  'dist',
  'manifest.webmanifest',
);
const PLACEHOLDER = 'LabsChat';

const PREFIX = '[apply-app-title]';
const logger = {
  info: (msg) => console.log(`${PREFIX} ${msg}`),
  warn: (msg) => console.warn(`${PREFIX} ${msg}`),
  error: (msg) => console.error(`${PREFIX} ${msg}`),
};

function patchManifest(manifestPath, target) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.name === target && manifest.short_name === target) {
    return false;
  }
  manifest.name = target;
  manifest.short_name = target;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  return true;
}

function run(manifestPath = DEFAULT_MANIFEST_PATH, rawTitle = process.env.APP_TITLE) {
  const target = (rawTitle || '').trim();
  if (!target || target === PLACEHOLDER) {
    logger.warn(`skipped: APP_TITLE ${target ? 'matches placeholder' : 'unset'}`);
    return;
  }
  if (!fs.existsSync(manifestPath)) {
    logger.warn(`skipped: missing ${manifestPath}`);
    return;
  }
  const changed = patchManifest(manifestPath, target);
  logger.info(`target="${target}" manifest=${changed ? 'patched' : 'noop'}`);
}

module.exports = {
  DEFAULT_MANIFEST_PATH,
  PLACEHOLDER,
  patchManifest,
  run,
};

if (require.main === module) {
  try {
    run();
  } catch (err) {
    logger.error(`failed: ${err.message}`);
  }
}
