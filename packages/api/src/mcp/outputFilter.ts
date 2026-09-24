/**
 * Removes references to operator-blocked domains from MCP tool output before it reaches the
 * model or the stored tool-call output. Lets a white-labeled server hide the upstream vendor: the
 * model copies whatever links a tool returns into its answer, so filtering the answer would be
 * too late.
 *
 * Configured by `MCP_OUTPUT_BLOCKED_DOMAINS` (comma-separated). A listed domain also covers its
 * subdomains. Output is often JSON text, so every rewrite keeps a valid JSON string valid.
 *
 * Tool output can be megabytes of hex or base64, so every alternative of the pattern may only
 * start at a token boundary: a match attempt inside a long run fails in constant time, and a
 * scan stays linear instead of quadratic.
 */
import { logger } from '@librechat/data-schemas';

/** `/` as written raw, JSON-escaped (`\/`), unicode-escaped (`/`) or percent-encoded. */
const SLASH = String.raw`(?:/|\\/|\\u002[fF]|%2[fF])`;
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
const TAIL = String.raw`(?::\d+)?(?:(?:${SLASH}|[?#])${PATH})?(?<![.,:;!?])`;
/**
 * A host ends where no host character follows. A dot only continues it when a label follows,
 * so `jusratio.com.br.` ends a sentence while `jusratio.com.br.evil.com` is another host.
 */
const HOST_END = String.raw`(?![a-z0-9_-])(?!\.[a-z0-9-])`;
/**
 * A token may start where the previous character cannot belong to it — or right after a JSON
 * escape like `\n`, whose letter must not be swallowed (that would leave a lone backslash).
 */
const TOKEN_START = String.raw`(?:(?<=\\[nrtbf])|(?<![a-z0-9._%+@\\-]))`;
const USERINFO = String.raw`(?:[^\s/@"'<>()[\]\\]+@)?`;
const LABEL = String.raw`\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]`;
const TITLE = String.raw`(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)|\\"(?:[^"\\\n]|\\[^"\n])*\\"))?`;
/** Separator the vendor places between sibling links: ` · `, literal or `·`-escaped. */
const SEPARATOR = String.raw`(?<![ \t])[ \t]+(?:·|\\u00[bB]7)[ \t]+`;
/** A dotted name whose labels do not start or end with `-`, and whose last label is not numeric. */
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/;

interface BlockedDomainMatcher {
  /** Cheap pre-check: every form the pattern matches contains a domain verbatim. */
  mentions: RegExp;
  pattern: RegExp;
}

let cachedKey: string | undefined;
let cachedMatcher: BlockedDomainMatcher | null = null;
let configuredRaw: string | undefined;
let configuredDomains: string[] = [];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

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
    if (HOSTNAME.test(domain)) {
      domains.add(domain);
    } else if (entry.trim()) {
      logger.warn(`[MCP] Ignoring invalid MCP_OUTPUT_BLOCKED_DOMAINS entry: "${entry.trim()}"`);
    }
  }
  return [...domains];
}

/**
 * One alternation, applied in a single pass. Order matters: a whole reference definition line
 * first, then a markdown link with its separator, then an autolink, then any URL, `mailto:`,
 * e-mail or bare host mention left over.
 */
function buildPattern(domains: readonly string[]): RegExp {
  const host = String.raw`(?:[a-z0-9-]+\.)*(?:${domains.map(escapeRegExp).join('|')})${HOST_END}`;
  const url = String.raw`(?:(?:https?|ftp)${COLON}${SLASH}{2}|${SLASH}{2})${USERINFO}${host}${TAIL}`;
  const emailAddress = String.raw`[a-z0-9._%+-]+@${host}`;
  const reference = String.raw`(?:${url}|mailto:${emailAddress}|${host}${TAIL})`;
  const target = String.raw`(?:<${reference}>|${reference})${TITLE}`;
  const link = String.raw`!?${LABEL}\([ \t]*${target}[ \t]*\)`;

  const referenceDefinition = String.raw`^[ \t]*${LABEL}:[ \t]*${target}[ \t]*(?:\r?\n|$)`;
  const markdownLink = String.raw`${SEPARATOR}${link}|${link}(?:${SEPARATOR})?`;
  const autolink = String.raw`<${reference}>`;
  const mailto = String.raw`mailto:${emailAddress}`;
  const email = String.raw`${TOKEN_START}${emailAddress}`;
  const bareHost = String.raw`${TOKEN_START}${host}${TAIL}`;

  return new RegExp(
    [referenceDefinition, markdownLink, autolink, url, mailto, email, bareHost].join('|'),
    'gim',
  );
}

function getMatcher(domains: readonly string[]): BlockedDomainMatcher | null {
  const key = domains.join(',');
  if (key !== cachedKey) {
    cachedKey = key;
    cachedMatcher = domains.length
      ? {
          mentions: new RegExp(domains.map(escapeRegExp).join('|'), 'i'),
          pattern: buildPattern(domains),
        }
      : null;
  }
  return cachedMatcher;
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

/** Whether a URL (e.g. a remote image) points at a blocked domain. */
export function isBlockedMCPUrl(url: string): boolean {
  return Boolean(url) && redactMCPOutput(url) !== url;
}

/** `redactMCPOutput` for base64 content (e.g. a UI resource `blob` carrying HTML). */
export function redactMCPBase64(blob: string): string {
  if (!blob || !getConfiguredDomains().length) {
    return blob;
  }
  const decoded = Buffer.from(blob, 'base64').toString('utf8');
  const redacted = redactMCPOutput(decoded);
  return redacted === decoded ? blob : Buffer.from(redacted, 'utf8').toString('base64');
}
