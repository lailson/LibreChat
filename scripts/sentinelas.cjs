#!/usr/bin/env node
/**
 * Sentinelas: o que o cliente usa responde depois do deploy — busca em
 * arquivo, arquivo de contexto e um modelo por provedor.
 *
 * Nasceu da 0.7 (labschat-ansible #249): a promoção só conferia
 * infraestrutura, e os clientes ficaram três dias sem RAG. Roda em job PRÓPRIO
 * (labschat-sentinelas.yml), não dentro do browser-smoke: com a reindexação da
 * 0.7 depois do deploy, a provisão e o login frio, os sentinelas não cabiam no
 * teto do smoke sem reprovar alvo saudável. O desenho, a provisão e as
 * asserções estão em scripts/lib/sentinelas.cjs; o contrato com o gate, em
 * docs/smoke.md.
 *
 * Gasta a chave de provedor do TENANT, por decisão do dono (21/10): o modelo
 * mais barato de cada provedor, só no gate do deploy.
 *
 * Uso:  node scripts/sentinelas.cjs [url]
 * Env:  SMOKE_SENTINELAS (manifesto JSON, obrigatório) · SMOKE_USER/SMOKE_PASS
 *       SMOKE_BASE_URL (ou argv[2]) · SMOKE_TIMEOUT_MS · SMOKE_SCREENSHOT_DIR
 *       SMOKE_HOSTS_PERMITIDOS · SMOKE_CHROMIUM
 *
 * Saída: 0 tudo conferido · 1 vermelho (defeito no alvo; o rótulo [provedor]
 * diz quando foi o provedor de LLM) · 2 configuração (manifesto, credencial,
 * host) ou erro de execução do próprio script · 3 nada vermelho, mas alguma
 * etapa não verificada por tempo.
 */
const fs = require('fs');
const path = require('path');
const {
  carregaChromium,
  achaExecutavel,
  capturarAuth,
  criarApi,
  entrar,
  sondarAte,
  hostPermitido,
  HOSTS_COM_CREDENCIAL,
} = require('./lib/smoke.cjs');
const {
  CAPACIDADES,
  TETO_DO_SCRIPT_MS,
  custoDoLogin,
  custoDaProvisao,
  custoDaPergunta,
  lerManifesto,
  executarSentinelas,
  codigoDeSaida,
} = require('./lib/sentinelas.cjs');

const INICIO = Date.now();
const URL_ALVO = (
  process.argv[2] ||
  process.env.SMOKE_BASE_URL ||
  'https://app.labschat.ai'
).replace(/\/+$/, '');
// O mesmo do browser-smoke: 45 s para o container frio depois do deploy.
const TIMEOUT_BRUTO = Number(process.env.SMOKE_TIMEOUT_MS);
const TIMEOUT_MS = Number.isFinite(TIMEOUT_BRUTO) && TIMEOUT_BRUTO > 0 ? TIMEOUT_BRUTO : 45000;
// Ação explícita (fill, clique, termos), do tamanho do padrão do playwright.
const ACAO_MS = 30000;
const USUARIO = process.env.SMOKE_USER || '';
const SENHA = process.env.SMOKE_PASS || '';
const DIR_SCREENSHOT = process.env.SMOKE_SCREENSHOT_DIR || '';
const NO_ACTIONS = process.env.GITHUB_ACTIONS === 'true';

/**
 * Uma linha por achado. No Actions vira anotação com título FIXO — é por ele
 * que o gate (labschat-ansible) distingue "não verificado por tempo" de
 * vermelho, já que o job conclui `failure` nos dois (docs/smoke.md).
 */
function anota(tipo, titulo, msg) {
  if (NO_ACTIONS) {
    console.log(`::${tipo} title=${titulo}::${msg.replace(/\r?\n/g, ' ')}`);
  } else {
    (tipo === 'error' ? console.error : console.warn)(`SENTINELAS ${titulo}: ${msg}`);
  }
}

/** Configuração errada: sai 2 antes de abrir navegador. */
function motivoDeConfiguracao(sentinelas) {
  if (sentinelas.pulada) {
    return 'sem SMOKE_SENTINELAS — o job de sentinelas precisa do manifesto do tenant';
  }
  if (sentinelas.erro) {
    return sentinelas.erro;
  }
  if (USUARIO === '' || SENHA === '') {
    return 'SMOKE_USER e SMOKE_PASS são obrigatórios — os sentinelas usam a conta de smoke';
  }
  if (!hostPermitido(URL_ALVO)) {
    return (
      `recuso digitar credencial em ${URL_ALVO}: host fora de SMOKE_HOSTS_PERMITIDOS ` +
      `(${HOSTS_COM_CREDENCIAL.join(', ')})`
    );
  }
  // O desenho tem de caber no pior caso: login frio, provisão do file_search
  // e as DUAS tentativas dele. Um SMOKE_TIMEOUT_MS grande demais quebraria a
  // reserva em silêncio — vira configuração errada, dita.
  if (sentinelas.manifesto.capacidades.includes('file_search')) {
    const pior =
      custoDoLogin(TIMEOUT_MS, ACAO_MS) +
      custoDaProvisao() +
      2 * custoDaPergunta(CAPACIDADES.file_search.prazoMs);
    if (pior > TETO_DO_SCRIPT_MS) {
      return (
        `com SMOKE_TIMEOUT_MS=${TIMEOUT_MS} o pior caso (${Math.round(pior / 1000)} s) passa ` +
        `do teto do script (${TETO_DO_SCRIPT_MS / 1000} s)`
      );
    }
  }
  return null;
}

async function screenshot(page) {
  if (!DIR_SCREENSHOT) {
    return;
  }
  try {
    fs.mkdirSync(DIR_SCREENSHOT, { recursive: true });
    // O e-mail em claro não vai para o artifact (ver o browser-smoke).
    await page
      .evaluate(() => {
        const email = document.querySelector('#email');
        if (email) {
          email.value = '';
        }
      })
      .catch(() => null);
    await page.screenshot({
      path: path.join(DIR_SCREENSHOT, 'sentinelas-falha.png'),
      fullPage: true,
    });
  } catch (e) {
    console.warn(`sentinelas: screenshot falhou: ${e.message.split('\n')[0]}`);
  }
}

(async () => {
  const sentinelas = lerManifesto(process.env.SMOKE_SENTINELAS);
  const config = motivoDeConfiguracao(sentinelas);
  if (config) {
    anota('error', 'sentinelas-configuracao', config);
    process.exitCode = 2;
    return;
  }

  const { chromium } = carregaChromium();
  const executable = achaExecutavel();
  const browser = await chromium.launch({
    headless: true,
    ...(executable ? { executablePath: executable } : {}),
  });
  let resultado = { erros: [], avisos: [], naoVerificados: [], conferidos: [] };
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    ctx.setDefaultTimeout(ACAO_MS);
    const page = await ctx.newPage();
    const obterAuth = capturarAuth(page);
    try {
      const entrou = await entrar(page, {
        url: URL_ALVO,
        usuario: USUARIO,
        senha: SENHA,
        timeoutMs: TIMEOUT_MS,
        acaoMs: ACAO_MS,
        permitido: hostPermitido,
      });
      if (!entrou) {
        resultado.erros.push(
          `o /login de ${URL_ALVO} levou a ${page.url()}, fora de SMOKE_HOSTS_PERMITIDOS — não digitei credencial ali`,
        );
      } else {
        // O Bearer só existe depois do primeiro /api/ autenticado da SPA.
        await sondarAte(page, ACAO_MS, () => (obterAuth() == null ? undefined : true), 250);
        if (obterAuth() == null) {
          resultado.erros.push('a SPA logou mas nenhum /api/ saiu com Bearer');
        } else {
          resultado = await executarSentinelas({
            page,
            api: criarApi(page, obterAuth),
            urlAlvo: URL_ALVO,
            manifesto: sentinelas.manifesto,
            fim: INICIO + TETO_DO_SCRIPT_MS,
            log: (linha) => console.log(`sentinelas: ${linha}`),
          });
        }
      }
    } catch (e) {
      resultado.erros.push(`fluxo dos sentinelas falhou — ${e.message.split('\n')[0]}`);
    }
    if (resultado.erros.length > 0 || resultado.naoVerificados.length > 0) {
      await screenshot(page);
    }
  } finally {
    await browser.close().catch(() => null);
  }

  for (const a of resultado.avisos) {
    console.warn(`sentinelas aviso: ${a}`);
  }
  for (const n of resultado.naoVerificados) {
    anota('warning', 'sentinelas-nao-verificado', n);
  }
  for (const e of resultado.erros) {
    anota('error', 'sentinelas-vermelho', e);
  }
  const conferidos = resultado.conferidos.join(', ') || 'nada';
  const codigo = codigoDeSaida(resultado);
  if (codigo === 1) {
    console.error(`sentinelas: VERMELHO contra ${URL_ALVO} (conferidos: ${conferidos})`);
  } else if (codigo === 3) {
    console.warn(
      `sentinelas: NÃO VERIFICADO POR TEMPO em ${URL_ALVO} — nada vermelho, mas ` +
        `${resultado.naoVerificados.length} etapa(s) sem verificar (conferidos: ${conferidos})`,
    );
  } else {
    console.log(`sentinelas: ${URL_ALVO} ok (${conferidos})`);
  }
  process.exitCode = codigo;
})().catch((e) => {
  anota('error', 'sentinelas-configuracao', `erro de execução — ${e.message}`);
  process.exitCode = 2;
});
