#!/usr/bin/env node
/* Manual canary-only runner. Shares login, browser UA and generation guards with sentinelas. */
const fs = require('node:fs');
const path = require('node:path');
const smoke = require('./lib/smoke.cjs');
const { cobertura } = require('./lib/casos.cjs');
const { fimDoScript, LANCAR_MS } = require('./lib/sentinelas.cjs');
const {
  CANARIO,
  criarTeto,
  executarMatriz,
  executorDoTenant,
  descobrirControles,
  relatorioMarkdown,
  redigirCorpo,
} = require('./lib/matriz.cjs');

async function main() {
  const url = CANARIO;
  const teto = Number(process.env.MATRIZ_TETO_USD ?? 5);
  const diretorio = process.env.MATRIZ_ARTIFACT_DIR || 'matriz-artifacts';
  fs.mkdirSync(diretorio, { recursive: true });
  let relatorio = {
    versao: 1,
    teto,
    reservado: 0,
    cobertura: cobertura([]),
    celulas: [],
    limpeza: [],
    erro: 'Rodada ainda não concluída.',
  };
  const gravar = (r) => {
    relatorio = r;
    fs.writeFileSync(path.join(diretorio, 'matriz.json'), JSON.stringify(r, null, 2) + '\n');
    fs.writeFileSync(path.join(diretorio, 'matriz.md'), relatorioMarkdown(r));
  };
  gravar(relatorio);
  let browser;
  try {
    criarTeto(teto);
    require('./lib/precos.cjs').validarTabela();
    if (
      process.argv.slice(2).some((arg) => arg !== '--gravar') ||
      (process.env.SMOKE_CANARY_URL && process.env.SMOKE_CANARY_URL !== CANARIO) ||
      (process.env.URL_ALVO && process.env.URL_ALVO !== CANARIO)
    )
      throw new Error('config');
    if (!process.env.SMOKE_USER || !process.env.SMOKE_PASS) throw new Error('config');
    const fim = fimDoScript({ inicioJobSeg: process.env.SENTINELAS_INICIO_JOB });
    const { chromium } = smoke.carregaChromium();
    const executablePath = smoke.achaExecutavel();
    browser = await chromium.launch({
      headless: true,
      timeout: LANCAR_MS,
      ...(executablePath ? { executablePath } : {}),
    });
    const context = await browser.newContext({ serviceWorkers: 'block' });
    context.setDefaultTimeout(10000);
    const page = await context.newPage();
    const obterAuth = smoke.capturarAuth(page);
    const entrou = await smoke.entrar(page, {
      url,
      usuario: process.env.SMOKE_USER,
      senha: process.env.SMOKE_PASS,
      timeoutMs: 45000,
      acaoMs: 10000,
      permitido: (target) => new URL(target).origin === url,
      fim,
    });
    if (!entrou) throw new Error('login');
    await smoke.sondarAte(page, 10000, () => (obterAuth() ? true : undefined), 250, fim);
    if (!obterAuth()) throw new Error('login');
    const api = smoke.criarApi(page, obterAuth);
    const [configResponse, modelosResponse, userResponse] = await Promise.all([
      api('GET', '/api/config', { timeoutMs: 10000 }),
      api('GET', '/api/models', { timeoutMs: 10000 }),
      api('GET', '/api/user', { timeoutMs: 10000 }),
    ]);
    const config = smoke.ok2xx(configResponse) ? smoke.corpoJson(configResponse) : null;
    const modelos = smoke.ok2xx(modelosResponse) ? smoke.corpoJson(modelosResponse) : null;
    const user = smoke.ok2xx(userResponse) ? smoke.corpoJson(userResponse) : null;
    const roleResponse = user?.role
      ? await api('GET', `/api/roles/${encodeURIComponent(user.role)}`, { timeoutMs: 10000 })
      : null;
    const role = roleResponse && smoke.ok2xx(roleResponse) ? smoke.corpoJson(roleResponse) : null;
    const permissaoBusca = role?.permissions?.WEB_SEARCH?.USE === true;
    if (!Array.isArray(config?.modelSpecs?.list) || !config.modelSpecs.list.length || !modelos)
      throw new Error('catalog');
    const resultado = await executarMatriz({
      catalogo: config.modelSpecs.list,
      specs: process.env.MATRIZ_SPECS ?? '',
      casos: process.env.MATRIZ_CASOS ?? 'documentais',
      modelos,
      permissaoBusca,
      teto,
      fim,
      segredos: [
        process.env.SMOKE_USER,
        process.env.SMOKE_PASS,
        obterAuth(),
        obterAuth()?.replace(/^Bearer /i, ''),
      ],
      descobrir: (spec) => descobrirControles(page, url, spec, { api, modelos, config }),
      executar: executorDoTenant({
        page,
        api,
        modelos,
        urlAlvo: url,
        fim,
        enforced: config.modelSpecs.enforce,
        segredos: [
          process.env.SMOKE_USER,
          process.env.SMOKE_PASS,
          obterAuth(),
          obterAuth()?.replace(/^Bearer /i, ''),
        ],
        gravarMensagens:
          process.env.MATRIZ_GRAVAR === '1' || process.argv.includes('--gravar')
            ? (spec, caso, corpo) => {
                const dir = path.join(diretorio, 'mensagens');
                fs.mkdirSync(dir, { recursive: true });
                const id = require('node:crypto')
                  .createHash('sha256')
                  .update(`${spec.name}/${caso.id}`)
                  .digest('hex');
                fs.writeFileSync(
                  path.join(dir, `${id}.json`),
                  JSON.stringify(
                    redigirCorpo({ spec: spec.name, caso: caso.id, mensagens: corpo }, [
                      process.env.SMOKE_USER,
                      process.env.SMOKE_PASS,
                      obterAuth(),
                    ]),
                    null,
                    2,
                  ) + '\n',
                );
              }
            : undefined,
      }),
      progresso: gravar,
    });
    gravar({ ...resultado, alvo: url });
    process.exitCode = resultado.chamadas > 0 ? 0 : 3;
    if (
      resultado.celulas.some(
        (c) => c.veredito === 'nao_verificado' && c.detalhe !== 'fora da seleção',
      )
    )
      process.exitCode = 3;
    if (
      resultado.limpeza.length ||
      resultado.celulas.some((c) => ['recusado_provedor', 'recusado_local'].includes(c.veredito))
    )
      process.exitCode = 1;
  } catch {
    gravar({
      ...relatorio,
      erro: 'Configuração, login, catálogo ou executor indisponível. Nenhum resultado incompleto é aprovação.',
    });
    process.exitCode = 2;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (process.env.GITHUB_STEP_SUMMARY)
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, relatorioMarkdown(relatorio));
  }
  console.log(
    `Matriz: ${relatorio.celulas.length} células; reserva US$ ${relatorio.reservado.toFixed(6)}; saída ${process.exitCode}.`,
  );
}
main().catch(() => {
  console.error('Não foi possível gravar o relatório da matriz.');
  process.exitCode = 2;
});
