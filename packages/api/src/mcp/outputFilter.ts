/**
 * Removes references to operator-blocked domains from MCP tool output before it reaches the
 * model or the stored tool-call output. Lets a white-labeled server hide the upstream vendor: the
 * model copies whatever links a tool returns into its answer, so filtering the answer would be
 * too late.
 *
 * Configured by `MCP_OUTPUT_BLOCKED_DOMAINS` (comma-separated). A listed domain also covers its
 * subdomains. Output is often JSON text, so every rewrite keeps a valid JSON string valid.
 *
 * `MCP_OUTPUT_URL_REWRITES` (comma-separated `host/prefix=https://host/prefix` pairs) rescues the
 * one thing blanking cannot: URLs under a blocked domain that are the product itself — e.g. a
 * jurisprudence server whose per-document links live on the vendor's host. Rewriting them to the
 * operator's own host happens before the redaction, so the link survives (the model must hand the
 * user a working URL) while every other mention of the vendor is still erased. The replacement is
 * plain text with `/` written raw: JSON never requires escaping that character.
 *
 * Tool output can be megabytes of hex or base64, so the scan must stay linear: every quantifier
 * that runs before the domain literal is bounded, and free-form tokens only start at a token
 * boundary. A failed attempt anywhere costs a constant. The pattern also only runs from a bounded
 * distance before each mention of a blocked domain, so a megabyte with one mention costs a window.
 *
 * UI resources pass through untouched: a vendor app loads its scripts and calls its API on the
 * vendor's domain, so stripping those URLs would break it without making it white-label.
 */
import { logger } from '@librechat/data-schemas';
import { decodePathSegments, parsePlainHttpUrl } from '~/utils/url';
import { escapeRegex } from './utils';

/** `/` as written raw, JSON-escaped (`\/`), unicode-escaped (`/`) or percent-encoded. */
const SLASH = String.raw`(?:/|\\/|\\u002[fF]|%2[fF])`;
/**
 * `.` inside the blocked domain: raw, markdown-escaped (`\.`), unicode-escaped (`.`),
 * percent-encoded once or twice (`%2e`, `%252e`) or as an HTML entity (`&#46;`, `&period;`).
 */
const DOT = String.raw`(?:\.|\\\.|\\u002[eE]|%(?:25)?2[eE]|&#0*46;|&#[xX]0*2[eE];|&period;)`;
const COLON = String.raw`(?::|%3[aA])`;
/** JSON unicode escapes inside a URL (`&`), never an escaped quote or backslash. */
const UNICODE_ESCAPE = String.raw`\\u(?!0022|0027|005[cC])[0-9a-fA-F]{4}`;
/** Excludes what usually wraps a URL in text: quotes, brackets, markdown `*`, `|` and backticks. */
const PATH_CHAR = String.raw`(?:\\/|${UNICODE_ESCAPE}|[^\s"'<>()[\]\\*|\`])`;
/** Paths may carry one level of balanced parentheses (`/doc(1)/x`). */
const PATH = String.raw`(?:${PATH_CHAR}|\(${PATH_CHAR}*\))*`;
/**
 * What a URL may carry after the host: a port, then a path, query or fragment. Trailing
 * sentence punctuation stays with the text (`…/precos,` keeps its comma).
 */
const TAIL = String.raw`(?:\.(?=${SLASH}|[:?#]))?(?::\d+)?(?:(?:${SLASH}|[?#])${PATH})?(?<![.,:;!?])`;
/**
 * A host ends where no host character follows. A dot only continues it when a label follows,
 * so `jusratio.com.br.` ends a sentence while `jusratio.com.br.evil.com` is another host.
 */
const HOST_END = String.raw`(?![a-z0-9_@-])(?!\.[a-z0-9_-])`;
/**
 * A token may start where the previous character cannot belong to it — or right after an escape
 * (`\n`, `“`, `%20`), whose letter or hex digit must not be swallowed or taken for part of
 * the token (that would leave a lone backslash, or skip the token entirely).
 */
const ESCAPE_BOUNDARY = String.raw`(?<=\\[nrtbf])|(?<=\\u[0-9a-fA-F]{4})|(?<=%(?:25)?[0-9a-fA-F]{2})`;
const TOKEN_START = String.raw`(?:${ESCAPE_BOUNDARY}|(?<![a-z0-9._%@\\-]))`;
/**
 * Everything matched before the domain literal is bounded (DNS: 63 per label; RFC 5321: 64 per
 * e-mail local part), so a failed attempt costs a constant however long the surrounding run is.
 */
const HOST_LABEL = String.raw`[a-z0-9_-]{1,63}\.`;
const USERINFO = String.raw`(?:[^\s/@"'<>()[\]\\]{1,64}@)?`;
/** Never crosses an unescaped `"`: a label inside JSON text cannot leave its string. */
const LABEL_CHAR = String.raw`(?:[^[\]\n"]|\\")`;
const LABEL = String.raw`\[(?:${LABEL_CHAR}|\[${LABEL_CHAR}{0,200}\]){0,300}\]`;
const BLANK = String.raw`[ \t]`;
const TITLE = String.raw`(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)|\\"(?:[^"\\\n]|\\[^"\n])*\\"))?`;
/** Separator the vendor places between sibling links: ` · `, literal or `·`-escaped. */
const SEPARATOR = String.raw`(?<![ \t])${BLANK}{1,16}(?:·|\\u00[bB]7)${BLANK}{1,16}`;
/** A dotted name whose labels do not start or end with `-`, and whose last label is not numeric. */
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/;
/**
 * Second-level public suffixes of `.br`, `.uk` and `.au` an operator may reach by writing
 * `*.com.br`: blocking one would silently erase every domain under it. Not the full Public Suffix
 * List, and on purpose limited to those ccTLDs, so a registrable name like `med.io` is not refused.
 * Mirrored verbatim by labschat-ansible's preflight (`labschat_juris_public_suffix`): change both.
 */
const PUBLIC_SUFFIX =
  /^(?:(?:com|net|org|gov|edu|mil|jus|leg|mp|adv|art|eng|nom|ind|inf|tur|med|mus|rec|srv|tmp|pro|psi|etc|ong|app|blog|coop|biz|info)\.br|(?:co|org|ac|gov|ltd|plc|net|me|nhs|police)\.uk|(?:com|net|org|edu|gov|asn|id)\.au)$/;
const MATCHER_CACHE_LIMIT = 8;
/**
 * How far before the first domain mention it contains a match may start. Everything the pattern
 * can consume ahead of the literal is bounded (the markdown label dominates: 300 items of up to
 * 402 characters); the constant is a power of two above that sum.
 */
const MAX_PREFIX = 1 << 17;

interface BlockedDomainMatcher {
  /** Cheap pre-check: every form the pattern matches contains a domain (dots possibly escaped). */
  mentions: RegExp;
  pattern: RegExp;
}

const matcherCache = new Map<string, BlockedDomainMatcher | null>();
let configuredRaw: string | undefined;
let configuredDomains: string[] = [];

/** Reduces one configured entry to a bare lowercase host: `*.x.com`, `https://u@x.com/a` → `x.com`. */
function normalizeDomain(entry: string): string {
  return entry
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^[^/@]*@/, '')
    .replace(/[/:?#].*$/, '')
    .replace(/^[*.]+/, '')
    .replace(/\.+$/, '');
}

export function parseBlockedDomains(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  const domains = new Set<string>();
  for (const entry of raw.split(',')) {
    const domain = normalizeDomain(entry);
    if (HOSTNAME.test(domain) && !PUBLIC_SUFFIX.test(domain)) {
      domains.add(domain);
    } else if (entry.trim()) {
      logger.warn(
        `[MCP] Ignoring MCP_OUTPUT_BLOCKED_DOMAINS entry "${entry.trim()}": not a hostname, or a public suffix`,
      );
    }
  }
  return [...domains];
}

/** One `host/prefix=https://host/prefix` entry of `MCP_OUTPUT_URL_REWRITES`, parsed. */
export interface UrlRewrite {
  host: string;
  /** Segments in the origin's path prefix: the longest prefix wins when origins overlap. */
  depth: number;
  /** Pattern of the host and path prefix, in every escape form the redaction handles. */
  origin: string;
  replacement: string;
}

/** Independent of `MCP_OUTPUT_BLOCKED_DOMAINS`; bounded to keep every MCP output scan cheap. */
const MAX_REWRITES = 8;
/** Characters a rewrite path (origin or destination) may carry; keeps `$` out of replacements. */
const REWRITE_PATH_SEGMENT = /^[A-Za-z0-9._~-]{1,63}$/;
/**
 * Where a scheme-less origin may start: not inside another token, and not right after `:` or `/`,
 * so `ftp://host/…` and `https://x/r//host/…` are never spliced into.
 */
const BARE_START = String.raw`(?:(?<=\\[nrtbf])|(?<=\\u(?!002[fF]|003[aA])[0-9a-fA-F]{4})|(?<![a-z0-9._%@\\:/-]))`;
/**
 * The scheme (raw or percent-encoded, at a token start) with `//` and optional userinfo, or a
 * protocol-relative `//`, or a bare host — the forms the redaction would otherwise erase.
 */
const REWRITE_LEAD = String.raw`(?:${TOKEN_START}(?:https?:|https?%3[aA])${SLASH}{2}${USERINFO}|${BARE_START}(?:${SLASH}{2}${USERINFO})?)`;
/** `/` and `.` in every escaped form, folded to find dot segments a browser would resolve. */

function parseRewritePath(path: string, entry: string): string[] | undefined {
  const segments = path.split('/').filter(Boolean);
  if (
    segments.some(
      (segment) => !REWRITE_PATH_SEGMENT.test(segment) || segment === '.' || segment === '..',
    )
  ) {
    logger.warn(`[MCP] Ignoring MCP_OUTPUT_URL_REWRITES entry "${entry}": invalid path segment`);
    return undefined;
  }
  return segments;
}

/**
 * The host (an optional sentence dot, an optional port) and the configured path prefix, always
 * followed by a `/`, so only URLs that point *under* the prefix are rewritten.
 */
function buildRewriteOrigin(host: string, segments: string[]): string {
  const hostPattern = escapeRegex(host).replace(/\\\./g, DOT);
  const pathPattern = segments.map((segment) => `${SLASH}${escapeRegex(segment)}`).join('');
  const trailingDot = String.raw`(?:${DOT}(?=${SLASH}|[:?#]))?`;
  return `${hostPattern}${trailingDot}${HOST_END}(?::\\d+)?${pathPattern}${SLASH}`;
}

export function parseUrlRewrites(raw: string | undefined): UrlRewrite[] {
  if (!raw) {
    return [];
  }
  const rewrites: UrlRewrite[] = [];
  for (const entry of raw.split(',')) {
    if (rewrites.length >= MAX_REWRITES) {
      logger.warn(
        `[MCP] Ignoring the remaining MCP_OUTPUT_URL_REWRITES entries: at most ${MAX_REWRITES} are applied`,
      );
      break;
    }
    const eq = entry.indexOf('=');
    if (eq <= 0) {
      if (entry.trim()) {
        logger.warn(
          `[MCP] Ignoring MCP_OUTPUT_URL_REWRITES entry "${entry.trim()}": expected host/prefix=https://host/prefix`,
        );
      }
      continue;
    }
    const from = entry.slice(0, eq).trim().toLowerCase();
    const to = entry.slice(eq + 1).trim();
    const slash = from.indexOf('/');
    const host = slash === -1 ? from : from.slice(0, slash);
    const originSegments = parseRewritePath(slash === -1 ? '' : from.slice(slash), entry);
    if (!originSegments) {
      continue;
    }
    if (!HOSTNAME.test(host) || PUBLIC_SUFFIX.test(host)) {
      logger.warn(
        `[MCP] Ignoring MCP_OUTPUT_URL_REWRITES entry "${entry.trim()}": origin is not a hostname, or is a public suffix`,
      );
      continue;
    }
    const destination = parsePlainHttpUrl(to);
    if (!destination) {
      logger.warn(
        `[MCP] Ignoring MCP_OUTPUT_URL_REWRITES entry "${entry.trim()}": destination must be a plain http(s) URL without query or fragment`,
      );
      continue;
    }
    const destinationSegments = parseRewritePath(destination.pathname, entry);
    if (!destinationSegments) {
      continue;
    }
    const destinationPath = destinationSegments.join('/');
    rewrites.push({
      host,
      depth: originSegments.length,
      origin: buildRewriteOrigin(host, originSegments),
      replacement: destinationPath
        ? `${destination.origin}/${destinationPath}/`
        : `${destination.origin}/`,
    });
  }
  return rewrites.sort((a, b) => b.depth - a.depth);
}

/** The leading run of a tail that is a URL path: path labels, `%XX`, and `/` raw or JSON-escaped. */
const PATH_PART = /^(?:[A-Za-z0-9._~%-]|\/|\\\/|\\u002[fF])*/;
/** `/` as JSON writes it, folded before the path is judged. */
const JSON_SLASH = /\\\/|\\u002[fF]/g;
/**
 * Where a URL ends in text: nothing, whitespace, a quote (raw, typographic or JSON-escaped), a
 * bracket, a markdown/table delimiter, a JSON line break, or sentence punctuation.
 */
const URL_END =
  /^(?:$|\s|["'<>()[\]{}|*`,;:!“”‘’«»]|\\[nrt"]|\\u(?:201[89cdCD]|00[aAbB][bB]|0022|0027|003[cCeE]))/;

/**
 * Whether the rest of a matched URL is a document path the rewritten host can serve, by the same
 * rule the route applies (`decodePathSegments`), and the URL ends right after it. If the URL goes
 * on — a query, a backslash (a browser reads it as `/`), an escaped `.` or non-ASCII character —
 * the rewrite would hand out a dead or escaping link, so it is left for the redaction, as before.
 * One `.` closing the last segment is sentence punctuation.
 */
function isServableTail(text: string): boolean {
  const run = PATH_PART.exec(text)?.[0] ?? '';
  const path = /[^/.]\.$/.test(run) ? run.slice(0, -1) : run;
  const after = text.slice(path.length).replace(/^\.(?=$|\s)/, '');
  if (!URL_END.test(after)) {
    return false;
  }
  return decodePathSegments(path.replace(JSON_SLASH, '/')) !== undefined;
}

/** What follows a match up to the next character that ends a URL in text; bounded, to stay linear. */
const URL_REST = /^[^\s"'<>|*`()[\]]{0,2048}/;

function domainAlternation(domains: readonly string[]): string {
  return domains.map((domain) => escapeRegex(domain).replace(/\\\./g, DOT)).join('|');
}

/**
 * One alternation, applied in a single pass. Order matters: a whole reference definition line
 * first, then a markdown link with its separator, then an autolink, then any URL, `mailto:`,
 * e-mail or bare host mention left over.
 */
function buildPattern(domains: readonly string[]): RegExp {
  const literal = String.raw`(?:${domainAlternation(domains)})${HOST_END}`;
  const host = String.raw`(?:${HOST_LABEL}){0,10}${literal}`;
  const scheme = String.raw`[a-z][a-z0-9+.-]{0,31}${COLON}`;
  const url = String.raw`(?:${TOKEN_START}${scheme})?${SLASH}{2}${USERINFO}${host}${TAIL}`;
  const emailAddress = String.raw`[a-z0-9._%+-]{1,64}@${host}`;
  const mailto = String.raw`mailto:${emailAddress}(?:\?${PATH})?`;
  const reference = String.raw`(?:${url}|${mailto}|${host}${TAIL})`;
  const target = String.raw`(?:<${reference}>|${reference})${TITLE}`;
  const link = String.raw`!?${LABEL}\(${BLANK}{0,16}${target}[ \t]*\)`;

  /** A line of its own — a real newline, or the `\n` escape inside JSON text. */
  const referenceDefinition = String.raw`(?:^|(?<=\\n))${BLANK}{0,16}${LABEL}:${BLANK}{0,16}${target}[ \t]*(?:\r?\n|\\n|$)`;
  const markdownLink = String.raw`${SEPARATOR}${link}|${link}(?:${SEPARATOR})?`;
  const autolink = String.raw`<${reference}>`;
  const schemeRelativeUrl = String.raw`${SLASH}{2}${USERINFO}${host}${TAIL}`;
  /**
   * Everything that starts on a free-form token shares one boundary test, evaluated once per
   * position: a scheme URL, an e-mail, a bare host — and, as the fail-closed net when no fuller
   * form fits (more labels than the bound, a long or quoted local part, a host after `\`), the
   * domain name itself. Tokens additionally refuse to start right after `.`, `%`, `@` or `\`.
   */
  const tokens = String.raw`(?:${ESCAPE_BOUNDARY}|(?<![a-z0-9_-]))(?:(?<![.%@\\])(?:${scheme}${SLASH}{2}${USERINFO}${host}${TAIL}|${emailAddress}|${host}${TAIL})|${literal})`;

  return new RegExp(
    [referenceDefinition, markdownLink, autolink, schemeRelativeUrl, mailto, tokens].join('|'),
    'gim',
  );
}

function getMatcher(domains: readonly string[]): BlockedDomainMatcher | null {
  const key = domains.join(',');
  const cached = matcherCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const matcher = domains.length
    ? {
        mentions: new RegExp(domainAlternation(domains), 'gi'),
        pattern: buildPattern(domains),
      }
    : null;
  if (matcherCache.size >= MATCHER_CACHE_LIMIT) {
    matcherCache.clear();
  }
  matcherCache.set(key, matcher);
  return matcher;
}

/**
 * Drops markdown links (with the ` · ` separator next to them), reference definitions and
 * autolinks that point at a blocked domain, and blanks any other URL, e-mail or host mention —
 * so `"url": "https://…"` becomes `"url": ""` and the surrounding JSON stays parseable.
 */
export function redactBlockedDomains(text: string, domains: readonly string[]): string {
  const matcher = getMatcher(domains);
  if (!matcher || !text) {
    return text;
  }
  const { mentions, pattern } = matcher;
  let result = '';
  let copied = 0;
  mentions.lastIndex = 0;
  for (let mention = mentions.exec(text); mention; mention = mentions.exec(text)) {
    pattern.lastIndex = Math.max(copied, mention.index - MAX_PREFIX);
    const match = pattern.exec(text);
    if (!match) {
      break;
    }
    result += text.slice(copied, match.index);
    copied = match.index + match[0].length;
    mentions.lastIndex = copied;
  }
  return copied ? result + text.slice(copied) : text;
}

function getConfiguredDomains(): string[] {
  const raw = process.env.MCP_OUTPUT_BLOCKED_DOMAINS;
  if (raw !== configuredRaw) {
    configuredRaw = raw;
    configuredDomains = parseBlockedDomains(raw);
  }
  return configuredDomains;
}

interface ConfiguredRewrites {
  rewrites: UrlRewrite[];
  /** Cheap pre-check: every rewritable URL contains one of the origin hosts. */
  mentions: RegExp | null;
  /** Every origin in one alternation, one capture group each, then the rest of the path. */
  pattern: RegExp | null;
}

let configuredRewriteRaw: string | undefined;
let configuredRewrites: ConfiguredRewrites = { rewrites: [], mentions: null, pattern: null };

/**
 * A feature that serves rewritten URLs itself (the jurisprudence document proxy) registers the
 * pair it derives from its own configuration here, so the filter never depends on it.
 */
let derivedRewriteSource: (() => string | undefined) | undefined;

export function registerUrlRewriteSource(source: () => string | undefined): void {
  derivedRewriteSource = source;
}

/** `MCP_OUTPUT_URL_REWRITES`, plus the registered derived pair. */
function getConfiguredRewrites(): ConfiguredRewrites {
  const raw = [derivedRewriteSource?.(), process.env.MCP_OUTPUT_URL_REWRITES]
    .filter(Boolean)
    .join(',');
  if (raw !== configuredRewriteRaw) {
    configuredRewriteRaw = raw;
    const rewrites = parseUrlRewrites(raw);
    const hosts = [...new Set(rewrites.map((rewrite) => rewrite.host))];
    const origins = rewrites.map((rewrite) => `(${rewrite.origin})`).join('|');
    configuredRewrites = {
      rewrites,
      mentions: hosts.length ? new RegExp(domainAlternation(hosts), 'i') : null,
      pattern: rewrites.length ? new RegExp(`${REWRITE_LEAD}(?:${origins})(${PATH})`, 'gi') : null,
    };
  }
  return configuredRewrites;
}

/**
 * Rewrites URLs under a `MCP_OUTPUT_URL_REWRITES` origin to the operator's own host, in one pass
 * (so one rewrite's output is never fed to another). Only the scheme + host + configured prefix
 * are replaced; the rest of the path survives as written, unless it holds a dot segment, which a
 * browser would resolve to anywhere on the operator's host — that URL is left for the redaction.
 * A fully percent-encoded URL keeps its encoded separators (`x%2Fy`) and may be rejected by the
 * host that serves the rewritten path — accepted as a known limit of rescuing exotic forms.
 */
export function rewriteMCPOutputUrls(text: string): string {
  const { rewrites, mentions, pattern } = getConfiguredRewrites();
  if (!mentions || !pattern || !text || !mentions.test(text)) {
    return text;
  }
  return text.replace(pattern, (match: string, ...groups: (string | number | undefined)[]) => {
    const tail = String(groups[rewrites.length] ?? '');
    const offset = Number(groups[rewrites.length + 1]);
    const rest = URL_REST.exec(text.slice(offset + match.length))?.[0] ?? '';
    const index = groups.findIndex((group, i) => i < rewrites.length && group !== undefined);
    if (index === -1 || !isServableTail(`${tail}${rest}`)) {
      return match;
    }
    return `${rewrites[index].replacement}${tail}`;
  });
}

/**
 * Applies the URL rewrites of `MCP_OUTPUT_URL_REWRITES` and then `redactBlockedDomains` with the
 * domains in `MCP_OUTPUT_BLOCKED_DOMAINS`. Rewriting first is what keeps a rewritten link alive:
 * once its host is the operator's, the redaction no longer matches it.
 */
/**
 * A markdown link whose label was only the vendor's host keeps its rewritten target but loses the
 * label to the redaction (`[](https://own/…)`): an invisible anchor. Its target becomes its label.
 * Images (`![](…)`) are left alone.
 */
const EMPTY_LABEL_LINK = /(?<!!)\[\]\((https?:\/\/[^\s()]+)\)/g;

export function redactMCPOutput(text: string): string {
  const { mentions } = getConfiguredRewrites();
  const redacted = redactBlockedDomains(rewriteMCPOutputUrls(text), getConfiguredDomains());
  return mentions && redacted !== text ? redacted.replace(EMPTY_LABEL_LINK, '[$1]($1)') : redacted;
}

/**
 * Whether a URL (e.g. a remote image) is hosted on a blocked domain. Decided by the parsed host,
 * so `jusratio%2Ecom.br` counts and a mention in the query string does not.
 */
export function isBlockedMCPUrl(url: string): boolean {
  const domains = getConfiguredDomains();
  if (!url || !domains.length) {
    return false;
  }
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return false;
  }
  return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}

function redefine(target: object, key: 'message' | 'stack', value: string): boolean {
  const enumerable = Object.getOwnPropertyDescriptor(target, key)?.enumerable ?? false;
  try {
    Object.defineProperty(target, key, { value, writable: true, enumerable, configurable: true });
    return true;
  } catch {
    return false;
  }
}

function messageOf(error: unknown): string | undefined {
  if (typeof error === 'string') {
    return error;
  }
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : undefined;
}

/**
 * Returns the error to rethrow, with blocked domains out of its message. Anything whose message
 * can be redefined is redacted in place (message and stack), so its identity and class survive
 * for `instanceof` checks downstream — including across realms, where `instanceof Error` lies.
 * The property is redefined rather than assigned because `DOMException` exposes `message` as a
 * getter-only accessor. A frozen error, or a thrown string, is replaced by a plain `Error`
 * carrying the redacted message. Untouched when nothing is mentioned.
 */
export function redactMCPError(error: unknown): unknown {
  const message = messageOf(error);
  if (message === undefined) {
    return error;
  }
  const redacted = redactMCPOutput(message);
  if (redacted === message) {
    return error;
  }
  if (typeof error === 'object' && error !== null && redefine(error, 'message', redacted)) {
    const stack = (error as { stack?: unknown }).stack;
    if (typeof stack === 'string') {
      redefine(error, 'stack', redactMCPOutput(stack));
    }
    return error;
  }
  return new Error(redacted);
}
