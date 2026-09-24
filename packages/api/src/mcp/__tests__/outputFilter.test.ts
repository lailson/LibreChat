import type * as t from '../types';
import { parseBlockedDomains, redactBlockedDomains, redactMCPOutput } from '../outputFilter';
import { formatToolContent } from '../parsers';

const BLOCKED = ['jusratio.com.br'];
const OFFICIAL = 'https://jurisprudencia.trf4.jus.br/pesquisa/citacao.php?doc=TRF4';

describe('parseBlockedDomains', () => {
  it('normalizes schemes, paths, case, leading dots and duplicates', () => {
    expect(
      parseBlockedDomains(' https://Jusratio.com.br/x , .jusratio.com.br,api.other.io:443 ,, '),
    ).toEqual(['jusratio.com.br', 'api.other.io']);
  });

  it('returns no domains for an unset or empty value', () => {
    expect(parseBlockedDomains(undefined)).toEqual([]);
    expect(parseBlockedDomains('  ,  ')).toEqual([]);
  });
});

describe('redactBlockedDomains', () => {
  it('drops a vendor link and the separator before it, keeping the official link', () => {
    const text = `[Baixar inteiro teor](${OFFICIAL}) · [Copiar ementa](https://api.jusratio.com.br/v1/docs/trf4-1/ementa)`;
    expect(redactBlockedDomains(text, BLOCKED)).toBe(`[Baixar inteiro teor](${OFFICIAL})`);
  });

  it('drops the separator when it arrives \\u00b7-escaped', () => {
    const text = `[a](${OFFICIAL}) \\u00b7 [b](https://api.jusratio.com.br/v1/x)`;
    expect(redactBlockedDomains(text, BLOCKED)).toBe(`[a](${OFFICIAL})`);
  });

  it('keeps JSON valid when a bare URL is a string value', () => {
    const json = JSON.stringify({
      error_code: 'monthly_quota_exceeded',
      upgrade_url: 'https://jusratio.com.br/#price',
      reset_at: '2026-10-23',
    });
    const redacted = redactBlockedDomains(json, BLOCKED);
    expect(JSON.parse(redacted)).toEqual({
      error_code: 'monthly_quota_exceeded',
      upgrade_url: '',
      reset_at: '2026-10-23',
    });
  });

  it('removes links inside JSON-encoded strings, including escaped slashes', () => {
    const inner = `STF · [Copiar ementa](https://api.jusratio.com.br/v1/docs/stf-1/ementa) fim`;
    const escaped = JSON.stringify({ text: inner }).replace(/\//g, '\\/');
    const redacted = redactBlockedDomains(escaped, BLOCKED);
    expect(JSON.parse(redacted)).toEqual({ text: 'STF fim' });
  });

  it('removes URLs written with \\u002f slashes', () => {
    const text = 'see https:\\u002f\\u002fapi.jusratio.com.br\\u002fv1 now';
    expect(redactBlockedDomains(text, BLOCKED)).toBe('see  now');
  });

  it('matches link targets with balanced parentheses to their real end', () => {
    const text = 'x [e](https://api.jusratio.com.br/v1/doc(1)/ementa) y';
    expect(redactBlockedDomains(text, BLOCKED)).toBe('x  y');
  });

  it('removes reference-style link definitions', () => {
    const text = 'veja [ementa][1]\n[1]: https://api.jusratio.com.br/v1/docs/a\nfim';
    expect(redactBlockedDomains(text, BLOCKED)).toBe('veja [ementa][1]\nfim');
  });

  it('does not match look-alike hosts', () => {
    const text = [
      'https://notjusratio.com.br/a',
      'https://jusratio.com.br.evil.com/a',
      'https://api.jusratio.com.bra/a',
    ].join(' ');
    expect(redactBlockedDomains(text, BLOCKED)).toBe(text);
  });

  it('covers subdomains and mixed case', () => {
    expect(redactBlockedDomains('a HTTPS://API.JusRatio.com.br/X b', BLOCKED)).toBe('a  b');
  });

  it('leaves text untouched when nothing is blocked or nothing matches', () => {
    const text = `plain text with [official](${OFFICIAL})`;
    expect(redactBlockedDomains(text, [])).toBe(text);
    expect(redactBlockedDomains(text, BLOCKED)).toBe(text);
  });
});

describe('MCP_OUTPUT_BLOCKED_DOMAINS wiring', () => {
  const original = process.env.MCP_OUTPUT_BLOCKED_DOMAINS;
  const vendorLink = '[ementa](https://api.jusratio.com.br/v1/docs/a)';
  const result = { content: [{ type: 'text' as const, text: `ok · ${vendorLink}` }] };

  afterEach(() => {
    if (original === undefined) {
      delete process.env.MCP_OUTPUT_BLOCKED_DOMAINS;
    } else {
      process.env.MCP_OUTPUT_BLOCKED_DOMAINS = original;
    }
  });

  it('is a no-op while the variable is unset', () => {
    delete process.env.MCP_OUTPUT_BLOCKED_DOMAINS;
    expect(redactMCPOutput(vendorLink)).toBe(vendorLink);
  });

  it('filters both formatToolContent branches, recognized and unrecognized providers', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    expect(formatToolContent(result, 'openai')[0]).toBe('ok');
    expect(formatToolContent(result, 'vertexai' as t.Provider)[0]).toBe('ok');
  });

  it('follows a changed value without a restart', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'other.io';
    expect(redactMCPOutput(vendorLink)).toBe(vendorLink);
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    expect(redactMCPOutput(vendorLink)).toBe('');
  });
});
