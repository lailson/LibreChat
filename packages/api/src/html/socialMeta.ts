import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { logger } from '@librechat/data-schemas';
import { escapeHtmlAttribute } from '~/security/html';

const SOCIAL_IMAGE_PATH = 'assets/customization/platform-image.png';
const TITLE_PATTERN = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i;
/** `[^>]` crosses newlines, so a description formatted over several lines still matches. */
const DESCRIPTION_PATTERN = /<meta\b[^>]*\bname\s*=\s*["']description["'][^>]*>/i;
const HEAD_END_PATTERN = /<\/head\s*>/i;

/** What the deployment configured, as the server holds it at boot. */
export interface SocialMetaSource {
  appTitle?: string | null;
  /** Replaces the description; without it the build's stands while the title is the build's. */
  appDescription?: string | null;
  /**
   * The app's absolute root, ending in `/`. `undefined` when `DOMAIN_CLIENT` is
   * unset and `null` when it is set but not http(s): only the second warns.
   */
  siteRoot?: string | null;
  /** Directory the shell is served from; the tenant's customization is mounted inside it. */
  distDir: string;
}

interface SocialImage {
  /** A tenant swaps the image under a stable name; the version makes previews refetch it. */
  version: string;
  size: { width: number; height: number } | null;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width and height from the IHDR chunk, which the PNG format requires first. */
const pngSizeOf = (bytes: Buffer): SocialImage['size'] => {
  if (
    bytes.length < 24 ||
    !bytes.subarray(0, 8).equals(PNG_SIGNATURE) ||
    bytes.toString('latin1', 12, 16) !== 'IHDR'
  ) {
    return null;
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
};

const readSocialImage = (distDir: string): SocialImage | null => {
  try {
    const bytes = fs.readFileSync(path.join(distDir, SOCIAL_IMAGE_PATH));
    const version = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
    return { version, size: pngSizeOf(bytes) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
    logger.warn(`[SocialMeta] Cannot read ${SOCIAL_IMAGE_PATH} (${code}); omitting og:image.`);
    return null;
  }
};

/** The build's description, kept as served when the deployment keeps the build's title. */
const buildDescriptionOf = (head: string, title: string): string | null => {
  const buildTitle = TITLE_PATTERN.exec(head)?.[1]?.trim();
  if (buildTitle !== title) {
    return null;
  }
  const tag = DESCRIPTION_PATTERN.exec(head)?.[0];
  return tag == null ? null : (/\bcontent\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? null);
};

/**
 * Writes the deployment's brand into the shell's title, description and link
 * preview tags.
 *
 * Runs once at boot over the one shell every request shares, so nothing here
 * can depend on `Host`, `User-Agent` or the path: a `/share` or `/c` link
 * previews as the brand and never exposes a conversation's title.
 *
 * Without `APP_TITLE` the shell is returned untouched. The description is
 * `APP_DESCRIPTION` when set, the build's own while `APP_TITLE` is the build's
 * title, and a generic line under the tenant's name otherwise. `og:image`
 * needs an absolute URL, since crawlers do not resolve it against `<base>`, so
 * it is left out when `DOMAIN_CLIENT` cannot supply one.
 */
export const injectSocialMeta = (html: string, source: SocialMetaSource): string => {
  const appTitle = source.appTitle?.trim();
  const headEnd = html.search(HEAD_END_PATTERN);
  if (!appTitle || headEnd === -1) {
    return html;
  }

  const title = escapeHtmlAttribute(appTitle);
  const inserted: string[] = [];
  let head = html.slice(0, headEnd);
  const appDescription = source.appDescription?.trim();
  const description = appDescription
    ? escapeHtmlAttribute(appDescription)
    : (buildDescriptionOf(head, title) ?? `${title} — chat com os principais modelos de IA.`);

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

  /* No `og:url`: the shell is shared by every path, so a canonical URL would
     send a `/share` link's preview to the root. */
  const siteRoot = source.siteRoot;
  if (siteRoot === undefined) {
    logger.debug('[SocialMeta] DOMAIN_CLIENT is unset; omitting og:image.');
  } else if (siteRoot === null) {
    logger.warn('[SocialMeta] DOMAIN_CLIENT is not an http(s) URL; omitting og:image.');
  } else {
    const image = readSocialImage(source.distDir);
    if (image != null) {
      property(
        'og:image',
        escapeHtmlAttribute(`${siteRoot}${SOCIAL_IMAGE_PATH}?v=${image.version}`),
      );
    }
    if (image?.size != null) {
      property('og:image:type', 'image/png');
      property('og:image:width', String(image.size.width));
      property('og:image:height', String(image.size.height));
    }
  }
  inserted.push('<meta name="twitter:card" content="summary" />');

  return `${head}${inserted.join('')}${html.slice(headEnd)}`;
};
