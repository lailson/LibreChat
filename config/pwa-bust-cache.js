#!/usr/bin/env node

/**
 * PWA cache-bust helper.
 *
 * Patches client/dist/manifest.webmanifest icon URLs with a content-hash
 * version query and bumps the matching precache revision in client/dist/sw.js.
 * Also versions the customization links in client/dist/index.html — the
 * favicon / apple-touch-icon <link>s (global icon hash) and the theme.css
 * <link> (its own hash).
 *
 * Needed because VitePWA's glob runs before post-build.cjs copies
 * customization assets into dist, so sw.js has no revision entries for them,
 * and these stable-named files are served with a 2-day HTTP cache — defeating
 * cache invalidation across rebrands and per-tenant volume mounts. index.html
 * itself is served no-cache, so the rewritten ?v= URLs take effect at once.
 *
 * NOT covered: customization images referenced as string literals inside the
 * content-hashed JS bundle (platform-image / favicon-96 / tenant-banner /
 * developers-logo via utils/logoPath). In-place byte-patching is unreliable —
 * workbox precaches the bundle by filename with revision:null, so installed
 * clients won't re-fetch it on an unchanged build. Those need a runtime-global
 * version read from the (no-cache) index.html instead.
 *
 * Idempotent: every version is derived from the asset bytes, so re-running on
 * the same inputs produces identical output.
 *
 * Runs at container entrypoint (plain node, prod deps only). Functions are
 * exported and take explicit paths so they can be unit-tested against a tmp
 * dist fixture; `run(distDir)` orchestrates and is the CLI entry.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_DIST_DIR = path.resolve(__dirname, '..', 'client', 'dist');

const ICON_EXT = /\.(png|ico|svg|jpg|jpeg|webp)$/i;
const SW_REVISION_PATTERN = /\{url:"manifest\.webmanifest",revision:"[a-f0-9]+"\}/g;
const THEME_LINK_PATTERN = /(href=")(\/assets\/customization\/theme\.css)(?:\?v=[a-f0-9]+)?(")/;
const CUSTOMIZATION_ICON_LINK_PATTERN =
  /((?:href|src)=")(\/assets\/customization\/[^"?]+\.(?:png|ico|svg|jpg|jpeg|webp))(?:\?v=[a-f0-9]+)?(")/g;

const log = (msg) => console.log(`[pwa-bust] ${msg}`);

/** Resolve the dist-relative paths the patchers operate on. */
function paths(distDir) {
  const iconDir = path.join(distDir, 'assets', 'customization');
  return {
    iconDir,
    manifest: path.join(distDir, 'manifest.webmanifest'),
    sw: path.join(distDir, 'sw.js'),
    indexHtml: path.join(distDir, 'index.html'),
    themeCss: path.join(iconDir, 'theme.css'),
  };
}

function hashIconBytes(iconDir) {
  const hash = crypto.createHash('sha256');
  const files = fs
    .readdirSync(iconDir)
    .filter((name) => ICON_EXT.test(name))
    .sort();
  for (const name of files) {
    hash.update(name);
    hash.update(fs.readFileSync(path.join(iconDir, name)));
  }
  return hash.digest('hex').slice(0, 12);
}

function hashFileBytes(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 12);
}

function withVersion(src, version) {
  return `${src.split('?')[0]}?v=${version}`;
}

function patchManifest(manifestPath, version) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
    return null;
  }
  manifest.icons = manifest.icons.map((icon) => ({
    ...icon,
    src: withVersion(icon.src, version),
  }));
  const serialized = JSON.stringify(manifest);
  fs.writeFileSync(manifestPath, serialized);
  return serialized;
}

/**
 * Versions the stable-named customization asset links in index.html so a
 * tenant asset swap (which keeps filenames) defeats the 2-day HTTP cache.
 * index.html is served no-cache, so the new ?v= URLs land on the next load.
 * Favicon/touch-icon links reuse the global icon hash (so a file shared with
 * manifest.webmanifest resolves to the same ?v= URL → one cache entry); the
 * theme.css link gets its own content hash.
 */
function patchIndexHtml(indexHtmlPath, iconVersion, themeVersion) {
  if (!fs.existsSync(indexHtmlPath)) {
    return null;
  }
  const before = fs.readFileSync(indexHtmlPath, 'utf8');
  let html = before;
  let icons = 0;
  if (iconVersion) {
    html = html.replace(CUSTOMIZATION_ICON_LINK_PATTERN, (_match, pre, url, post) => {
      icons += 1;
      return `${pre}${url}?v=${iconVersion}${post}`;
    });
  }
  let theme = false;
  if (themeVersion && THEME_LINK_PATTERN.test(html)) {
    html = html.replace(THEME_LINK_PATTERN, `$1$2?v=${themeVersion}$3`);
    theme = true;
  }
  if (html !== before) {
    fs.writeFileSync(indexHtmlPath, html);
  }
  return { icons, theme };
}

function patchServiceWorker(swPath, manifestBytes) {
  const src = fs.readFileSync(swPath, 'utf8');
  const hasRevision = SW_REVISION_PATTERN.test(src);
  SW_REVISION_PATTERN.lastIndex = 0; // reset: regex is global, .test() advances lastIndex
  if (!hasRevision) {
    return null;
  }
  const revision = crypto.createHash('md5').update(manifestBytes).digest('hex');
  const patched = src.replace(
    SW_REVISION_PATTERN,
    `{url:"manifest.webmanifest",revision:"${revision}"}`,
  );
  fs.writeFileSync(swPath, patched);
  return revision;
}

function run(distDir = DEFAULT_DIST_DIR) {
  const p = paths(distDir);
  const iconVersion = fs.existsSync(p.iconDir) ? hashIconBytes(p.iconDir) : null;
  const themeVersion = fs.existsSync(p.themeCss) ? hashFileBytes(p.themeCss) : null;

  const patched = patchIndexHtml(p.indexHtml, iconVersion, themeVersion);
  if (patched) {
    const themeNote = patched.theme ? `theme.css v=${themeVersion}` : 'theme.css unchanged';
    log(`index.html: ${patched.icons} icon link(s) v=${iconVersion ?? 'n/a'}, ${themeNote}`);
  } else {
    log('index.html: skipped (not found)');
  }

  const missing = [p.manifest, p.sw].filter((file) => !fs.existsSync(file));
  if (!iconVersion || missing.length > 0) {
    const gaps = [iconVersion ? null : p.iconDir, ...missing].filter(Boolean);
    log(`manifest/sw: skipped — missing ${gaps.join(', ')}`);
    return;
  }
  const manifestBytes = patchManifest(p.manifest, iconVersion);
  if (!manifestBytes) {
    log('manifest/sw: skipped (manifest has no icons)');
    return;
  }
  const revision = patchServiceWorker(p.sw, manifestBytes);
  if (!revision) {
    log(`manifest/sw: version=${iconVersion} (sw.js had no manifest revision entry to patch)`);
    return;
  }
  log(`manifest/sw: version=${iconVersion} revision=${revision}`);
}

module.exports = {
  DEFAULT_DIST_DIR,
  paths,
  hashIconBytes,
  hashFileBytes,
  withVersion,
  patchManifest,
  patchIndexHtml,
  patchServiceWorker,
  run,
};

if (require.main === module) {
  try {
    run();
  } catch (err) {
    console.error(`[pwa-bust] failed: ${err.message}`);
  }
}
