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
 * diz quando foi o provedor de LLM) · 2 configuração (manifesto torto ou que
 * não casa com o catálogo do alvo, credencial, host, teto) ou erro de execução
 * do próprio script · 3 nada vermelho, mas alguma etapa não verificada por
 * tempo. Vermelho vence configuração, que vence "não verificado".
 */
const {
  carregaChromium,
  achaExecutavel,
  capturarAuth,
  criarApi,
  entrar,
  sondarAte,
  limite,
  hostPermitido,
  HOSTS_COM_CREDENCIAL,
  screenshot,
} = require('./lib/smoke.cjs');
const fs = require('fs');
const {
  TETO_DO_SCRIPT_MS,
  LANCAR_MS,
  custoDoCaminhoObrigatorio,
  lerManifesto,
  executarSentinelas,
  fimDoScript,
  prazoEsgotado,
  montarVeredito,
  resumoDoVeredito,
  escaparAnotacao,
} = require('./lib/sentinelas.cjs');

// O prazo absoluto: do início do JOB, quando o workflow o grava (um setup
// lento encurta o orçamento, nunca estoura o timeout-minutes); senão, de agora.
const FIM = fimDoScript({ inicioJobSeg: process.env.SENTINELAS_INICIO_JOB });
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
// Onde gravar o veredito que o gate lê (o workflow sobe como artifact).
const ARQUIVO_VEREDITO = process.env.SENTINELAS_VEREDITO || '';
// O digest que o deploy aplicou no alvo; vai para o veredito (digestDaImagem).
const DIGEST = process.env.SENTINELAS_DIGEST || '';

/**
 * Uma linha por achado, para HUMANOS. No Actions vira anotação; quem decide é
 * o gate, pelo artifact do veredito (`gravarVeredito`), não pelas anotações.
 */
function anota(tipo, titulo, msg) {
  if (NO_ACTIONS) {
    console.log(`::${tipo} title=${titulo}::${escaparAnotacao(msg)}`);
  } else {
    (tipo === 'error' ? console.error : console.warn)(`SENTINELAS ${titulo}: ${msg}`);
  }
}

/**
 * O veredito, de forma inequívoca: o JSON que o gate lê (`SENTINELAS_VEREDITO`,
 * subido como o artifact `sentinelas-veredito`) e o step summary da run. Nunca
 * lança — perder o resumo não pode trocar o código de saída.
 */
function gravarVeredito(resultado) {
  const v = montarVeredito(resultado, { url: URL_ALVO, digest: DIGEST });
  try {
    if (ARQUIVO_VEREDITO) {
      fs.writeFileSync(ARQUIVO_VEREDITO, `${JSON.stringify(v, null, 2)}\n`);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, resumoDoVeredito(v));
    }
  } catch (e) {
    console.error(`sentinelas: não gravei o veredito — ${e.message}`);
  }
  return v.codigo;
}

const vazio = () => ({
  erros: [],
  configuracao: [],
  avisos: [],
  naoVerificados: [],
  conferidos: [],
  evidencias: [],
});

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
  // O desenho tem de caber no pior caso: navegador, login frio, leituras,
  // provisão do file_search e as DUAS tentativas dele. Um SMOKE_TIMEOUT_MS
  // grande demais quebraria a reserva em silêncio — vira configuração errada.
  if (sentinelas.manifesto.capacidades.includes('file_search')) {
    const pior = custoDoCaminhoObrigatorio(TIMEOUT_MS, ACAO_MS);
    if (pior > TETO_DO_SCRIPT_MS) {
      return (
        `com SMOKE_TIMEOUT_MS=${TIMEOUT_MS} o pior caso (${Math.round(pior / 1000)} s) passa ` +
        `do teto do script (${TETO_DO_SCRIPT_MS / 1000} s)`
      );
    }
  }
  return null;
}

(async () => {
  const sentinelas = lerManifesto(process.env.SMOKE_SENTINELAS);
  const config = motivoDeConfiguracao(sentinelas);
  if (config) {
    anota('error', 'sentinelas-configuracao', config);
    process.exitCode = gravarVeredito({ ...vazio(), configuracao: [config] });
    return;
  }

  const { chromium } = carregaChromium();
  const executable = achaExecutavel();
  const browser = await chromium.launch({
    headless: true,
    timeout: limite(FIM, LANCAR_MS),
    ...(executable ? { executablePath: executable } : {}),
  });
  let resultado = vazio();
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
        fim: FIM,
      });
      if (!entrou) {
        resultado.erros.push(
          `o /login de ${URL_ALVO} levou a ${page.url()}, fora de SMOKE_HOSTS_PERMITIDOS — não digitei credencial ali`,
        );
      } else {
        // O Bearer só existe depois do primeiro /api/ autenticado da SPA.
        await sondarAte(page, ACAO_MS, () => (obterAuth() == null ? undefined : true), 250, FIM);
        if (obterAuth() == null && prazoEsgotado(FIM)) {
          resultado.naoVerificados.push(
            'login: não verificado por tempo — o prazo do job acabou antes do Bearer',
          );
        } else if (obterAuth() == null) {
          resultado.erros.push('a SPA logou mas nenhum /api/ saiu com Bearer');
        } else {
          resultado = await executarSentinelas({
            page,
            api: criarApi(page, obterAuth),
            urlAlvo: URL_ALVO,
            manifesto: sentinelas.manifesto,
            fim: FIM,
            // A carga de /c/new é carga completa da SPA: o prazo da primeira.
            prazos: { carga: TIMEOUT_MS },
            log: (linha) => console.log(`sentinelas: ${linha}`),
          });
        }
      }
    } catch (e) {
      const causa = e.message.split('\n')[0];
      // Um timeout do login cortado pelo FIM é falta de tempo, não defeito.
      if (prazoEsgotado(FIM)) {
        resultado.naoVerificados.push(
          `não verificado por tempo — o prazo do job acabou (${causa})`,
        );
      } else {
        resultado.erros.push(`fluxo dos sentinelas falhou — ${causa}`);
      }
    }
    if (resultado.erros.length > 0 || resultado.naoVerificados.length > 0) {
      await screenshot(page, {
        dir: DIR_SCREENSHOT,
        nome: 'sentinelas-falha',
        avisar: (msg) => resultado.avisos.push(msg),
      });
    }
  } finally {
    await browser.close().catch(() => null);
  }

  for (const a of resultado.avisos) {
    console.warn(`sentinelas aviso: ${a}`);
  }
  for (const c of resultado.configuracao) {
    anota('error', 'sentinelas-configuracao', c);
  }
  for (const n of resultado.naoVerificados) {
    anota('warning', 'sentinelas-nao-verificado', n);
  }
  for (const e of resultado.erros) {
    anota('error', 'sentinelas-vermelho', e);
  }
  const conferidos = resultado.conferidos.join(', ') || 'nada';
  const codigo = gravarVeredito(resultado);
  if (codigo === 1) {
    console.error(`sentinelas: VERMELHO contra ${URL_ALVO} (conferidos: ${conferidos})`);
  } else if (codigo === 2) {
    console.error(
      `sentinelas: CONFIGURAÇÃO — o manifesto não casa com ${URL_ALVO} (conferidos: ${conferidos})`,
    );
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
  const msg = `erro de execução — ${e.message}`;
  anota('error', 'sentinelas-configuracao', msg);
  process.exitCode = gravarVeredito({ ...vazio(), configuracao: [msg] });
});
