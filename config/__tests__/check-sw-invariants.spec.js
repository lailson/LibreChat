const fs = require('fs');
const os = require('os');
const path = require('path');

const { check } = require('../check-sw-invariants.js');

/**
 * Um sw.js com as duas listas que importam. O build emite dois formatos — o de
 * produção é minificado, o local vem expandido — e o verificador tem de ler os
 * dois; `minified: false` cobre o segundo.
 */
function writeSw(distDir, { precached = [], bound = [], minified = true } = {}) {
  fs.mkdirSync(distDir, { recursive: true });
  const entries = minified
    ? precached.map((u) => `{url:"${u}",revision:null}`).join(',')
    : precached.map((u) => `{\n    "url": "${u}",\n    "revision": null\n  }`).join(', ');
  const routes = bound
    .map((u) => `s.registerRoute(new s.NavigationRoute(s.createHandlerBoundToURL("${u}"),{}))`)
    .join(';');
  fs.writeFileSync(
    path.join(distDir, 'sw.js'),
    `define(["./workbox-abc"],(function(s){"use strict";` +
      `self.skipWaiting(),s.clientsClaim(),s.precacheAndRoute([${entries}],{}),` +
      `s.cleanupOutdatedCaches(),${routes}}));`,
  );
}

describe('check-sw-invariants', () => {
  let dist;

  beforeEach(() => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-inv-'));
  });

  afterEach(() => {
    fs.rmSync(dist, { recursive: true, force: true });
  });

  it('aceita um sw.js sem NavigationRoute alguma (navigateFallback: null)', () => {
    writeSw(dist, { precached: ['assets/index.abc.js', 'manifest.webmanifest'], bound: [] });
    expect(check(dist)).toEqual([]);
  });

  it('aceita quando a URL ligada está no precache', () => {
    writeSw(dist, { precached: ['index.html', 'assets/index.abc.js'], bound: ['index.html'] });
    expect(check(dist)).toEqual([]);
  });

  // A regressão de 12/09/2026: index.html em globIgnores + navigateFallback
  // default. O sw.js lança ao ser avaliado e o SW antigo nunca sai do ar.
  it('reprova createHandlerBoundToURL para URL fora do precache', () => {
    writeSw(dist, { precached: ['assets/index.abc.js'], bound: ['index.html'] });
    const problemas = check(dist);
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toContain('index.html');
    expect(problemas[0]).toContain('não está no precache');
  });

  it('nomeia cada URL órfã quando há mais de uma', () => {
    writeSw(dist, { precached: ['a.js'], bound: ['index.html', 'offline.html'] });
    expect(check(dist)).toHaveLength(2);
  });

  // O build local emite o sw.js expandido; o de produção, minificado. Ler só
  // um dos formatos dava "precache vazio" num artefato são.
  it('lê o precache no formato expandido do build local', () => {
    writeSw(dist, {
      precached: ['assets/index.abc.js', 'manifest.webmanifest'],
      bound: [],
      minified: false,
    });
    expect(check(dist)).toEqual([]);
  });

  it('reprova URL órfã também no formato expandido', () => {
    writeSw(dist, { precached: ['a.js'], bound: ['index.html'], minified: false });
    expect(check(dist)).toHaveLength(1);
  });

  it('reprova um sw.js sem entradas de precache', () => {
    writeSw(dist, { precached: [], bound: [] });
    expect(check(dist)[0]).toContain('nenhuma entrada de precache');
  });

  // Precache vazio E rota órfã: a causa acionável é a segunda, e sair no
  // primeiro problema engolia o nome da URL que sabe explicar o defeito.
  it('nomeia a URL órfã mesmo com o precache vazio', () => {
    writeSw(dist, { precached: [], bound: ['index.html'] });
    const problemas = check(dist);
    expect(problemas).toHaveLength(2);
    expect(problemas.join('\n')).toContain('nenhuma entrada de precache');
    expect(problemas.join('\n')).toContain('createHandlerBoundToURL("index.html")');
  });

  // O sensor casa o identificador literal `createHandlerBoundToURL`, que só
  // sobrevive ao terser porque o runtime do workbox é importado. Ligar
  // `inlineWorkboxRuntime: true` o tornaria um binding local, manglado — e o
  // sensor aprovaria vazio exatamente o artefato que existe para guardar.
  it('reprova NavigationRoute sem nenhuma URL reconhecível', () => {
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(
      path.join(dist, 'sw.js'),
      'define(["./wb"],(function(s){s.precacheAndRoute([{url:"a.js",revision:null}],{}),' +
        's.registerRoute(new s.NavigationRoute(e("index.html"),{}))}));',
    );
    const problemas = check(dist);
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toContain('nenhuma createHandlerBoundToURL reconhecível');
  });

  it('não reclama de NavigationRoute quando a URL é reconhecida', () => {
    writeSw(dist, { precached: ['index.html', 'a.js'], bound: ['index.html'] });
    expect(check(dist)).toEqual([]);
  });

  // 17/10/2026: o tenant sem um asset do set default toma 404 no install e o
  // SW morre — asset por tenant não entra no precache da frota.
  it('reprova entrada de customização no precache', () => {
    writeSw(dist, {
      precached: ['assets/index.abc.js', 'assets/customization/favicon-96x96.png'],
    });
    const problemas = check(dist);
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toContain('assets/customization/favicon-96x96.png');
    expect(problemas[0]).toContain('por tenant');
  });

  it('reprova customização com barra inicial e no formato expandido', () => {
    writeSw(dist, {
      precached: ['/assets/customization/maskable-icon.png'],
      minified: false,
    });
    const problemas = check(dist);
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toContain('maskable-icon.png');
  });

  it('não confunde assets fora de customização', () => {
    writeSw(dist, { precached: ['assets/index.abc.js', 'assets/locale-pt.js'] });
    expect(check(dist)).toEqual([]);
  });

  it('reprova quando o sw.js não existe', () => {
    expect(check(dist)[0]).toContain('não encontrado');
  });
});
