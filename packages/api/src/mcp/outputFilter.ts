/**
 * Removes links to operator-blocked domains from MCP tool output before it reaches the model
 * or the stored tool-call output. Lets a white-labeled server hide the upstream vendor: the
 * model copies whatever links a tool returns into its answer, so filtering the answer would be
 * too late.
 *
 * Configured by `MCP_OUTPUT_BLOCKED_DOMAINS` (comma-separated). A listed domain also covers its
 * subdomains. Output is often JSON text, so every rewrite keeps a valid JSON string valid.
 */

interface BlockedDomainPatterns {
  markdownLink: RegExp;
  referenceDefinition: RegExp;
  bareUrl: RegExp;
}

/** `/`, its JSON-escaped form `\/`, and its unicode escape `/`. */
const SLASH = String.raw`(?:/|\\/|\\u002[fF])`;
const ESCAPED_SLASH = String.raw`\\/|\\u002[fF]`;
/** What may follow the host: path, port, query, fragment, a closing delimiter, or end of text. */
const HOST_END = String.raw`(?=[/:?#"'\s)\]\\]|$)`;
const BARE_PATH = String.raw`(?:${ESCAPED_SLASH}|[^\s"'<>()[\]\\])*`;
/** Markdown link targets may carry one level of balanced parentheses. */
const LINK_PATH = String.raw`(?:${ESCAPED_SLASH}|\([^\s()\\]*\)|[^\s"'<>()[\]\\])*`;
/** Separator the vendor places between sibling links: ` · `, literal or `·`-escaped. */
const LINK_SEPARATOR = String.raw`(?: (?:·|\\u00[bB]7) )?`;

const patternCache = new Map<string, BlockedDomainPatterns | null>();

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Normalizes one configured entry to a bare lowercase host (`https://api.x.com/` → `api.x.com`). */
function normalizeDomain(entry: string): string {
  return entry
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^\.+/, '')
    .replace(/[/:].*$/, '');
}

export function parseBlockedDomains(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  const domains = raw.split(',').map(normalizeDomain).filter(Boolean);
  return [...new Set(domains)];
}

function buildPatterns(domains: readonly string[]): BlockedDomainPatterns {
  const host = String.raw`(?:[a-z0-9-]+\.)*(?:${domains.map(escapeRegExp).join('|')})${HOST_END}`;
  const url = (path: string): string => String.raw`https?:${SLASH}{2}${host}${path}`;

  return {
    markdownLink: new RegExp(String.raw`${LINK_SEPARATOR}\[[^\]\n]*\]\(${url(LINK_PATH)}\)`, 'gi'),
    referenceDefinition: new RegExp(
      String.raw`^[ \t]*\[[^\]\n]+\]:[ \t]*${url(BARE_PATH)}[^\n]*(?:\n|$)`,
      'gim',
    ),
    bareUrl: new RegExp(url(BARE_PATH), 'gi'),
  };
}

function getPatterns(domains: readonly string[]): BlockedDomainPatterns | null {
  const key = domains.join(',');
  const cached = patternCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const patterns = domains.length ? buildPatterns(domains) : null;
  patternCache.set(key, patterns);
  return patterns;
}

/**
 * Drops markdown links (with the ` · ` separator before them) and reference definitions that
 * point at a blocked domain, then blanks any remaining bare URL — so `"url": "https://…"`
 * becomes `"url": ""` and the surrounding JSON stays parseable.
 */
export function redactBlockedDomains(text: string, domains: readonly string[]): string {
  const patterns = getPatterns(domains);
  if (!patterns || !text) {
    return text;
  }
  return text
    .replace(patterns.markdownLink, '')
    .replace(patterns.referenceDefinition, '')
    .replace(patterns.bareUrl, '');
}

let configuredRaw: string | undefined;
let configuredDomains: string[] = [];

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
