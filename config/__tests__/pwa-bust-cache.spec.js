const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const pwa = require('../pwa-bust-cache.js');

const V = '[a-f0-9]{12}';

function writeFixture(distDir, opts = {}) {
  const {
    icons = true,
    themeCss = true,
    indexHtml = true,
    manifest = true,
    sw = true,
    manifestIcons,
  } = opts;
  const iconDir = path.join(distDir, 'assets', 'customization');
  fs.mkdirSync(iconDir, { recursive: true });

  if (icons) {
    fs.writeFileSync(path.join(iconDir, 'favicon.ico'), 'ICO-BYTES');
    fs.writeFileSync(path.join(iconDir, 'favicon-16x16.png'), 'PNG16');
    fs.writeFileSync(path.join(iconDir, 'favicon-32x32.png'), 'PNG32');
    fs.writeFileSync(path.join(iconDir, 'apple-touch-icon-180x180.png'), 'PNG180');
    fs.writeFileSync(path.join(iconDir, 'icon-192x192.png'), 'PNG192');
  }
  if (themeCss) {
    fs.writeFileSync(path.join(iconDir, 'theme.css'), 'html:root{--x:1}');
  }
  if (manifest) {
    const m = {
      name: 'LabsChat',
      icons: manifestIcons ?? [
        { src: 'assets/customization/icon-192x192.png', sizes: '192x192', type: 'image/png' },
      ],
    };
    fs.writeFileSync(path.join(distDir, 'manifest.webmanifest'), JSON.stringify(m));
  }
  if (sw) {
    fs.writeFileSync(
      path.join(distDir, 'sw.js'),
      'self.__WB_MANIFEST=[{url:"manifest.webmanifest",revision:"deadbeef"},{url:"index.html",revision:null}];',
    );
  }
  if (indexHtml) {
    fs.writeFileSync(
      path.join(distDir, 'index.html'),
      [
        '<link rel="shortcut icon" href="/assets/customization/favicon.ico" />',
        '<link rel="icon" href="/assets/customization/favicon-32x32.png" />',
        '<link rel="apple-touch-icon" href="/assets/customization/apple-touch-icon-180x180.png" />',
        '<link rel="stylesheet" href="/assets/customization/theme.css" />',
        '',
      ].join('\n'),
    );
  }
}

function read(distDir, rel) {
  return fs.readFileSync(path.join(distDir, rel), 'utf8');
}

function snapshot(distDir) {
  return {
    manifest: read(distDir, 'manifest.webmanifest'),
    sw: read(distDir, 'sw.js'),
    index: read(distDir, 'index.html'),
  };
}

describe('pwa-bust-cache', () => {
  let distDir;

  beforeEach(() => {
    distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-'));
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    fs.rmSync(distDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  test('versions manifest icons and bumps the sw revision to match', () => {
    writeFixture(distDir);
    pwa.run(distDir);

    const manifestRaw = read(distDir, 'manifest.webmanifest');
    const manifest = JSON.parse(manifestRaw);
    expect(manifest.icons[0].src).toMatch(
      new RegExp(`^assets/customization/icon-192x192\\.png\\?v=${V}$`),
    );

    const sw = read(distDir, 'sw.js');
    const expectedRev = crypto.createHash('md5').update(manifestRaw).digest('hex');
    expect(sw).toContain(`{url:"manifest.webmanifest",revision:"${expectedRev}"}`);
    expect(sw).not.toContain('deadbeef');
  });

  test('versions favicon links (shared icon hash) and theme.css link (own hash)', () => {
    writeFixture(distDir);
    pwa.run(distDir);
    const html = read(distDir, 'index.html');

    const icoV = html.match(new RegExp(`favicon\\.ico\\?v=(${V})`))[1];
    const png32V = html.match(new RegExp(`favicon-32x32\\.png\\?v=(${V})`))[1];
    const appleV = html.match(new RegExp(`apple-touch-icon-180x180\\.png\\?v=(${V})`))[1];
    const themeV = html.match(new RegExp(`theme\\.css\\?v=(${V})`))[1];

    expect(png32V).toBe(icoV);
    expect(appleV).toBe(icoV);
    expect(themeV).not.toBe(icoV); // theme uses its own file hash
  });

  test('is idempotent across repeated runs', () => {
    writeFixture(distDir);
    pwa.run(distDir);
    const first = snapshot(distDir);
    pwa.run(distDir);
    expect(snapshot(distDir)).toEqual(first);
  });

  test('skips manifest/sw when manifest has no icons, still versions index.html', () => {
    writeFixture(distDir, { manifestIcons: [] });
    pwa.run(distDir);

    expect(read(distDir, 'index.html')).toMatch(new RegExp(`theme\\.css\\?v=${V}`));
    expect(read(distDir, 'sw.js')).toContain('deadbeef'); // sw untouched
  });

  test('leaves theme.css link unversioned when the file is absent', () => {
    writeFixture(distDir, { themeCss: false });
    pwa.run(distDir);
    const html = read(distDir, 'index.html');

    expect(html).toMatch(new RegExp(`favicon\\.ico\\?v=${V}`));
    expect(html).toContain('href="/assets/customization/theme.css"');
    expect(html).not.toMatch(/theme\.css\?v=/);
  });

  test('no-ops without throwing on an empty dist', () => {
    expect(() => pwa.run(distDir)).not.toThrow();
  });

  test('patchServiceWorker stays correct on repeated calls (global-regex lastIndex)', () => {
    writeFixture(distDir);
    const p = pwa.paths(distDir);
    const first = pwa.patchServiceWorker(p.sw, 'BYTES');
    const second = pwa.patchServiceWorker(p.sw, 'BYTES');
    expect(first).toBeTruthy();
    expect(second).toBe(first);
  });
});
