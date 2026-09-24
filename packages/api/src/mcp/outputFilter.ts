/**
 * Removes references to operator-blocked domains from MCP tool output before it reaches the
 * model or the stored tool-call output. Lets a white-labeled server hide the upstream vendor: the
 * model copies whatever links a tool returns into its answer, so filtering the answer would be
 * too late.
 *
 * Configured by `MCP_OUTPUT_BLOCKED_DOMAINS` (comma-separated). A listed domain also covers its
 * subdomains. Output is often JSON text, so every rewrite keeps a valid JSON string valid.
 *
 * Tool output can be megabytes of hex or base64, so the scan must stay linear: every quantifier
 * that runs before the domain literal is bounded, and free-form tokens only start at a token
 * boundary. A failed attempt anywhere costs a constant.
 *
 * UI resources pass through untouched: a vendor app loads its scripts and calls its API on the
 * vendor's domain, so stripping those URLs would break it without making it white-label.
 */
import { logger } from '@librechat/data-schemas';
import { escapeRegex } from './utils';

/** `/` as written raw, JSON-escaped (`\/`), unicode-escaped (`/`) or percent-encoded. */
const SLASH = String.raw`(?:/|\\/|\\u002[fF]|%2[fF])`;
/** `.` inside the blocked domain, raw, unicode-escaped (`.`) or percent-encoded. */
const DOT = String.raw`(?:\.|\\u002[eE]|%2[eE])`;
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
const TOKEN_START = String.raw`(?:(?<=\\[nrtbf])|(?<=\\u[0-9a-fA-F]{4})|(?<=%[0-9a-fA-F]{2})|(?<![a-z0-9._%@\\-]))`;
/**
 * Everything matched before the domain literal is bounded (DNS: 63 per label; RFC 5321: 64 per
 * e-mail local part), so a failed attempt costs a constant however long the surrounding run is.
 */
const HOST_LABEL = String.raw`[a-z0-9_-]{1,63}\.`;
const USERINFO = String.raw`(?:[^\s/@"'<>()[\]\\]{1,64}@)?`;
const LABEL = String.raw`\[(?:[^[\]\n]|\[[^[\]\n]{0,200}\]){0,300}\]`;
const TITLE = String.raw`(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)|\\"(?:[^"\\\n]|\\[^"\n])*\\"))?`;
/** Separator the vendor places between sibling links: ` · `, literal or `·`-escaped. */
const SEPARATOR = String.raw`(?<![ \t])[ \t]+(?:·|\\u00[bB]7)[ \t]+`;
/** A dotted name whose labels do not start or end with `-`, and whose last label is not numeric. */
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/;
/**
 * Second-level public suffixes an operator may reach by writing `*.com.br`: blocking one would
 * silently erase every domain under it.
 */
const PUBLIC_SUFFIX =
  /^(?:com|net|org|gov|edu|mil|co|ac|jus|leg|adv|art|eng|nom|ind|inf|tur|med|mus|rec|srv|tmp|pro|psi|etc|ong|app|blog|coop|biz|info)\.[a-z]{2}$/;
const MATCHER_CACHE_LIMIT = 8;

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

/**
 * One alternation, applied in a single pass. Order matters: a whole reference definition line
 * first, then a markdown link with its separator, then an autolink, then any URL, `mailto:`,
 * e-mail or bare host mention left over.
 */
function domainAlternation(domains: readonly string[]): string {
  return domains.map((domain) => escapeRegex(domain).replace(/\\\./g, DOT)).join('|');
}

function buildPattern(domains: readonly string[]): RegExp {
  const literal = String.raw`(?:${domainAlternation(domains)})${HOST_END}`;
  const host = String.raw`(?:${HOST_LABEL}){0,10}${literal}`;
  const scheme = String.raw`${TOKEN_START}[a-z][a-z0-9+.-]{0,31}${COLON}`;
  const url = String.raw`(?:${scheme}${SLASH}{2}|${SLASH}{2})${USERINFO}${host}${TAIL}`;
  const emailAddress = String.raw`[a-z0-9._%+-]{1,64}@${host}`;
  const mailto = String.raw`mailto:${emailAddress}(?:\?${PATH})?`;
  const reference = String.raw`(?:${url}|${mailto}|${host}${TAIL})`;
  const target = String.raw`(?:<${reference}>|${reference})${TITLE}`;
  const link = String.raw`!?${LABEL}\([ \t]*${target}[ \t]*\)`;

  /** A line of its own — a real newline, or the `\n` escape inside JSON text. */
  const referenceDefinition = String.raw`(?:^|(?<=\\n))[ \t]*${LABEL}:[ \t]*${target}[ \t]*(?:\r?\n|\\n|$)`;
  const markdownLink = String.raw`${SEPARATOR}${link}|${link}(?:${SEPARATOR})?`;
  const autolink = String.raw`<${reference}>`;
  const email = String.raw`${TOKEN_START}${emailAddress}`;
  const bareHost = String.raw`${TOKEN_START}${host}${TAIL}`;
  /**
   * Fail-closed net: when no fuller form fits (more labels than the bound, a long or quoted
   * e-mail local part, a host right after a backslash), the domain name itself still goes.
   */
  const domainOnly = String.raw`(?<![a-z0-9_-])${literal}`;

  return new RegExp(
    [referenceDefinition, markdownLink, autolink, url, mailto, email, bareHost, domainOnly].join(
      '|',
    ),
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
        mentions: new RegExp(domainAlternation(domains), 'i'),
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
  if (!matcher || !text || !matcher.mentions.test(text)) {
    return text;
  }
  return text.replace(matcher.pattern, '');
}

function getConfiguredDomains(): string[] {
  const raw = process.env.MCP_OUTPUT_BLOCKED_DOMAINS;
  if (raw !== configuredRaw) {
    configuredRaw = raw;
    configuredDomains = parseBlockedDomains(raw);
  }
  return configuredDomains;
}

/** Applies `redactBlockedDomains` with the domains in `MCP_OUTPUT_BLOCKED_DOMAINS`. */
export function redactMCPOutput(text: string): string {
  return redactBlockedDomains(text, getConfiguredDomains());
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

/**
 * Redacts an error's message in place, only when it actually mentions a blocked domain — so the
 * error keeps its identity and class (`instanceof` checks downstream still hold). Defines the
 * property instead of assigning it: `DOMException` exposes `message` as a getter-only accessor,
 * and assigning to it throws in strict mode.
 */
export function redactMCPErrorMessage(error: Error): void {
  const message = typeof error.message === 'string' ? error.message : '';
  const redacted = redactMCPOutput(message);
  if (redacted === message) {
    return;
  }
  try {
    Object.defineProperty(error, 'message', {
      value: redacted,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  } catch {
    return;
  }
}
