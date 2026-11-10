import os from 'os';
import fs from 'fs';
import path from 'path';
import { logger } from '@librechat/data-schemas';
import type { IndexShellSource } from './shell';
import { buildIndexShell } from './shell';

const SHELL = `<!doctype html>
<html lang="en-US">
  <head>
    <base href="/" />
    <title>LabsChat.Ai</title>
  </head>
  <body><div id="root"></div></body>
</html>`;

const metaContent = (html: string, attribute: string): string | undefined =>
  new RegExp(`<meta (?:property|name)="${attribute}" content="([^"]*)"`).exec(html)?.[1];

describe('buildIndexShell', () => {
  let distDir: string;

  const build = (
    env: IndexShellSource['env'],
    interfaceConfig?: IndexShellSource['interfaceConfig'],
  ) => buildIndexShell(SHELL, { env, interfaceConfig, distDir });

  beforeEach(() => {
    jest.spyOn(logger, 'info').mockImplementation(() => logger);
    jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    jest.spyOn(logger, 'debug').mockImplementation(() => logger);
    distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'index-shell-'));
    fs.mkdirSync(path.join(distDir, 'assets/customization'), { recursive: true });
    fs.writeFileSync(path.join(distDir, 'assets/customization/platform-image.png'), 'image');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(distDir, { recursive: true, force: true });
  });

  it('keeps the root base href and brands nothing without DOMAIN_CLIENT or APP_TITLE', () => {
    const html = build({});

    expect(html).toContain('<base href="/" />');
    expect(html).toContain('<title>LabsChat.Ai</title>');
    expect(html).not.toContain('og:title');
    expect(html).toContain('"hasConfiguredFooter":false');
  });

  it('answers the configured footer from CUSTOM_FOOTER or the interface config', () => {
    expect(build({ CUSTOM_FOOTER: 'Footer' })).toContain('"hasConfiguredFooter":true');
    expect(build({}, { privacyPolicy: { externalUrl: 'https://example.com/privacy' } })).toContain(
      '"hasConfiguredFooter":true',
    );
  });

  it.each([
    ['https://example.com/chat', '/chat/', 'https://example.com/chat/'],
    ['https://example.com/chat/', '/chat/', 'https://example.com/chat/'],
    ['https://example.com/chat?x=1#y', '/chat/', 'https://example.com/chat/'],
    ['https://example.com', '/', 'https://example.com/'],
  ])('derives the base href and the preview root from %s', (domainClient, base, root) => {
    const html = build({ DOMAIN_CLIENT: domainClient, APP_TITLE: 'Tenant' });

    expect(html).toContain(`<base href="${base}" />`);
    expect(metaContent(html, 'og:image')).toMatch(
      new RegExp(`^${root}assets/customization/platform-image\\.png\\?v=[a-f0-9]{12}$`),
    );
  });

  it.each([undefined, ''])(
    'omits og:image without a warning for DOMAIN_CLIENT %j',
    (domainClient) => {
      const html = build({ DOMAIN_CLIENT: domainClient, APP_TITLE: 'Tenant' });

      expect(metaContent(html, 'og:title')).toBe('Tenant');
      expect(html).not.toContain('og:image');
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  it('omits og:image and warns for a DOMAIN_CLIENT that is not http(s)', () => {
    const html = build({ DOMAIN_CLIENT: 'ftp://chat.example.com', APP_TITLE: 'Tenant' });

    expect(metaContent(html, 'og:title')).toBe('Tenant');
    expect(html).not.toContain('og:image');
    expect(html).toContain('<base href="/" />');
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('keeps the root base href for a DOMAIN_CLIENT without a scheme', () => {
    const html = build({ DOMAIN_CLIENT: 'localhost:3080' });

    expect(html).toContain('<base href="/" />');
    expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('base href'));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('keeping the base href'));
  });

  it('throws on a DOMAIN_CLIENT that is not a URL, as boot always has', () => {
    expect(() => build({ DOMAIN_CLIENT: 'chat.example.com' })).toThrow();
  });

  it('passes APP_DESCRIPTION through to the preview', () => {
    const html = build({ APP_TITLE: 'Tenant', APP_DESCRIPTION: 'Chat do Tenant' });

    expect(metaContent(html, 'og:description')).toBe('Chat do Tenant');
  });
});
