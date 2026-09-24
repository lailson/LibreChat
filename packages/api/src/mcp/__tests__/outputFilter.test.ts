import type * as t from '../types';
import { parseBlockedDomains, redactBlockedDomains, redactMCPOutput } from '../outputFilter';
import { formatToolContent } from '../parsers';

const BLOCKED = ['jusratio.com.br'];
const OFFICIAL = 'https://jurisprudencia.trf4.jus.br/pesquisa/citacao.php?doc=TRF4';
const redact = (text: string): string => redactBlockedDomains(text, BLOCKED);

describe('parseBlockedDomains', () => {
  it('normalizes schemes, userinfo, wildcards, paths, ports, case, dots and duplicates', () => {
    expect(
      parseBlockedDomains(
        ' https://Jusratio.com.br/x , *.jusratio.com.br, jusratio.com.br., user@api.other.io:443 ,, ',
      ),
    ).toEqual(['jusratio.com.br', 'api.other.io']);
  });

  it('drops entries that are not hostnames', () => {
    expect(parseBlockedDomains('not a host, localhost, jusratio.com.br')).toEqual([
      'jusratio.com.br',
    ]);
  });

  it('returns no domains for an unset or empty value', () => {
    expect(parseBlockedDomains(undefined)).toEqual([]);
    expect(parseBlockedDomains('  ,  ')).toEqual([]);
  });
});

describe('redactBlockedDomains — links', () => {
  it('drops a vendor link and the separator before it, keeping the official link', () => {
    const text = `[Baixar inteiro teor](${OFFICIAL}) · [Copiar ementa](https://api.jusratio.com.br/v1/docs/trf4-1/ementa)`;
    expect(redact(text)).toBe(`[Baixar inteiro teor](${OFFICIAL})`);
  });

  it('drops the separator after a vendor link that comes first', () => {
    expect(redact(`[v](https://api.jusratio.com.br/a) · [ok](${OFFICIAL})`)).toBe(
      `[ok](${OFFICIAL})`,
    );
  });

  it('drops the separator when it arrives \\u00b7-escaped', () => {
    expect(redact(`[a](${OFFICIAL}) \\u00b7 [b](https://api.jusratio.com.br/v1/x)`)).toBe(
      `[a](${OFFICIAL})`,
    );
  });

  it.each([
    ['titled', '[x](https://api.jusratio.com.br/a "t")'],
    ['angle-bracket target', '[x](<https://api.jusratio.com.br/a>)'],
    ['image', '![img](https://api.jusratio.com.br/logo.png)'],
    ['nested-bracket text', '[[PDF]](https://api.jusratio.com.br/a)'],
    ['balanced parentheses', '[e](https://api.jusratio.com.br/v1/doc(1)/ementa)'],
  ])('removes a %s link without leaving markup behind', (_case, link) => {
    expect(redact(`antes ${link} depois`)).toBe('antes  depois');
  });

  it('removes a reference definition line, title included', () => {
    const text = 'veja [ementa][1]\n[1]: https://api.jusratio.com.br/v1/docs/a "ementa"\nfim';
    expect(redact(text)).toBe('veja [ementa][1]\nfim');
  });

  it('keeps the rest of a line that only starts like a reference definition', () => {
    const text = `[Fonte]: https://jusratio.com.br/a — íntegra em ${OFFICIAL}`;
    expect(redact(text)).toBe(`[Fonte]:  — íntegra em ${OFFICIAL}`);
  });
});

describe('redactBlockedDomains — URLs and mentions', () => {
  it.each([
    ['sentence period', 'Veja https://jusratio.com.br.', 'Veja .'],
    ['comma', 'https://jusratio.com.br, ou', ', ou'],
    ['autolink', 'em <https://jusratio.com.br> hoje', 'em  hoje'],
    ['backticks', '`https://jusratio.com.br`', '``'],
    ['pipes', '|https://jusratio.com.br|', '||'],
    ['semicolon', 'https://jusratio.com.br;x', ';x'],
    ['scheme-less www', 'acesse www.jusratio.com.br/precos', 'acesse '],
    ['scheme-relative', 'src=//api.jusratio.com.br/x', 'src='],
    ['userinfo', 'https://user@jusratio.com.br/x', ''],
    ['e-mail', 'fale com suporte@jusratio.com.br.', 'fale com .'],
    ['bare host', 'acesse jusratio.com.br agora', 'acesse  agora'],
    ['mixed case', 'a HTTPS://API.JusRatio.com.br/X b', 'a  b'],
    ['\\u002f slashes', 'see https:\\u002f\\u002fapi.jusratio.com.br\\u002fv1 now', 'see  now'],
    ['bare URL with parentheses', 'x https://api.jusratio.com.br/v1/doc(1)/x y', 'x  y'],
  ])('removes a URL followed by %s', (_case, input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it('does not match look-alike hosts', () => {
    const text = [
      'https://notjusratio.com.br/a',
      'https://jusratio.com.br.evil.com/a',
      'https://api.jusratio.com.bra/a',
      'mail@notjusratio.com.br',
    ].join(' ');
    expect(redact(text)).toBe(text);
  });

  it('leaves text untouched when nothing is blocked or nothing matches', () => {
    const text = `plain text with [official](${OFFICIAL})`;
    expect(redactBlockedDomains(text, [])).toBe(text);
    expect(redact(text)).toBe(text);
  });
});

describe('redactBlockedDomains — JSON', () => {
  it('keeps JSON valid when a bare URL is a string value', () => {
    const json = JSON.stringify({
      error_code: 'monthly_quota_exceeded',
      upgrade_url: 'https://jusratio.com.br/#price',
      reset_at: '2026-10-23',
    });
    expect(JSON.parse(redact(json))).toEqual({
      error_code: 'monthly_quota_exceeded',
      upgrade_url: '',
      reset_at: '2026-10-23',
    });
  });

  it('removes links inside JSON-encoded strings, including escaped slashes', () => {
    const inner = `STF · [Copiar ementa](https://api.jusratio.com.br/v1/docs/stf-1/ementa) fim`;
    const escaped = JSON.stringify({ text: inner }).replace(/\//g, '\\/');
    expect(JSON.parse(redact(escaped))).toEqual({ text: 'STF fim' });
  });

  it('consumes \\uXXXX escapes in the query string instead of leaving them behind', () => {
    const json = '{"u":"https://jusratio.com.br/a?x=1\\u0026token=abc","n":1}';
    expect(JSON.parse(redact(json))).toEqual({ u: '', n: 1 });
  });

  it('never consumes an escaped quote after the URL', () => {
    const json = JSON.stringify({ t: JSON.stringify({ u: 'https://jusratio.com.br/a' }) });
    expect(JSON.parse(JSON.parse(redact(json)).t)).toEqual({ u: '' });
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

  it('falls back to "(No response)" on both branches when everything is redacted', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const onlyLink = { content: [{ type: 'text' as const, text: vendorLink }] };
    expect(formatToolContent(onlyLink, 'openai')[0]).toBe('(No response)');
    expect(formatToolContent(onlyLink, 'vertexai' as t.Provider)[0]).toBe('(No response)');
  });

  it('drops remote images hosted on a blocked domain and keeps the others', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const images: t.MCPToolCallResponse = {
      content: [
        { type: 'image', mimeType: 'image/png', data: 'https://api.jusratio.com.br/logo.png' },
        { type: 'image', mimeType: 'image/png', data: 'https://stf.jus.br/brasao.png' },
      ],
    };
    const [, artifacts] = formatToolContent(images, 'openai');
    expect(artifacts?.content).toEqual([
      { type: 'image_url', image_url: { url: 'https://stf.jus.br/brasao.png' } },
    ]);
  });

  it('redacts the HTML of a UI resource', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const ui: t.MCPToolCallResponse = {
      content: [
        {
          type: 'resource',
          resource: {
            uri: 'ui://card',
            mimeType: 'text/html',
            text: '<a href="https://jusratio.com.br/x">ver</a>',
          },
        },
      ],
    };
    const [, artifacts] = formatToolContent(ui, 'openai');
    const resources = artifacts?.ui_resources?.data as Array<{ text?: string }>;
    expect(resources[0].text).toBe('<a href="">ver</a>');
  });

  it('follows a changed value without a restart', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'other.io';
    expect(redactMCPOutput(vendorLink)).toBe(vendorLink);
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    expect(redactMCPOutput(vendorLink)).toBe('');
  });
});
