#!/usr/bin/env node
/*
 * Smoke de browser — o validador que faltava na cadeia de seis elos.
 *
 * A v0.4.2 passou por tsc-ausente, vite-que-transpila, cast-que-mente,
 * 2.385 testes, gate de release e sonda /readyz — e entregou tela branca.
 * Nenhum dos seis elos abre navegador. Este abre.
 *
 * Três passagens, e cada uma existe por um defeito que aconteceu aqui:
 *
 *   1. PÚBLICA, com service worker BLOQUEADO. Monta a SPA, falha em qualquer
 *      pageerror (o TypeError da 0.4.2) e em chave de i18n crua na tela (as
 *      757 traduções que o merge 0.8.6 apagou). O bloqueio do SW é
 *      deliberado: sem ele o teste herda cache de execução anterior e mede o
 *      artefato errado.
 *
 *   2. AUTENTICADA, só quando há SMOKE_USER/SMOKE_PASS. Login, nome do
 *      usuário visível no nav e 200 na chamada de conversas. É a metade que
 *      ninguém via: o relato de 12/09/2026 ("menu esquerdo sem conversas e
 *      sem o nome do usuário") não era alcançável pela tela pública, e
 *      nenhum sensor do fork passa da porta.
 *
 *   3. SERVICE WORKER, em contexto próprio com SW PERMITIDO. Verifica que ele
 *      registra, ativa e assume o controle. Nasceu de 12/09/2026: um defeito
 *      de `navigateFallback` fazia o `sw.js` lançar, e NADA acusava — o erro
 *      nasce dentro do worker, que não emite `pageerror` na página nem
 *      console.error que esta passagem 1 veja. Foram necessários um relato de
 *      usuário e uma inspeção manual no DevTools.
 *
 * Uso:  node scripts/browser-smoke.cjs [url]
 * Env:  SMOKE_BASE_URL (ou argv[2]) · SMOKE_USER/SMOKE_PASS · SMOKE_TIMEOUT_MS
 *       SMOKE_SCREENSHOT_DIR · SMOKE_SELECTOR · SMOKE_CHROMIUM
 *
 * Sem credenciais a passagem 2 é PULADA com aviso — não falha, para que o
 * cron de 6h e o uso local sigam funcionando sem segredo.
 *
 * Saída: 0 tudo passou · 1 defeito no alvo · 2 erro de execução do próprio
 * smoke (as duas últimas são coisas diferentes e o CI precisa distingui-las).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const URL_ALVO = process.argv[2] || process.env.SMOKE_BASE_URL || 'https://app.labschat.ai';
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 45000);
// Marcador de app montado: o root da SPA ganha conteúdo quando o React
// sobrevive ao mount. Se a árvore cair (error boundary inexistente), o div
// fica vazio e o marcador nunca aparece.
const SELETOR_MARCADOR = process.env.SMOKE_SELECTOR || '#root > *';
const DIR_SCREENSHOT = process.env.SMOKE_SCREENSHOT_DIR || '';

const USUARIO = process.env.SMOKE_USER || '';
const SENHA = process.env.SMOKE_PASS || '';
const TEM_CREDENCIAL = USUARIO !== '' && SENHA !== '';

// Erros de console que importam. Os três últimos são a assinatura de chunk
// morto / service worker desatualizado — a classe que ficou invisível enquanto
// /assets/* respondia 200 com HTML.
const CONSOLE_RELEVANTE =
  /uncaught|typeerror|cannot (read|destructure)|chunkloaderror|non-precached-url|failed to fetch dynamically imported module/i;

const erros = [];
const avisos = [];

function carregaChromium() {
  try {
    // runner de CI: npm i --no-save playwright-core na raiz resolve direto
    return require('playwright-core');
  } catch {
    // máquina de desenvolvimento: client/node_modules tem a versão cujos
    // browsers estão no cache local (a raiz pede build que não está)
    return require(path.join(__dirname, '..', 'client', 'node_modules', 'playwright-core'));
  }
}

/** Cache local tem chromium-1228; o playwright-core resolvido pede 1194. */
function achaExecutavel() {
  if (process.env.SMOKE_CHROMIUM) {
    return process.env.SMOKE_CHROMIUM;
  }
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(cacheDir)) {
    return undefined;
  }
  const versoes = fs
    .readdirSync(cacheDir)
    .filter((d) => d.startsWith('chromium-'))
    .sort()
    .reverse();
  for (const v of versoes) {
    for (const sub of ['chrome-linux64', 'chrome-linux']) {
      const cand = path.join(cacheDir, v, sub, 'chrome');
      if (fs.existsSync(cand)) {
        return cand;
      }
    }
  }
  return undefined;
}

function vigiaConsole(page, rotulo) {
  page.on('pageerror', (e) => erros.push(`[${rotulo}] pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && CONSOLE_RELEVANTE.test(m.text())) {
      erros.push(`[${rotulo}] console.error: ${m.text().slice(0, 300)}`);
    }
  });
}

async function screenshot(page, nome) {
  if (!DIR_SCREENSHOT) {
    return;
  }
  try {
    fs.mkdirSync(DIR_SCREENSHOT, { recursive: true });
    await page.screenshot({ path: path.join(DIR_SCREENSHOT, `${nome}.png`), fullPage: true });
  } catch (e) {
    avisos.push(`screenshot ${nome} falhou: ${e.message}`);
  }
}

/**
 * Chave de i18n CRUA no DOM = dicionário não carregou ou chave apagada por
 * merge. `textContent`, não `innerText`: chave em menu oculto continua bug —
 * aparece no clique do usuário, que foi como o dono a viu.
 */
async function chavesCruas(page) {
  return page.evaluate(() => {
    const m = document.body.textContent.match(/com_[a-z0-9_]{4,}/g);
    return m ? [...new Set(m)].slice(0, 10) : [];
  });
}

/** Passagem 1: a SPA pública monta, sem SW herdado atrapalhando. */
async function passagemPublica(browser) {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  vigiaConsole(page, 'público');
  try {
    await page.goto(URL_ALVO, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
    await page.waitForSelector(SELETOR_MARCADOR, { timeout: TIMEOUT_MS });
    await page.waitForTimeout(8000); // rodapé/menus lazy renderizam depois do mount
    const cruas = await chavesCruas(page);
    if (cruas.length > 0) {
      erros.push(`chaves de i18n cruas na tela pública: ${cruas.join(', ')}`);
      await screenshot(page, 'publico-chaves-cruas');
    }
  } catch (e) {
    erros.push(`app não montou em ${TIMEOUT_MS}ms — ${e.message.split('\n')[0]}`);
    await screenshot(page, 'publico-nao-montou');
  } finally {
    await ctx.close();
  }
}

/**
 * Passagem 2: o que só existe depois da porta.
 *
 * NÃO chama LLM de propósito: num produto que fatura por token, um CI que
 * conversa queima dinheiro a cada release.
 */
async function passagemAutenticada(browser) {
  if (!TEM_CREDENCIAL) {
    avisos.push(
      'passagem autenticada PULADA — sem SMOKE_USER/SMOKE_PASS. ' +
        'A lacuna que ela cobre (lista de conversas, nome do usuário) segue sem sensor.',
    );
    return;
  }
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  vigiaConsole(page, 'autenticado');
  try {
    await page.goto(`${URL_ALVO}/login`, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
    await page.waitForSelector('#email', { timeout: TIMEOUT_MS });

    // A chamada de conversas é a prova de que o backend respondeu ao usuário
    // logado. Armada ANTES do submit: ela dispara no redirect pós-login.
    const respostaConvos = page
      .waitForResponse((r) => /\/api\/convos/.test(r.url()), { timeout: TIMEOUT_MS })
      .catch(() => null);

    await page.fill('#email', USUARIO);
    await page.fill('#password', SENHA);
    await page.click('button[type="submit"]');

    // Nome do usuário no nav: o sintoma relatado em 12/09 era exatamente a
    // ausência dele, e nenhum sensor alcançava esta tela.
    await page.waitForSelector('[data-testid="nav-user"]', { timeout: TIMEOUT_MS });

    const resp = await respostaConvos;
    if (!resp) {
      erros.push('nenhuma chamada a /api/convos após o login — a lista de conversas não buscou');
    } else if (resp.status() !== 200) {
      erros.push(`/api/convos respondeu ${resp.status()} para usuário logado`);
    }

    await page.waitForTimeout(5000);
    const cruas = await chavesCruas(page);
    if (cruas.length > 0) {
      erros.push(`chaves de i18n cruas na tela logada: ${cruas.join(', ')}`);
    }
    if (erros.some((e) => e.includes('[autenticado]') || e.includes('logada'))) {
      await screenshot(page, 'autenticado-falha');
    }
  } catch (e) {
    erros.push(`fluxo autenticado falhou — ${e.message.split('\n')[0]}`);
    await screenshot(page, 'autenticado-excecao');
  } finally {
    await ctx.close();
  }
}

/**
 * Passagem 3: o service worker registra, ativa e assume o controle.
 *
 * Contexto PRÓPRIO, com SW permitido — o oposto das outras duas, e por isso
 * não dá para fundir com elas. Em 12/09/2026 o `sw.js` lançava ao registrar a
 * rota de navegação e nada acusava: o erro nasce dentro do worker, que não
 * emite pageerror na página. Custou um relato de usuário e uma inspeção
 * manual no DevTools.
 */
async function passagemServiceWorker(browser) {
  const ctx = await browser.newContext({ serviceWorkers: 'allow' });
  const page = await ctx.newPage();
  const errosSw = [];
  ctx.on('serviceworker', (sw) => {
    sw.on('console', (m) => {
      if (m.type() === 'error') {
        errosSw.push(`[sw] ${m.text().slice(0, 300)}`);
      }
    });
  });
  try {
    await page.goto(URL_ALVO, { waitUntil: 'domcontentloaded', timeout: TIMEOUT_MS });
    // O registro acontece no `load` (registerSW.js) e a ativação logo depois,
    // porque o sw.js chama skipWaiting() + clientsClaim().
    const estado = await page.evaluate(async (ms) => {
      if (!('serviceWorker' in navigator)) {
        return { suporte: false };
      }
      const ate = Date.now() + ms;
      let reg = null;
      while (Date.now() < ate) {
        reg = await navigator.serviceWorker.getRegistration('/');
        if (reg && reg.active) {
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      return {
        suporte: true,
        registrou: !!reg,
        ativo: reg?.active?.state ?? null,
        script: reg?.active?.scriptURL ?? null,
        controller: navigator.serviceWorker.controller?.scriptURL ?? null,
      };
    }, 20000);

    if (!estado.suporte) {
      avisos.push('navegador sem suporte a service worker — passagem 3 inconclusiva');
    } else if (!estado.registrou) {
      erros.push('service worker não registrou');
    } else if (estado.ativo !== 'activated') {
      erros.push(`service worker registrou mas não ativou (state=${estado.ativo})`);
    }
    for (const e of errosSw) {
      erros.push(e);
    }
  } catch (e) {
    erros.push(`verificação de service worker falhou — ${e.message.split('\n')[0]}`);
  } finally {
    await ctx.close();
  }
}

(async () => {
  const { chromium } = carregaChromium();
  const executable = achaExecutavel();
  const browser = await chromium.launch({
    headless: true,
    ...(executable ? { executablePath: executable } : {}),
  });

  try {
    await passagemPublica(browser);
    await passagemAutenticada(browser);
    await passagemServiceWorker(browser);
  } finally {
    await browser.close();
  }

  for (const a of avisos) {
    console.warn(`SMOKE aviso: ${a}`);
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

  const passagens = TEM_CREDENCIAL
    ? 'pública + autenticada + service worker'
    : 'pública + service worker';
  console.log(`browser-smoke: ${URL_ALVO} ok (${passagens})`);
})().catch((e) => {
  console.error(`browser-smoke: erro de execução — ${e.message}`);
  process.exit(2);
});
