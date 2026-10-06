import type * as t from '../types';
import {
  isBlockedMCPUrl,
  redactMCPOutput,
  parseBlockedDomains,
  parseUrlRewrites,
  redactBlockedDomains,
  redactMCPError,
} from '../outputFilter';
/** Registers the document proxy's derived rewrite, as loading the package does in the app. */
import '~/juris/proxy';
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

describe('redactBlockedDomains — more URL forms', () => {
  it.each([
    [
      'percent-encoded inside another URL',
      'https://google.com/url?q=https%3A%2F%2Fjusratio.com.br%2Fprice',
      'https://google.com/url?q=',
    ],
    ['braces', '{jusratio.com.br}', '{}'],
    ['unicode punctuation', 'Planos em jusratio.com.br»', 'Planos em »'],
    ['markdown bold', 'Acesse **https://jusratio.com.br/precos** agora', 'Acesse **** agora'],
    ['table cell', '| https://jusratio.com.br/x| b |', '| | b |'],
    [
      'trailing comma after a path',
      'Ver https://jusratio.com.br/precos, e depois.',
      'Ver , e depois.',
    ],
    ['mailto', 'escreva para mailto:contato@jusratio.com.br hoje', 'escreva para  hoje'],
    ['ftp', 'ftp://jusratio.com.br/x', ''],
    ['host inside another path', 'https://t.co/r/jusratio.com.br/x', 'https://t.co/r/'],
    ['sftp, without leaving the "s"', 'sftp://files.jusratio.com.br/a', ''],
    ['wss, without leaving the scheme', 'wss://api.jusratio.com.br/socket', ''],
    ['underscore in a URL subdomain', 'https://my_sub.jusratio.com.br/x', ''],
    ['underscore in a bare subdomain', 'see my_sub.jusratio.com.br', 'see '],
  ])('removes %s', (_case, input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it('removes a mailto link together with a label that names the vendor', () => {
    expect(redact('[Fale com a JusRatio](mailto:contato@jusratio.com.br) ok')).toBe(' ok');
  });

  it('rejects entries that are not hostnames, IPs included', () => {
    expect(parseBlockedDomains('-bad-.com, 192.168.0.1, jusratio.com.br')).toEqual([
      'jusratio.com.br',
    ]);
  });

  it('rejects a public suffix reached through a wildcard', () => {
    expect(parseBlockedDomains('*.com.br, .jus.br, ind.br, jusratio.com.br')).toEqual([
      'jusratio.com.br',
    ]);
  });

  it.each([
    ['%20', 'q=visit%20jusratio.com.br', 'q=visit%20'],
    ['+', 'q=visit+jusratio.com.br', 'q=visit+'],
    ['mailto with a query', 'mailto:contato@jusratio.com.br?subject=x', ''],
  ])('removes the host after an encoded space written as %s, and %s', (_case, input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it('leaves a URL whose real host is elsewhere (vendor only in the userinfo)', () => {
    expect(redact('https://jusratio.com.br@evil.com/')).toBe('https://jusratio.com.br@evil.com/');
  });

  it('removes a reference definition written inside JSON with \\n escapes', () => {
    const json = '{"md":"texto\\n[site]: https://jusratio.com.br\\nfim"}';
    expect((JSON.parse(redact(json)) as { md: string }).md).toBe('texto\nfim');
  });
});

describe('redactBlockedDomains — fails closed when no full form fits', () => {
  it.each([
    ['more subdomain labels than the bound', `https://${'a.'.repeat(11)}jusratio.com.br/x`],
    ['an e-mail local part longer than 64', `${'a'.repeat(65)}@jusratio.com.br`],
    ['a quoted e-mail local part', '"john doe"@jusratio.com.br'],
    ['a host right after a backslash', 'C:\\jusratio.com.br'],
    ['dots escaped as \\u002e', 'https://jusratio\\u002ecom\\u002ebr/x'],
    ['dots percent-encoded', 'q=jusratio%2Ecom%2Ebr'],
  ])('removes the domain itself after %s', (_case, input) => {
    expect(redact(input)).not.toMatch(/jusratio/i);
  });

  it('keeps JSON valid when the domain follows an escaped backslash', () => {
    expect(JSON.parse(redact('{"a":"C:\\\\jusratio.com.br"}'))).toEqual({ a: 'C:\\' });
  });

  it('removes a URL whose host carries a trailing FQDN dot', () => {
    expect(redact('see https://jusratio.com.br./x now')).toBe('see  now');
  });
});

describe('redactBlockedDomains — round 6 forms', () => {
  it('never lets a markdown label cross a JSON string boundary', () => {
    const json =
      '{"results":[{"title":"A","snippet":"...veja](https://jusratio.com.br/x)"},{"title":"B"}]}';
    const parsed = JSON.parse(redact(json)) as {
      results: Array<{ title: string; snippet?: string }>;
    };
    expect(parsed.results.map((r) => r.title)).toEqual(['A', 'B']);
    expect(parsed.results[0].snippet).not.toMatch(/jusratio/);
  });

  it.each([
    ['double percent-encoding', 'https://t.co/r?u=https%253A%252F%252Fjusratio.com.br%252Fprecos'],
    ['markdown-escaped dots', 'veja jusratio\\.com\\.br hoje'],
    ['HTML entity dots', 'veja jusratio&#46;com&#46;br hoje'],
    ['named HTML entity dots', 'veja jusratio&period;com&period;br hoje'],
  ])('removes the domain written with %s', (_case, input) => {
    expect(redact(input)).not.toMatch(/jusratio/i);
  });

  it('accepts registrable names that only look like public suffixes elsewhere', () => {
    expect(parseBlockedDomains('med.io, blog.co, sp.gov.br')).toEqual([
      'med.io',
      'blog.co',
      'sp.gov.br',
    ]);
  });
});

describe('redactBlockedDomains — JSON escapes before the host', () => {
  it.each([
    ['e-mail', '{"a":"linha\\ncontato@jusratio.com.br"}'],
    ['www', '{"a":"linha\\nwww.jusratio.com.br"}'],
    ['subdomain with path', '{"a":"linha\\napp.jusratio.com.br/x"}'],
    ['bare host', '{"a":"linha\\njusratio.com.br"}'],
    ['tab', '{"a":"linha\\tjusratio.com.br"}'],
  ])('removes a %s after \\n without leaving a lone backslash', (_case, json) => {
    const parsed = JSON.parse(redact(json)) as { a: string };
    expect(parsed.a).toMatch(/^linha[\n\t]$/);
  });

  it.each([
    [
      'e-mail between escaped quotes',
      '{"a":"Fale com \\u201ccontato@jusratio.com.br\\u201d"}',
      'Fale com “”',
    ],
    ['host after an escaped nbsp', '{"a":"visite\\u00a0jusratio.com.br"}', 'visite '],
  ])('removes a %s (Python json.dumps default)', (_case, json, expected) => {
    expect((JSON.parse(redact(json)) as { a: string }).a).toBe(expected);
  });
});

describe('redactBlockedDomains — cost stays linear', () => {
  const mention = ' https://jusratio.com.br/a contato@jusratio.com.br jusratio.com.br';
  it.each([
    ['hex', '0123456789abcdef'.repeat(12_500)],
    ['letters', 'a'.repeat(200_000)],
    ['after a scheme', 'https://' + 'a'.repeat(200_000)],
    ['spaces', ' '.repeat(200_000)],
    ['dotted labels', 'a.'.repeat(100_000)],
    ['brackets', '['.repeat(200_000)],
    ['percent-encoded slashes', '%2F%2F'.repeat(35_000)],
    ['url-encoded links', 'https%3A%2F%2Fexample.com%2Fp%3Fq%3D1%26x%3D'.repeat(4_500)],
    ['escaped JSON slashes', '\\/\\/'.repeat(50_000)],
  ])('handles 200 KB of %s next to a mention', (_case, run) => {
    const started = Date.now();
    const redacted = redact(run + mention);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(redacted).not.toMatch(/jusratio/i);
  });
});

describe('redactBlockedDomains — scan window around each mention', () => {
  it('finds a match far past a mention that matched nothing', () => {
    const text = `x notjusratio.com.br ${'0123456789abcdef'.repeat(20_000)} https://jusratio.com.br/a fim`;
    expect(redact(text)).toBe(`x notjusratio.com.br ${'0123456789abcdef'.repeat(20_000)}  fim`);
  });

  it('removes a whole link whose label starts well before the domain', () => {
    const label = 'Ementa '.repeat(40);
    expect(redact(`antes [${label}](https://jusratio.com.br/a) depois`)).toBe('antes  depois');
  });

  it('rescans the tail of a mention cut short by a match (overlapping domains)', () => {
    const domains = ['x.com.y.com.zz', 'x.com', 'y.com'];
    expect(redactBlockedDomains('x.com%2ey.com%2ezzq', domains)).not.toMatch(/y\.com/);
    expect(redactBlockedDomains('x.com%2ey.com%2ezzq y.com', domains)).not.toMatch(/y\.com/);
  });

  it('drops the separator around a link however long the blank run after it', () => {
    const text = `[a](${OFFICIAL}) ·${' '.repeat(200_000)}[l](https://jusratio.com.br/x) fim`;
    expect(redact(text)).not.toMatch(/jusratio/);
  });

  it('handles mentions spread far apart, each on its own', () => {
    const gap = 'a1b2c3d4'.repeat(50_000);
    const text = `[a](https://jusratio.com.br/1)${gap} x@jusratio.com.br ${gap}<https://jusratio.com.br/3>.`;
    expect(redact(text)).toBe(`${gap}  ${gap}.`);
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

  it('passes UI resources through untouched, so a vendor app keeps its scripts and API calls', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const html = '<script src="https://cdn.jusratio.com.br/app.js"></script>';
    const ui: t.MCPToolCallResponse = {
      content: [
        { type: 'resource', resource: { uri: 'ui://card', mimeType: 'text/html', text: html } },
      ],
    };
    const [, artifacts] = formatToolContent(ui, 'openai');
    const resources = artifacts?.ui_resources?.data as Array<{ text?: string }>;
    expect(resources[0].text).toBe(html);
  });

  it.each([
    ['a plain vendor host', 'https://api.jusratio.com.br/logo.png', true],
    ['a percent-encoded dot', 'https://jusratio%2Ecom.br/a.png', true],
    ['an ideographic dot', 'https://jusratio。com.br/a.png', true],
    ['a vendor mention only in the query', 'https://cdn.ok.com/i.png?src=jusratio.com.br', false],
    ['a vendor name only in the userinfo', 'https://jusratio.com.br@evil.com/i.png', false],
    ['something that is not a URL', 'not a url', false],
  ])('decides images by their parsed host: %s', (_case, url, blocked) => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    expect(isBlockedMCPUrl(url)).toBe(blocked);
  });

  it.each([
    ['a trailing FQDN dot', 'https://jusratio.com.br./logo.png'],
    ['an upper-case URL', 'HTTPS://JUSRATIO.COM.BR/logo.png'],
  ])('drops a vendor image written with %s', (_case, data) => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const images: t.MCPToolCallResponse = {
      content: [{ type: 'image', mimeType: 'image/png', data }],
    };
    const [text, artifacts] = formatToolContent(images, 'openai');
    expect(artifacts).toBeUndefined();
    expect(text).toBe('(No response)');
  });

  it('falls back to "(No response)" when redaction leaves only block separators', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const twoLinks: t.MCPToolCallResponse = {
      content: [
        { type: 'text', text: 'https://jusratio.com.br' },
        { type: 'text', text: 'https://jusratio.com.br/b' },
      ],
    };
    expect(formatToolContent(twoLinks, 'openai')[0]).toBe('(No response)');
    expect(formatToolContent(twoLinks, 'vertexai' as t.Provider)[0]).toBe('(No response)');
  });

  it('keeps whitespace a tool returned on its own, when nothing was redacted', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const blank: t.MCPToolCallResponse = { content: [{ type: 'text', text: '  ' }] };
    expect(formatToolContent(blank, 'openai')[0]).toBe('  ');
  });

  it('redacts a DOMException in place, without throwing and without changing its class', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const error = new DOMException('aborted at https://jusratio.com.br/x', 'AbortError');
    expect(redactMCPError(error)).toBe(error);
    expect(error).toBeInstanceOf(DOMException);
    expect(error.name).toBe('AbortError');
    expect(error.message).toBe('aborted at ');
  });

  it('redacts the stack along with the message', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const error = new Error('see https://jusratio.com.br/x');
    redactMCPError(error);
    expect(error.stack).not.toMatch(/jusratio/);
  });

  it.each([
    ['a frozen Error', () => Object.freeze(new Error('see https://jusratio.com.br/x'))],
    ['a thrown string', () => 'see https://jusratio.com.br/x'],
  ])('replaces %s it cannot redact in place with a redacted Error', (_case, make) => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const replaced = redactMCPError(make());
    expect(replaced).toBeInstanceOf(Error);
    expect((replaced as Error).message).toBe('see ');
  });

  it('redacts a plain object carrying a message in place', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const thrown = { message: 'see https://jusratio.com.br/x', code: 402 };
    expect(redactMCPError(thrown)).toBe(thrown);
    expect(thrown).toEqual({ message: 'see ', code: 402 });
  });

  it('returns the same error untouched when its message mentions no blocked domain', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const error = Object.freeze(new Error('upstream 503'));
    expect(redactMCPError(error)).toBe(error);
  });

  it('keeps an empty text an unrecognized provider got, when nothing is configured', () => {
    delete process.env.MCP_OUTPUT_BLOCKED_DOMAINS;
    const empty: t.MCPToolCallResponse = { content: [{ type: 'text', text: '' }] };
    expect(formatToolContent(empty, 'vertexai' as t.Provider)[0]).toBe('');
  });

  it('treats an upper-case image URL on an allowed host as remote, not as base64', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    const image: t.MCPToolCallResponse = {
      content: [{ type: 'image', mimeType: 'image/png', data: 'HTTPS://STF.JUS.BR/a.png' }],
    };
    const [, artifacts] = formatToolContent(image, 'openai');
    expect(artifacts?.content).toEqual([
      { type: 'image_url', image_url: { url: 'HTTPS://STF.JUS.BR/a.png' } },
    ]);
  });

  it('follows a changed value without a restart', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'other.io';
    expect(redactMCPOutput(vendorLink)).toBe(vendorLink);
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    expect(redactMCPOutput(vendorLink)).toBe('');
  });
});

describe('MCP_OUTPUT_URL_REWRITES', () => {
  const REWRITES = 'api.jusratio.com.br/v1/docs=https://app.example.com/api/juris/docs';
  const vendorDoc =
    'https://api.jusratio.com.br/v1/docs/trf1-acordao-10052945020254019999-20250716/inteiro-teor';
  const ownDoc =
    'https://app.example.com/api/juris/docs/trf1-acordao-10052945020254019999-20250716/inteiro-teor';

  afterEach(() => {
    delete process.env.MCP_OUTPUT_URL_REWRITES;
    delete process.env.MCP_OUTPUT_BLOCKED_DOMAINS;
  });

  it('parses valid pairs and drops malformed ones', () => {
    expect(
      parseUrlRewrites(
        'no-pair-here, api.jusratio.com.br/v1/docs=ftp://x.dev/p, , a.b/v1=https://ok.dev/p',
      ),
    ).toEqual([expect.objectContaining({ replacement: 'https://ok.dev/p/' })]);
    expect(parseUrlRewrites(undefined)).toEqual([]);
  });

  it('rejects path traversal in the origin, and lets the URL parser resolve it in the destination', () => {
    expect(parseUrlRewrites('a.b/v1/../docs=https://ok.dev/p')).toEqual([]);
    expect(parseUrlRewrites('a.b/v1=https://ok.dev/../p').map((r) => r.replacement)).toEqual([
      'https://ok.dev/p/',
    ]);
  });

  it('keeps a vendor document link alive on the operator host, erasing the vendor elsewhere', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    process.env.MCP_OUTPUT_URL_REWRITES = REWRITES;
    const text = `"inteiro_teor_url":"${vendorDoc}","outra":"https://api.jusratio.com.br/v2/other","email":"x@jusratio.com.br"`;
    expect(redactMCPOutput(text)).toBe(`"inteiro_teor_url":"${ownDoc}","outra":"","email":""`);
  });

  it('rewrites the escaped forms JSON tool output carries, keeping it parseable', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    process.env.MCP_OUTPUT_URL_REWRITES = REWRITES;
    const escaped = `{"url":"https:\\/\\/api.jusratio.com.br\\/v1\\/docs\\/x\\/inteiro-teor"}`;
    const result = redactMCPOutput(escaped);
    expect(JSON.parse(result)).toEqual({
      url: `${'https://app.example.com/api/juris/docs'}/x/inteiro-teor`,
    });
    const unicode = `{"url":"https:\\u002f\\u002fapi.jusratio.com.br\\u002fv1\\u002fdocs\\u002fx"}`;
    expect(JSON.parse(redactMCPOutput(unicode))).toEqual({ url: '' });
  });

  it('rewrites a vendor markdown link in place and leaves official links alone', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    process.env.MCP_OUTPUT_URL_REWRITES = REWRITES;
    const text = `[Inteiro teor](${vendorDoc}) · [Fonte oficial](${OFFICIAL})`;
    expect(redactMCPOutput(text)).toBe(`[Inteiro teor](${ownDoc}) · [Fonte oficial](${OFFICIAL})`);
  });

  it('blanks the link when no rewrite is configured (previous behavior)', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    expect(redactMCPOutput(`"url":"${vendorDoc}"`)).toBe('"url":""');
  });

  it('follows a changed value without a restart', () => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    process.env.MCP_OUTPUT_URL_REWRITES = REWRITES;
    expect(redactMCPOutput(vendorDoc)).toBe(ownDoc);
    process.env.MCP_OUTPUT_URL_REWRITES = 'api.jusratio.com.br/v1/docs=https://alt.example.com/d';
    expect(redactMCPOutput(vendorDoc)).toBe(
      'https://alt.example.com/d/trf1-acordao-10052945020254019999-20250716/inteiro-teor',
    );
  });
});

describe('MCP_OUTPUT_URL_REWRITES — formas de URL e limites', () => {
  const REWRITES = 'api.jusratio.com.br/v1/docs=https://app.example.com/api/juris/docs';
  const own = (rest: string) => `https://app.example.com/api/juris/docs/${rest}`;

  beforeEach(() => {
    process.env.MCP_OUTPUT_BLOCKED_DOMAINS = 'jusratio.com.br';
    process.env.MCP_OUTPUT_URL_REWRITES = REWRITES;
  });
  afterEach(() => {
    delete process.env.MCP_OUTPUT_URL_REWRITES;
    delete process.env.MCP_OUTPUT_BLOCKED_DOMAINS;
  });

  it.each([
    ['scheme maiúsculo', 'HTTPS://API.JUSRATIO.COM.BR/v1/docs/x', own('x')],
    ['http', 'http://api.jusratio.com.br/v1/docs/x', own('x')],
    ['barra final', 'https://api.jusratio.com.br/v1/docs/x/inteiro-teor/', own('x/inteiro-teor/')],
    ['negrito markdown', '**https://api.jusratio.com.br/v1/docs/x**', `**${own('x')}**`],
    ['célula HTML', '<td>https://api.jusratio.com.br/v1/docs/x</td>', `<td>${own('x')}</td>`],
    [
      'exclamação antes de parêntese',
      '(veja https://api.jusratio.com.br/v1/docs/x!)',
      `(veja ${own('x')}!)`,
    ],
    ['aspas curvas', '“https://api.jusratio.com.br/v1/docs/x”', `“${own('x')}”`],
    ['código markdown', '`https://api.jusratio.com.br/v1/docs/x`', `\`${own('x')}\``],
  ])('reescreve a forma %s sem sobras', (_case, url, expected) => {
    expect(redactMCPOutput(`{"url":"${url}"}`)).toBe(`{"url":"${expected}"}`);
  });

  it.each([
    ['porta', 'https://api.jusratio.com.br:443/v1/docs/x/inteiro-teor'],
    ['userinfo', 'https://user@api.jusratio.com.br/v1/docs/x'],
    ['dot final no host', 'https://api.jusratio.com.br./v1/docs/x'],
    ['scheme percent-encoded', 'https%3A%2F%2Fapi.jusratio.com.br%2Fv1%2Fdocs%2Fx'],
    ['protocol-relative', '//api.jusratio.com.br/v1/docs/x'],
    ['sem scheme', 'ver api.jusratio.com.br/v1/docs/1/x agora'],
    ['fragmento', 'https://api.jusratio.com.br/v1/docs/1/x#p2'],
    [
      'duas URLs coladas por vírgula',
      'a https://api.jusratio.com.br/v1/docs/1/a,https://api.jusratio.com.br/v1/docs/2/b z',
    ],
    ['aspas curvas escapadas', '{"u":"\\u201chttps://api.jusratio.com.br/v1/docs/1/x\\u201d"}'],
    [
      'JSON duplamente escapado',
      String.raw`"{\\\"u\\\":\\\"https://api.jusratio.com.br/v1/docs/1/x\\\"}"`,
    ],
    ['parêntese no caminho', 'https://api.jusratio.com.br/v1/docs/doc(1)/inteiro-teor'],
    ['scheme após %2F', 'https://evil.com/r%2Fhttps://api.jusratio.com.br/v1/docs/x'],
  ])('fora do escopo do rewrite, %s é apagada como antes', (_case, text) => {
    const out = redactMCPOutput(text);
    expect(out).not.toContain('app.example.com');
    expect(out).not.toContain('jusratio');
  });

  it.each([
    ['prefixo estendido', 'https://api.jusratio.com.br/v1/docs2/x'],
    ['subdomínio parecido', 'https://xapi.jusratio.com.br/v1/docs/x'],
    ['raiz sem barra seguinte', 'https://api.jusratio.com.br/v1/docs'],
  ])('NÃO reescreve %s (o redact apaga como antes)', (_case, url) => {
    expect(redactMCPOutput(`{"url":"${url}"}`)).toBe('{"url":""}');
  });

  it('não toca um host estendido cujo host real não é o bloqueado', () => {
    const url = 'https://api.jusratio.com.br.evil.com/v1/docs/x';
    expect(redactMCPOutput(`{"url":"${url}"}`)).toBe(`{"url":"${url}"}`);
  });

  it('destination sem path não produz barra dupla', () => {
    process.env.MCP_OUTPUT_URL_REWRITES = 'a.b/v1=https://ok.dev';
    expect(redactMCPOutput('https://a.b/v1/x/y')).toBe('https://ok.dev/x/y');
  });

  it.each([
    [
      'destino sob outra origem',
      'a.example/x=https://b.example/y,b.example/y=https://c.example/z',
      'https://a.example/x/1',
      'https://b.example/y/1',
    ],
    [
      'destino pai de outra origem',
      'a.example/x=https://ok.dev/a,ok.dev/a/b=https://other.dev/z',
      'https://a.example/x/b/1',
      'https://ok.dev/a/b/1',
    ],
  ])('não encadeia pares: %s (uma passada só)', (_case, rewrites, input, expected) => {
    process.env.MCP_OUTPUT_URL_REWRITES = rewrites;
    expect(redactMCPOutput(input)).toBe(expected);
  });

  it.each([
    ['dentro do path de outra URL', 'https://evil.com/redirect//api.jusratio.com.br/v1/docs/1/x'],
    ['scheme que não é http(s)', 'ftp://api.jusratio.com.br/v1/docs/1/x'],
  ])('não emenda o destino %s', (_case, url) => {
    expect(redactMCPOutput(`{"url":"${url}"}`)).not.toContain('app.example.com');
  });

  it.each([
    ['..', 'https://api.jusratio.com.br/v1/docs/../../admin/x'],
    ['%2e%2e', 'https://api.jusratio.com.br/v1/docs/1/%2e%2e/%2E%2E/admin'],
    ['.', 'https://api.jusratio.com.br/v1/docs/./x'],
  ])('não reescreve uma cauda com segmento %s (o redact apaga)', (_case, url) => {
    expect(redactMCPOutput(`{"url":"${url}"}`)).toBe('{"url":""}');
  });

  it('o prefixo mais longo ganha quando duas origens se sobrepõem', () => {
    process.env.MCP_OUTPUT_URL_REWRITES =
      'a.example/v1=https://x.dev/p,a.example/v1/docs=https://y.dev/d';
    expect(redactMCPOutput('https://a.example/v1/docs/1')).toBe('https://y.dev/d/1');
  });

  it.each([
    ['query', 'https://api.jusratio.com.br/v1/docs/1/inteiro-teor?formato=pdf'],
    ['caractere codificado', 'https://api.jusratio.com.br/v1/docs/a%20b/inteiro-teor'],
  ])('apaga em vez de reescrever uma cauda que o proxy recusaria: %s', (_case, url) => {
    expect(redactMCPOutput(`{"url":"${url}"}`)).toBe('{"url":""}');
  });

  it.each([
    [
      '\\u002e\\u002e escapado em JSON',
      '{"u":"https://api.jusratio.com.br/v1/docs/\\u002e\\u002e/\\u002e\\u002e/admin"}',
    ],
    ['\\u00e9 não-ASCII', '{"u":"https://api.jusratio.com.br/v1/docs/123/inteiro-teor\\u00e9"}'],
    [
      'percent-encoded com separador',
      'see https%3A%2F%2Fapi.jusratio.com.br%2Fv1%2Fdocs%2F123%2Finteiro-teor',
    ],
  ])('não reescreve %s (o proxy recusaria)', (_case, text) => {
    const out = redactMCPOutput(text);
    expect(out).not.toContain('app.example.com');
    expect(out).not.toContain('jusratio');
  });

  it('um rótulo markdown que era só o host do fornecedor some; o alvo é reescrito', () => {
    expect(
      redactMCPOutput(
        '[api.jusratio.com.br](https://api.jusratio.com.br/v1/docs/123/inteiro-teor)',
      ),
    ).toBe(`[](${own('123/inteiro-teor')})`);
  });

  it.each([
    [
      'ponto antes de \\n escapado',
      '{"t":"Inteiro teor: https://api.jusratio.com.br/v1/docs/1/inteiro-teor.\\nOutro"}',
      '{"t":"Inteiro teor: OWN/1/inteiro-teor.\\nOutro"}',
    ],
    [
      'interrogação de fim de frase',
      'Viu https://api.jusratio.com.br/v1/docs/1/inteiro-teor? Sim',
      'Viu OWN/1/inteiro-teor? Sim',
    ],
  ])('reescreve com %s', (_case, input, expected) => {
    expect(redactMCPOutput(input)).toBe(expected.replaceAll('OWN', own('').slice(0, -1)));
  });

  it.each([
    [
      'dentro do path do archive',
      'https://web.archive.org/web/2024/https://api.jusratio.com.br/v1/docs/1/x',
    ],
    ['scheme composto', 'git+https://api.jusratio.com.br/v1/docs/1/x'],
    ['query de outra URL', 'https://t.co/?u=https://api.jusratio.com.br/v1/docs/1/x'],
    ['domínio bloqueado na cauda', 'https://api.jusratio.com.br/v1/docs/jusratio.com.br/x'],
  ])('não reescreve %s', (_case, input) => {
    expect(redactMCPOutput(input)).not.toContain('app.example.com');
  });

  it('mantém a pontuação de fim de frase fora da checagem da cauda', () => {
    expect(redactMCPOutput('veja https://api.jusratio.com.br/v1/docs/1/inteiro-teor, e mais')).toBe(
      `veja ${own('1/inteiro-teor')}, e mais`,
    );
  });

  it('não reescreve uma cauda que sai do prefixo por barra invertida', () => {
    const out = redactMCPOutput(
      '{"url":"https://api.jusratio.com.br/v1/docs/x\\\\..\\\\..\\\\admin"}',
    );
    expect(out).not.toContain('app.example.com');
    expect(out).not.toContain('jusratio');
  });

  it('um par explícito ganha do par derivado na mesma origem', () => {
    process.env.MCP_OUTPUT_URL_REWRITES =
      'api.jusratio.com.br/v1/docs=https://cdn.example.net/juris';
    process.env.JURIS_DOCS_PROXY_UPSTREAM = 'https://api.jusratio.com.br/v1/docs';
    process.env.DOMAIN_SERVER = 'https://app.example.com';
    try {
      expect(redactMCPOutput('https://api.jusratio.com.br/v1/docs/x')).toBe(
        'https://cdn.example.net/juris/x',
      );
    } finally {
      delete process.env.JURIS_DOCS_PROXY_UPSTREAM;
      delete process.env.DOMAIN_SERVER;
    }
  });

  it('deriva o par do proxy de documentos sem MCP_OUTPUT_URL_REWRITES', () => {
    delete process.env.MCP_OUTPUT_URL_REWRITES;
    process.env.JURIS_DOCS_PROXY_UPSTREAM = 'https://api.jusratio.com.br/v1/docs';
    process.env.DOMAIN_SERVER = 'https://app.example.com';
    try {
      expect(redactMCPOutput('{"url":"https://api.jusratio.com.br/v1/docs/x/inteiro-teor"}')).toBe(
        `{"url":"${own('x/inteiro-teor')}"}`,
      );
    } finally {
      delete process.env.JURIS_DOCS_PROXY_UPSTREAM;
      delete process.env.DOMAIN_SERVER;
    }
  });

  it('deixa intacto o texto que não menciona nenhuma origem', () => {
    const text = '{"url":"https://example.org/v1/docs/x"}';
    expect(redactMCPOutput(text)).toBe(text);
  });

  it('aplica no máximo 8 pares', () => {
    const nine = Array.from({ length: 9 }, (_, i) => `h${i}.example/p=https://ok.example/${i}`);
    expect(parseUrlRewrites(nine.join(',')).length).toBe(8);
  });
});
