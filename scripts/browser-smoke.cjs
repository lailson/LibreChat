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
 *      registra, ativa e assume o controle — as consequências OBSERVÁVEIS.
 *      Nasceu de 12/09/2026, quando um defeito de `navigateFallback` fazia o
 *      `sw.js` lançar e nada acusava. Mas o limite, medido: o erro de dentro
 *      do worker NÃO é capturável por evento nenhum do playwright. Quem pega
 *      aquela classe é `config/check-sw-invariants.js`, estático, sobre o
 *      artefato, antes de publicar. Esta passagem cobre o resto — um SW que
 *      não registra, não ativa, ou não assume o controle.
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

// Barra final normalizada: `${URL_ALVO}/login` com um SMOKE_BASE_URL terminado
// em `/` vira `//login` e derruba SÓ a passagem 2 — que reportaria "fluxo
// autenticado falhou", apontando para um defeito do alvo que não existe. O
// input do dispatch é texto livre e o alvo muda a cada cliente no onboarding.
const URL_ALVO = (
  process.argv[2] ||
  process.env.SMOKE_BASE_URL ||
  'https://app.labschat.ai'
).replace(/\/+$/, '');
const TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 45000);
// Marcador de app montado: o root da SPA ganha conteúdo quando o React
// sobrevive ao mount. Se a árvore cair (error boundary inexistente), o div
// fica vazio e o marcador nunca aparece.
const SELETOR_MARCADOR = process.env.SMOKE_SELECTOR || '#root > *';
const DIR_SCREENSHOT = process.env.SMOKE_SCREENSHOT_DIR || '';

const USUARIO = process.env.SMOKE_USER || '';
const SENHA = process.env.SMOKE_PASS || '';
const TEM_CREDENCIAL = USUARIO !== '' && SENHA !== '';
// Segredo inexistente no Actions vira string vazia, sem erro. Com só UM dos
// dois preenchido — `SMOKE_PASSWORD` no lugar de `SMOKE_PASS`, ou uma rotação
// pela metade — a passagem 2 seria pulada para sempre, o aviso ficaria
// enterrado no log e o workflow verde: o sensor que este arquivo existe para
// criar morreria sem ninguém notar. Nenhum dos dois é uso legítimo (cron,
// máquina local); exatamente um é erro de configuração.
const CREDENCIAL_PELA_METADE = (USUARIO === '') !== (SENHA === '');

// Erros de console que importam. `chunkloaderror` e `failed to fetch dynamically
// imported module` são a assinatura de chunk morto — nascem NA PÁGINA e são
// capturados.
//
// `non-precached-url` está na lista por completude, mas é preciso saber que ele
// NÃO é alcançável daqui: nasce dentro do service worker, e medido em
// 13/09/2026 nenhum evento do playwright-core 1.56 o entrega — nem
// `worker.on('console')` (o Worker só expõe `close`), nem
// `context.on('console')`, nem `context.on('weberror')`. O único que chega é
// `context.on('serviceworker')`, que diz que registrou, não o que ele gritou.
// Quem cobre essa classe é `config/check-sw-invariants.js`, no artefato
// construído, ANTES de publicar — o lugar certo de qualquer forma. Aqui ficam
// as consequências observáveis: registra, ativa, controla.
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

/**
 * Vigia o CONTEXTO, não a página.
 *
 * `BrowserContext` emite `console` de todos os seus workers — inclusive o
 * service worker. `Worker` não: em playwright-core 1.56 ele expõe só
 * `evaluate`, `evaluateHandle`, `url()` e `close`. Registrar `sw.on('console')`
 * é no-op silencioso (EventEmitter aceita qualquer nome), e foi exatamente o
 * que deixou a primeira versão desta passagem cega ao erro que a motivou.
 */
function vigiaContexto(ctx, rotulo) {
  ctx.on('console', (m) => {
    if (m.type() === 'error' && CONSOLE_RELEVANTE.test(m.text())) {
      erros.push(`[${rotulo}] console.error: ${m.text().slice(0, 300)}`);
    }
  });
  ctx.on('weberror', (e) => {
    erros.push(`[${rotulo}] pageerror: ${e.error().message}`);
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
  vigiaContexto(ctx, 'público');
  const errosAoEntrar = erros.length;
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
  } finally {
    // Contador, e ANTES do close: os erros de `vigiaContexto` chegam de forma
    // assíncrona e só seriam conferidos no fim do main, com os contextos já
    // fechados — um TypeError depois do mount falhava o smoke e subia um
    // diretório de screenshots vazio, silenciado pelo if-no-files-found.
    if (erros.length > errosAoEntrar) {
      await screenshot(page, 'publico-falha');
    }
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
  vigiaContexto(ctx, 'autenticado');
  const errosAoEntrar = erros.length;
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
    // Contador, não casamento de substring: a guarda anterior procurava
    // "logada" e as mensagens de backend dizem "logado" e "login" — então
    // justamente no sintoma de 12/09 (`/api/convos` falhando, menu sem
    // conversas) o upload subia um diretório vazio, silenciado pelo
    // `if-no-files-found: ignore`.
  } catch (e) {
    erros.push(`fluxo autenticado falhou — ${e.message.split('\n')[0]}`);
  } finally {
    if (erros.length > errosAoEntrar) {
      await screenshot(page, 'autenticado-falha');
    }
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
  // É A ÚNICA passagem com service worker permitido, portanto a única em que um
  // chunk servido pelo SW pode falhar na página — as outras duas o bloqueiam de
  // propósito. Captura o que a PÁGINA controlada grita (ChunkLoadError, módulo
  // dinâmico que não carrega); o que o worker grita não é observável, ver a
  // nota em CONSOLE_RELEVANTE.
  vigiaContexto(ctx, 'sw');
  const page = await ctx.newPage();
  const errosAoEntrar = erros.length;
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
      // Espera `activated` E o controller — duas corridas, não uma:
      //
      //   1. `active` já é preenchido em `activating`, então sair no primeiro
      //      `reg.active` truthy devolvia "activating" em alvo saudável;
      //   2. o `clientsClaim()` do workbox é um listener de `activate` SEM
      //      `waitUntil`, então `activated` chega antes de o claim propagar
      //      para o cliente (é IPC entre processos). Sair aqui e ler o
      //      controller no mesmo tick acusaria "não assumiu o controle" numa
      //      caixa perfeita.
      //
      // Falha só depois de estourar o prazo — que é o do script, não um número
      // solto nesta função.
      while (Date.now() < ate) {
        reg = await navigator.serviceWorker.getRegistration('/');
        if (reg?.active?.state === 'activated' && navigator.serviceWorker.controller) {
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
    }, TIMEOUT_MS);

    if (!estado.suporte) {
      avisos.push('navegador sem suporte a service worker — passagem 3 inconclusiva');
    } else if (!estado.registrou) {
      erros.push('service worker não registrou');
    } else if (estado.ativo !== 'activated') {
      erros.push(`service worker registrou mas não ativou (state=${estado.ativo})`);
    } else if (!estado.controller) {
      // Asserção que faltava: o docblock prometia "assume o controle" e nada
      // verificava. Um refactor que tire `clientsClaim()` passaria verde, e a
      // página seguiria sem SW controlando até a navegação seguinte.
      erros.push('service worker ativou mas não assumiu o controle da página (clientsClaim?)');
    }
  } catch (e) {
    erros.push(`verificação de service worker falhou — ${e.message.split('\n')[0]}`);
  } finally {
    if (erros.length > errosAoEntrar) {
      await screenshot(page, 'service-worker-falha');
    }
    await ctx.close();
  }
}

(async () => {
  // Antes de abrir navegador: configuração pela metade é erro, não "sem
  // credencial". Sai 2 (erro de execução do smoke), que o CI distingue de 1
  // (defeito no alvo) — e ninguém fica com um verde que não mede nada.
  if (CREDENCIAL_PELA_METADE) {
    console.error(
      'browser-smoke: SMOKE_USER e SMOKE_PASS têm de vir juntos — ' +
        `só ${USUARIO === '' ? 'SMOKE_PASS' : 'SMOKE_USER'} está preenchido. ` +
        'Configure os dois, ou nenhum para pular o fluxo autenticado de propósito.',
    );
    process.exit(2);
  }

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
