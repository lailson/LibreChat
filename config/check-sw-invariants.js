#!/usr/bin/env node

/**
 * Invariantes do service worker construído.
 *
 * Existe por causa de 12/09/2026: `index.html` estava em `workbox.globIgnores`
 * e `navigateFallback` não era definido, então o vite-plugin-pwa assumia o
 * default `'index.html'` e emitia
 *
 *     registerRoute(new NavigationRoute(createHandlerBoundToURL("index.html")))
 *
 * para uma URL que o precache não continha. `createHandlerBoundToURL` LANÇA
 * nesse caso: o sw.js falhava ao ser avaliado, nunca instalava, e o service
 * worker ANTIGO seguia controlando a página através de qualquer número de
 * deploys. Nada acusava — nem o servidor, nem a sonda, nem o browser-smoke,
 * porque o erro nasce dentro do worker e não emite `pageerror` na página.
 *
 * A invariante NÃO é "index.html no precache": ele fica fora de propósito, por
 * ser servido no-cache para que os `?v=` de pwa-bust-cache.js valham na hora.
 * A invariante é a coerência entre as duas listas — toda URL passada a
 * createHandlerBoundToURL tem de estar no precache.
 *
 * Genérico por desenho: pega a classe, não o caso de 12/09.
 *
 * `check(distDir)` devolve a lista de problemas (vazia = são). `run(distDir)`
 * é a entrada de CLI e sai com 1 se houver qualquer um.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_DIST_DIR = path.resolve(__dirname, '..', 'client', 'dist');

// Os dois formatos que o build emite: minificado (`{url:"x",revision:null}`,
// o de produção) e expandido (`{ "url": "x", "revision": null }`, o do build
// local). Casar só o primeiro dava precache vazio no segundo — um falso
// negativo que reprovava um artefato são.
const PRECACHE_URL_PATTERN = /[{,]\s*"?url"?\s*:\s*"([^"]+)"\s*,\s*"?revision"?\s*:/g;
const BOUND_URL_PATTERN = /createHandlerBoundToURL\(\s*"([^"]+)"\s*\)/g;

const log = (msg) => console.log(`[sw-invariants] ${msg}`);

function matchAll(source, pattern) {
  const out = [];
  let m;
  pattern.lastIndex = 0;
  while ((m = pattern.exec(source)) !== null) {
    out.push(m[1]);
  }
  return out;
}

/**
 * @param {string} distDir diretório do build do client
 * @returns {string[]} problemas encontrados; vazio significa são
 */
function check(distDir = DEFAULT_DIST_DIR) {
  const swPath = path.join(distDir, 'sw.js');
  if (!fs.existsSync(swPath)) {
    return [`sw.js não encontrado em ${distDir} — o build do PWA não rodou?`];
  }

  const sw = fs.readFileSync(swPath, 'utf8');
  const precached = new Set(matchAll(sw, PRECACHE_URL_PATTERN));
  const bound = matchAll(sw, BOUND_URL_PATTERN);

  // Acumula em vez de sair no primeiro: um precache vazio E uma rota órfã é a
  // combinação que mais confunde quem lê o log, porque a causa acionável é a
  // segunda. Sair cedo fechava o CI dizendo "build incompleto" e engolia o
  // nome da URL que sabe explicar o defeito.
  const problemas = [];

  if (precached.size === 0) {
    problemas.push('sw.js não tem nenhuma entrada de precache — build incompleto');
  }

  for (const url of bound) {
    if (!precached.has(url)) {
      problemas.push(
        `createHandlerBoundToURL("${url}") aponta uma URL que não está no ` +
          `precache: o sw.js vai lançar ao ser avaliado e o service worker ` +
          `antigo nunca será substituído. Defina navigateFallback (null para ` +
          `desligar) em client/vite.config.ts, ou tire "${url}" do globIgnores.`,
      );
    }
  }

  // 17/10/2026: assets de customização são POR TENANT (overlay de volume por
  // caixa), mas o precache nasce do set DEFAULT do build — qualquer entrada
  // sob assets/customization/ pinta a revisão do default para TODA a frota.
  // O tenant que não serve um dos arquivos toma 404 no install do workbox: o
  // SW vai redundant e o gate de deploy cai com "service worker não
  // registrou" (grupo-ativa, primeira promoção da 0.7.4). O globIgnores cobre
  // os globs; ESTA invariante cobre os caminhos que ele não filtra —
  // includeManifestIcons, includeAssets e additionalManifestEntries do
  // vite-plugin-pwa reintroduzem entradas sem tocar em glob algum.
  for (const url of precached) {
    if (url.replace(/^\//, '').startsWith('assets/customization/')) {
      problemas.push(
        `precache contém "${url}": asset de customização é por tenant e não ` +
          `pode ser pinado por um sw.js compartilhado com a frota — o tenant ` +
          `que não o serve tem o install morto em 404 (17/10/2026). Retire-o ` +
          `em client/vite.config.ts (globPatterns/includeAssets/` +
          `includeManifestIcons).`,
      );
    }
  }

  // Guarda contra o próprio sensor virar verde-por-vacuidade — o defeito que
  // ele existe para pegar, aplicado a ele mesmo.
  //
  // `BOUND_URL_PATTERN` casa o identificador literal `createHandlerBoundToURL`,
  // e isso só sobrevive ao terser porque o runtime do workbox é importado
  // (`inlineWorkboxRuntime: false`, o default): a chamada sai como
  // `e.createHandlerBoundToURL(…)`, nome de propriedade, que o mangle não toca.
  // Ligar `inlineWorkboxRuntime: true` — otimização comum, poupa um request —
  // transforma o import em binding local, o terser o renomeia para `e(…)`, e o
  // sensor passaria a encontrar ZERO URLs ligadas e aprovar qualquer coisa.
  //
  // Uma `NavigationRoute` sem nenhuma URL reconhecida é a assinatura exata
  // disso: há rota de navegação e o sensor não sabe dizer para onde aponta.
  if (/NavigationRoute/.test(sw) && bound.length === 0) {
    problemas.push(
      'sw.js tem NavigationRoute mas nenhuma createHandlerBoundToURL ' +
        'reconhecível: o sensor não consegue dizer para onde a rota aponta e ' +
        'aprovaria vazio. Causa provável: `inlineWorkboxRuntime: true` fez o ' +
        'terser manglar a chamada. Ajuste BOUND_URL_PATTERN antes de confiar ' +
        'neste verde.',
    );
  }

  return problemas;
}

function run(distDir = DEFAULT_DIST_DIR) {
  const problemas = check(distDir);
  for (const p of problemas) {
    console.error(`[sw-invariants] FALHA: ${p}`);
  }
  if (problemas.length > 0) {
    process.exitCode = 1;
    return problemas;
  }
  log(`ok — nenhuma NavigationRoute órfã em ${path.join(distDir, 'sw.js')}`);
  return problemas;
}

module.exports = { check, run, DEFAULT_DIST_DIR };

if (require.main === module) {
  run(process.argv[2] ? path.resolve(process.argv[2]) : undefined);
}
