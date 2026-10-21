#!/usr/bin/env node
/**
 * Uma run com sentinelas por alvo, com a URL NORMALIZADA.
 *
 * O grupo de concurrency do labschat-browser-smoke.yml já serializa as runs
 * com sentinelas da mesma URL, mas a chave é a URL crua: o Actions não tem
 * função de minúsculas, então `https://App.labschat.ai/` e
 * `https://app.labschat.ai` caem em grupos diferentes e rodariam juntas na
 * mesma conta de smoke — mensagens em paralelo e provisões uma por cima da
 * outra. Este passo fecha a lacuna: lista as runs deste workflow em andamento
 * ou na fila e recusa (saída 2) se uma MAIS ANTIGA, com sentinelas, mira o
 * mesmo alvo normalizado. A mais antiga segue; a mais nova recusa.
 *
 * Sem SMOKE_SENTINELAS sai 0 na hora: run sem sentinelas não disputa nada.
 * API que não responde também é saída 2 — sem prova de exclusividade, a
 * passagem não roda.
 *
 * Env: SMOKE_SENTINELAS · URL_ALVO · GH_TOKEN · GITHUB_REPOSITORY ·
 *      GITHUB_RUN_ID · GITHUB_API_URL
 */
const { runQueImpede, normalizarUrl } = require('./lib/sentinelas.cjs');

const WORKFLOW = 'labschat-browser-smoke.yml';

async function get(caminho) {
  const base = process.env.GITHUB_API_URL || 'https://api.github.com';
  const resp = await fetch(`${base}${caminho}`, {
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(20000),
  });
  if (!resp.ok) {
    throw new Error(`GET ${caminho} respondeu ${resp.status}`);
  }
  return resp.json();
}

(async () => {
  if (!String(process.env.SMOKE_SENTINELAS ?? '').trim()) {
    return;
  }
  const repo = process.env.GITHUB_REPOSITORY;
  const proprioId = process.env.GITHUB_RUN_ID;
  const url = normalizarUrl(process.env.URL_ALVO);
  const runs = [];
  for (const status of ['in_progress', 'queued']) {
    const r = await get(
      `/repos/${repo}/actions/workflows/${WORKFLOW}/runs?status=${status}&per_page=50`,
    );
    for (const run of r.workflow_runs ?? []) {
      if (Number(run.id) >= Number(proprioId)) {
        continue;
      }
      // Jobs ainda não criados (run recém-enfileirada) deixam a lista vazia:
      // conta como "pode ter sentinelas", que é o lado seguro.
      const j = await get(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=20`);
      const nomes = (j.jobs ?? []).map((x) => x.name);
      runs.push({
        id: run.id,
        display_title: run.display_title,
        jobs: nomes.length > 0 ? nomes : ['(sem jobs ainda: tratada como sentinelas)'],
        html_url: run.html_url,
      });
    }
  }
  const impede = runQueImpede({ proprioId, url, runs });
  if (impede) {
    console.error(
      `smoke-exclusivo: recuso rodar os sentinelas em ${url} — a run ${impede.html_url} ` +
        `("${impede.display_title}"), mais antiga, mira o mesmo alvo. Rode de novo quando ela terminar.`,
    );
    process.exitCode = 2;
    return;
  }
  console.log(`smoke-exclusivo: nenhuma outra run com sentinelas em ${url}`);
})().catch((e) => {
  console.error(`smoke-exclusivo: não deu para conferir a exclusividade — ${e.message}`);
  process.exitCode = 2;
});
