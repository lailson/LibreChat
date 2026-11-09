import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { logger } from '@librechat/data-schemas';
import { escapeHtmlAttribute } from '~/security/html';

const SOCIAL_IMAGE_PATH = 'assets/customization/platform-image.png';
const TITLE_PATTERN = /<title\b[^>]*>[\s\S]*?<\/title\s*>/i;
/** `[^>]` crosses newlines, so a description formatted over several lines still matches. */
const DESCRIPTION_PATTERN = /<meta\b[^>]*\bname\s*=\s*["']description["'][^>]*>/i;

/** What the deployment configured, as the server holds it at boot. */
export interface SocialMetaSource {
  appTitle?: string | null;
  domainClient?: string | null;
  /** Directory the shell is served from; the tenant's customization is mounted inside it. */
  distDir: string;
}

const siteRootOf = (domainClient?: string | null): string | null => {
  let url: URL;
  try {
    url = new URL((domainClient ?? '').trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }
  return `${url.origin}${url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`}`;
};

/** A tenant swaps the image under a stable name; the version makes previews refetch it. */
const socialImageVersion = (distDir: string): string | null => {
  try {
    const bytes = fs.readFileSync(path.join(distDir, SOCIAL_IMAGE_PATH));
    return createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
    logger.warn(`[SocialMeta] Cannot read ${SOCIAL_IMAGE_PATH} (${code}); omitting og:image.`);
    return null;
  }
};

/**
 * Writes the deployment's brand into the shell's title, description and link
 * preview tags.
 *
 * Runs once at boot over the one shell every request shares, so nothing here
 * can depend on `Host`, `User-Agent` or the path: a `/share` or `/c` link
 * previews as the brand and never exposes a conversation's title.
 *
 * Without `APP_TITLE` the shell is returned untouched. The tags that need an
 * absolute URL are left out, with a warning, when `DOMAIN_CLIENT` cannot supply
 * one, since crawlers do not resolve them against `<base>`.
 */
export const injectSocialMeta = (html: string, source: SocialMetaSource): string => {
  const appTitle = source.appTitle?.trim();
  const headEnd = html.indexOf('</head>');
  if (!appTitle || headEnd === -1) {
    return html;
  }

  const title = escapeHtmlAttribute(appTitle);
  const description = `${title} — chat com os principais modelos de IA.`;
  const inserted: string[] = [];
  let head = html.slice(0, headEnd);

  /* Replacements are functions: a `$&` in a tenant's title is data. */
  const replaceOrInsert = (pattern: RegExp, tag: string): void => {
    if (pattern.test(head)) {
      head = head.replace(pattern, () => tag);
    } else {
      inserted.push(tag);
    }
  };
  replaceOrInsert(TITLE_PATTERN, `<title>${title}</title>`);
  replaceOrInsert(DESCRIPTION_PATTERN, `<meta name="description" content="${description}" />`);

  const property = (name: string, content: string): void => {
    inserted.push(`<meta property="${name}" content="${content}" />`);
  };
  property('og:title', title);
  property('og:description', description);
  property('og:type', 'website');

  const siteRoot = siteRootOf(source.domainClient);
  if (siteRoot == null) {
    logger.warn('[SocialMeta] DOMAIN_CLIENT is not an http(s) URL; omitting og:url and og:image.');
  } else {
    property('og:url', escapeHtmlAttribute(siteRoot));
    const version = socialImageVersion(source.distDir);
    if (version != null) {
      property('og:image', escapeHtmlAttribute(`${siteRoot}${SOCIAL_IMAGE_PATH}?v=${version}`));
    }
  }
  inserted.push('<meta name="twitter:card" content="summary" />');

  return `${head}${inserted.join('')}${html.slice(headEnd)}`;
};
