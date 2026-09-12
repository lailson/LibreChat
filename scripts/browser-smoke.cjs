#!/usr/bin/env node
/*
 * Smoke de browser — o validador que faltava na cadeia de seis elos.
 *
 * A v0.4.2 passou por tsc-ausente, vite-que-transpila, cast-que-mente,
 * 2.385 testes, gate de release e sonda /readyz — e entregou tela branca.
 * Nenhum dos seis elos abre navegador. Este abre: carrega a SPA de verdade,
 * espera um marcador de DOM do app montado, e falha em QUALQUER pageerror
 * — a classe exata do TypeError que derrubou a árvore no mount.
 *
 * Uso: node scripts/browser-smoke.cjs [url]   (default: canário)
 * Saída: exit 0 = app montou sem erro; exit 1 = pageerror ou marcador
 * não apareceu no timeout. Faz parte do pós-deploy (via workflow
 * labschat-browser-smoke) e do soak (cron a cada 6h) — sonda de servidor
 * nunca substitui isto: /readyz ficava OK com a tela branca.
 */
const path = require('path');

const URL_ALVO = process.argv[2] || 'https://app.labschat.ai';
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 45000);
// Marcador de app montado: o root da SPA ganha conteúdo quando o React
// sobrevive ao mount. Se a árvore cair (error boundary inexistente), o div
// fica vazio e o marcador nunca aparece.
const SELETOR_MARCADOR = process.env.SMOKE_SELECTOR || '#root > *';

(async () => {
  let chromium;
  try {
    // runner de CI: npm i --no-save playwright-core na raiz resolve direto
    ({ chromium } = require('playwright-core'));
  } catch {
    // máquina de desenvolvimento: client/node_modules tem a versão cujos
    // browsers estão no cache local (a raiz pede build que não está)
    ({ chromium } = require(
      path.join(__dirname, '..', 'client', 'node_modules', 'playwright-core'),
    ));
  }
  // Cache local tem chromium-1228; o playwright-core resolvido pede 1194.
  // executablePath explícito — em runner de CI, npx playwright install cobre.
  const fs = require('fs');
  const os = require('os');
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  const explicit = process.env.SMOKE_CHROMIUM;
  let executable = explicit;
  if (!executable && fs.existsSync(cacheDir)) {
    const versoes = fs
      .readdirSync(cacheDir)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const v of versoes) {
      const cand = path.join(cacheDir, v, 'chrome-linux64', 'chrome');
      const cand2 = path.join(cacheDir, v, 'chrome-linux', 'chrome');
      if (fs.existsSync(cand)) {
        executable = cand;
        break;
      }
      if (fs.existsSync(cand2)) {
        executable = cand2;
        break;
      }
    }
  }
  const browser = await chromium.launch({
    headless: true,
    ...(executable ? { executablePath: executable } : {}),
  });
  const page = await browser.newPage();
  const erros = [];
  page.on('pageerror', (e) => erros.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && /uncaught|typeerror|cannot (read|destructure)/i.test(m.text())) {
      erros.push(`console.error: ${m.text().slice(0, 300)}`);
    }
  });

  try {
    await page.goto(URL_ALVO, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
    await page.waitForSelector(SELETOR_MARCADOR, { timeout: TIMEOUT_MS });
    // Chave de i18n CRUA no DOM = dicionário não carregou / chave apagada por
    // merge (0.8.6 substituiu os translation.json: usuário viu
    // "com_ui_greeting_whats_next" no lugar do texto). Pega a classe que nem
    // pageerror nem marcador-de-mount veem.
    await page.waitForTimeout(8000); // rodapé/menus lazy renderizam depois do mount
    const cruas = await page.evaluate(() => {
      // textContent, não innerText: chave em menu/rodapé oculto continua
      // bug — aparece no clique do usuário (foi assim que o dono viu)
      const m = document.body.textContent.match(/com_[a-z0-9_]{4,}/g);
      return m ? [...new Set(m)].slice(0, 10) : [];
    });
    if (cruas.length > 0) {
      erros.push(`chaves de i18n cruas na tela: ${cruas.join(', ')}`);
    }
  } catch (e) {
    erros.push(`app não montou em ${TIMEOUT_MS}ms — ${e.message.split('\n')[0]}`);
  } finally {
    await browser.close();
  }

  if (erros.length > 0) {
    for (const e of erros) {
      console.error(`SMOKE: ${e}`);
    }
    console.error(
      `browser-smoke: FALHOU contra ${URL_ALVO} — sonda de servidor não pega isto; a v0.4.2 passaria /readyz com tela branca`,
    );
    process.exit(1);
  }
  console.log(`browser-smoke: ${URL_ALVO} montou sem pageerror (marcador presente)`);
})().catch((e) => {
  console.error(`browser-smoke: erro de execução — ${e.message}`);
  process.exit(2);
});
