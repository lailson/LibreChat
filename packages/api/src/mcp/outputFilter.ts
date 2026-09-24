/**
 * Removes references to operator-blocked domains from MCP tool output before it reaches the
 * model or the stored tool-call output. Lets a white-labeled server hide the upstream vendor: the
 * model copies whatever links a tool returns into its answer, so filtering the answer would be
 * too late.
 *
 * Configured by `MCP_OUTPUT_BLOCKED_DOMAINS` (comma-separated). A listed domain also covers its
 * subdomains. Output is often JSON text, so every rewrite keeps a valid JSON string valid.
 */
import { logger } from '@librechat/data-schemas';

/** `/`, its JSON-escaped form `\/`, and its unicode escape `/`. */
const ESCAPED_SLASH = String.raw`\\/|\\u002[fF]`;
const SLASH = String.raw`(?:/|${ESCAPED_SLASH})`;
/** JSON unicode escapes inside a URL (`&`), never an escaped quote or backslash. */
const UNICODE_ESCAPE = String.raw`\\u(?!002[fF]|0022|0027|005[cC])[0-9a-fA-F]{4}`;
const PATH_CHAR = String.raw`(?:${ESCAPED_SLASH}|${UNICODE_ESCAPE}|[^\s"'<>()[\]\\])`;
/** Paths may carry one level of balanced parentheses (`/doc(1)/x`). */
const PATH = String.raw`(?:${PATH_CHAR}|\(${PATH_CHAR}*\))*`;
/**
 * What a URL may carry after the host: a port, then a path, query or fragment. Anything else
 * (`.`, `,`, `;`) is the surrounding text and stays.
 */
const TAIL = String.raw`(?::\d+)?(?:(?:${SLASH}|[?#])${PATH})?`;
/**
 * What may follow the host. A dot only counts as sentence punctuation when no label follows it,
 * so `jusratio.com.br.` ends a URL while `jusratio.com.br.evil.com` is a different host.
 */
const HOST_END = String.raw`(?=[/:?#"'\s)\]\\,;<>\`|&*!]|\.(?![a-z0-9-])|$)`;
const USERINFO = String.raw`(?:[^\s/@"'<>()[\]\\]+@)?`;
const LABEL = String.raw`\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]`;
const TITLE = String.raw`(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)|\\"(?:[^"\\\n]|\\[^"\n])*\\"))?`;
/** Separator the vendor places between sibling links: ` · `, literal or `·`-escaped. */
const SEPARATOR = String.raw`[ \t]+(?:·|\\u00[bB]7)[ \t]+`;
const HOSTNAME = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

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
 * first, then a markdown link with its separator, then an autolink, then any URL, e-mail or
 * bare host mention left over.
 */
function buildPattern(domains: readonly string[]): RegExp {
  const host = String.raw`(?:[a-z0-9-]+\.)*(?:${domains.map(escapeRegExp).join('|')})${HOST_END}`;
  const url = String.raw`(?:https?:${SLASH}{2}|${SLASH}{2}|\bwww\.)${USERINFO}${host}${TAIL}`;
  const target = String.raw`(?:<${url}>|${url})${TITLE}`;
  const link = String.raw`!?${LABEL}\([ \t]*${target}[ \t]*\)`;

  const referenceDefinition = String.raw`^[ \t]*${LABEL}:[ \t]*${target}[ \t]*(?:\r?\n|$)`;
  const markdownLink = String.raw`${SEPARATOR}${link}|${link}(?:${SEPARATOR})?`;
  const autolink = String.raw`<${url}>`;
  const email = String.raw`[a-z0-9._%+-]+@${host}`;
  const bareHost = String.raw`(?<![a-z0-9._%+@/-])${host}${TAIL}`;

  return new RegExp(
    [referenceDefinition, markdownLink, autolink, url, email, bareHost].join('|'),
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
