import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { logger } from '@librechat/data-schemas';
import { escapeHtmlAttribute } from '~/security/html';
import { HEAD_END_PATTERN } from './bootstrap';

const SOCIAL_IMAGE_PATH = 'assets/customization/platform-image.png';
const TITLE_PATTERN = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i;
/** `[^>]` crosses newlines, so a description formatted over several lines still matches. */
const DESCRIPTION_PATTERN = /<meta\b[^>]*\bname\s*=\s*["']description["'][^>]*>/i;
const CONTENT_PATTERN = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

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

/** Text as the browser reads it from the build's markup: `&amp;` in `<title>` is `&`. */
const unescapeHtml = (text: string): string =>
  text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (entity, decimal, hex, name) => {
    if (decimal != null || hex != null) {
      const codePoint = decimal != null ? Number(decimal) : parseInt(hex, 16);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
  });

/**
 * The build's description, escaped for a double-quoted attribute, when the
 * deployment keeps the build's title. `APP_TITLE` is compared as text, so
 * `A &amp; B` in the build matches `APP_TITLE=A & B`.
 */
const buildDescriptionOf = (head: string, appTitle: string): string | null => {
  const buildTitle = TITLE_PATTERN.exec(head)?.[1];
  if (buildTitle == null || unescapeHtml(buildTitle).trim() !== appTitle) {
    return null;
  }
  const tag = DESCRIPTION_PATTERN.exec(head)?.[0];
  const content = tag == null ? null : CONTENT_PATTERN.exec(tag);
  const text = content?.[1] ?? content?.[2];
  return text == null ? null : escapeHtmlAttribute(unescapeHtml(text));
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
    : (buildDescriptionOf(head, appTitle) ?? `${title} — chat com os principais modelos de IA.`);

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
