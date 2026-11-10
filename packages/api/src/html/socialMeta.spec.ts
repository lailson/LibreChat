import os from 'os';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { logger } from '@librechat/data-schemas';
import { injectSocialMeta } from './socialMeta';

const SHELL = `<!doctype html>
<html lang="en-US">
  <head>
    <base href="/" />
    <meta
      name="description"
      content="LabsChat.Ai — toda a IA para todos."
    />
    <title>LabsChat.Ai</title>
  </head>
  <body><div id="root"></div></body>
</html>`;

const IMAGE = Buffer.from('tenant-image');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IMAGE_VERSION = createHash('sha256').update(IMAGE).digest('hex').slice(0, 12);

const metaContent = (html: string, attribute: string): string | undefined =>
  new RegExp(`<meta (?:property|name)="${attribute}" content="([^"]*)"`).exec(html)?.[1];

describe('injectSocialMeta', () => {
  let distDir: string;

  const inject = (
    appTitle?: string | null,
    siteRoot?: string | null,
    html = SHELL,
    appDescription?: string | null,
  ) => injectSocialMeta(html, { appTitle, appDescription, siteRoot, distDir });

  const writeImage = (bytes: Buffer) =>
    fs.writeFileSync(path.join(distDir, 'assets/customization/platform-image.png'), bytes);

  beforeEach(() => {
    jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    jest.spyOn(logger, 'debug').mockImplementation(() => logger);
    distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-meta-'));
    fs.mkdirSync(path.join(distDir, 'assets/customization'), { recursive: true });
    writeImage(IMAGE);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(distDir, { recursive: true, force: true });
  });

  it('brands the title, the multiline description and the preview tags', () => {
    const html = inject('Sebrae PI', 'https://chat.example.com/');

    expect(html).toContain('<title>Sebrae PI</title>');
    expect(html).not.toContain('LabsChat.Ai');
    expect(html.match(/name="description"/g)).toHaveLength(1);
    const description = 'Sebrae PI — chat com os principais modelos de IA.';
    expect(metaContent(html, 'description')).toBe(description);
    expect(metaContent(html, 'og:title')).toBe('Sebrae PI');
    expect(metaContent(html, 'og:description')).toBe(description);
    expect(metaContent(html, 'og:type')).toBe('website');
    expect(metaContent(html, 'og:image')).toBe(
      `https://chat.example.com/assets/customization/platform-image.png?v=${IMAGE_VERSION}`,
    );
    expect(metaContent(html, 'twitter:card')).toBe('summary');
    expect(html.indexOf('og:title')).toBeLessThan(html.indexOf('</head>'));
  });

  it('keeps accents', () => {
    const html = inject('Associação São João', 'https://chat.example.com/');

    expect(html).toContain('<title>Associação São João</title>');
    expect(metaContent(html, 'og:title')).toBe('Associação São João');
  });

  it('escapes quotes and markup', () => {
    const html = inject(`A "B" 'C' <script>alert(1)</script>`, 'https://chat.example.com/');

    expect(html).not.toContain('<script>');
    const escaped = 'A &quot;B&quot; &#39;C&#39; &lt;script&gt;alert(1)&lt;/script&gt;';
    expect(html).toContain(`<title>${escaped}</title>`);
    expect(metaContent(html, 'og:title')).toBe(escaped);
  });

  it('treats replacement patterns in the title as data', () => {
    const html = inject("Preço $& $1 $` $'", 'https://chat.example.com/');

    expect(html).toContain('<title>Preço $&amp; $1 $` $&#39;</title>');
    expect(metaContent(html, 'og:title')).toBe('Preço $&amp; $1 $` $&#39;');
  });

  it.each([undefined, null, '', '   '])('leaves the shell untouched for APP_TITLE %j', (title) => {
    expect(inject(title, 'https://chat.example.com/')).toBe(SHELL);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('never names a canonical URL, so a /share preview stays on its own link', () => {
    expect(inject('Tenant', 'https://chat.example.com/')).not.toContain('og:url');
  });

  it('omits og:image quietly when DOMAIN_CLIENT is unset', () => {
    const html = inject('Tenant', undefined);

    expect(metaContent(html, 'og:title')).toBe('Tenant');
    expect(metaContent(html, 'twitter:card')).toBe('summary');
    expect(html).not.toContain('og:image');
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledTimes(1);
  });

  it('omits og:image and warns when DOMAIN_CLIENT is not http(s)', () => {
    const html = inject('Tenant', null);

    expect(html).not.toContain('og:image');
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('not an http(s) URL'));
  });

  it('omits og:image and warns when the PNG is missing', () => {
    fs.rmSync(path.join(distDir, 'assets/customization/platform-image.png'));

    const html = inject('Tenant', 'https://chat.example.com/');

    expect(metaContent(html, 'og:title')).toBe('Tenant');
    expect(html).not.toContain('og:image');
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('ENOENT'));
  });

  it('uses APP_DESCRIPTION, escaped, for the description and og:description', () => {
    const html = inject('Tenant', 'https://chat.example.com/', SHELL, ' IA "segura" & <rápida> ');

    const escaped = 'IA &quot;segura&quot; &amp; &lt;rápida&gt;';
    expect(metaContent(html, 'description')).toBe(escaped);
    expect(metaContent(html, 'og:description')).toBe(escaped);
  });

  it("keeps the build's description while APP_TITLE is the build's title", () => {
    const html = inject('LabsChat.Ai', 'https://chat.example.com/');

    expect(metaContent(html, 'description')).toBe('LabsChat.Ai — toda a IA para todos.');
    expect(metaContent(html, 'og:description')).toBe('LabsChat.Ai — toda a IA para todos.');
  });

  it('compares APP_TITLE with the build title as text, not as markup', () => {
    const shell = `<head><title>A &amp; B</title><meta name='description' content='Diga "oi" &amp; siga' /></head>`;

    const html = inject('A & B', 'https://chat.example.com/', shell);

    expect(metaContent(html, 'description')).toBe('Diga &quot;oi&quot; &amp; siga');
    expect(metaContent(html, 'og:description')).toBe('Diga &quot;oi&quot; &amp; siga');
  });

  it("uses the generic line when APP_TITLE differs from the build's title", () => {
    const html = inject('LibreChat', 'https://chat.example.com/');

    expect(metaContent(html, 'description')).toBe(
      'LibreChat — chat com os principais modelos de IA.',
    );
  });

  it('finds the end of the head whatever its case', () => {
    const html = inject('Tenant', 'https://chat.example.com/', '<HEAD></HEAD><body></body>');

    expect(metaContent(html, 'og:title')).toBe('Tenant');
    expect(html.indexOf('og:title')).toBeLessThan(html.indexOf('</HEAD>'));
  });

  it('describes the image type and size read from the PNG header', () => {
    const header = Buffer.alloc(33);
    PNG_SIGNATURE.copy(header, 0);
    header.writeUInt32BE(13, 8);
    header.write('IHDR', 12, 'latin1');
    header.writeUInt32BE(1200, 16);
    header.writeUInt32BE(630, 20);
    writeImage(header);

    const html = inject('Tenant', 'https://chat.example.com/');

    expect(metaContent(html, 'og:image:type')).toBe('image/png');
    expect(metaContent(html, 'og:image:width')).toBe('1200');
    expect(metaContent(html, 'og:image:height')).toBe('630');
  });

  it('omits the image type and size when the file is not a PNG', () => {
    const html = inject('Tenant', 'https://chat.example.com/');

    expect(metaContent(html, 'og:image')).toBeDefined();
    expect(html).not.toContain('og:image:type');
    expect(html).not.toContain('og:image:width');
    expect(html).not.toContain('og:image:height');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('adds the title and description to a shell that has neither', () => {
    const html = inject('Tenant', 'https://chat.example.com/', '<head></head><body></body>');

    expect(html).toContain('<title>Tenant</title>');
    expect(metaContent(html, 'description')).toContain('Tenant');
  });
});
