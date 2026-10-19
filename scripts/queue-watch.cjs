#!/usr/bin/env node
/*
 * Vigia da fila do runner — o outro lado do custo de outubro/2026.
 *
 * O padrão: os runners self-hosted caíram no fim de semana de 04-05/10 e
 * NADA avisou por uma semana. Os jobs ficaram presos na fila esperando
 * runner (runs canceladas 24 h depois, a mais antiga esperando desde 08/10),
 * enquanto o que rodou caiu no ubuntu-latest pago — 10.139 min cobráveis
 * até 18/10, com pico de 2.486 min num dia só. Um job que olhasse a fila
 * teria acendido em 30 minutos.
 *
 * Regra: uma run QUEUED há mais de QUEUED_STUCK_MIN, ou IN_PROGRESS há mais
 * de PROGRESS_STUCK_MIN, acende vermelho nomeando workflow e idade. Os
 * limites são calibrados pelo pico LEGÍTIMO observado: com um runner só, o
 * backlog do release v0.9.65 do erp deixou runs ~40 min na fila (18/10).
 * 60 min de fila é anormal; os timeouts dos workflows (5-25 min) matam
 * qualquer IN_PROGRESS legítima muito antes de 120 min.
 *
 * Roda no ubuntu-latest DE PROPÓSITO: este vigia tem que funcionar
 * justamente quando o self-hosted está morto. A última linha para ESTE
 * workflow é o email de Actions failure do GitHub.
 */
const QUEUED_STUCK_MIN = Number(process.env.QUEUED_STUCK_MIN || 60);
const PROGRESS_STUCK_MIN = Number(process.env.PROGRESS_STUCK_MIN || 120);
const REPO = process.env.REPO;
const token = process.env.GITHUB_TOKEN;

if (!REPO || !token) {
  console.error('REPO e GITHUB_TOKEN são obrigatórios');
  process.exit(2);
}

async function list(status) {
  const runs = [];
  let url = `https://api.github.com/repos/${REPO}/actions/runs?status=${status}&per_page=50`;
  while (url) {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!res.ok) throw new Error(`GitHub ${res.status} listando runs ${status}`);
    const body = await res.json();
    runs.push(...body.workflow_runs);
    url = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') || '')?.[1];
  }
  return runs;
}

const ageMin = (iso, now) => Math.round((now - Date.parse(iso)) / 60000);

(async () => {
  const now = Date.now();
  const stuck = [];
  for (const run of await list('queued')) {
    const age = ageMin(run.created_at, now);
    if (age > QUEUED_STUCK_MIN)
      stuck.push(
        `QUEUED há ${age} min (limite ${QUEUED_STUCK_MIN}): ${run.name} — ${run.html_url}`,
      );
  }
  for (const run of await list('in_progress')) {
    const age = ageMin(run.run_started_at || run.created_at, now);
    if (age > PROGRESS_STUCK_MIN)
      stuck.push(
        `IN_PROGRESS há ${age} min (limite ${PROGRESS_STUCK_MIN}): ${run.name} — ${run.html_url}`,
      );
  }

  if (stuck.length === 0) {
    console.log(
      `fila saudável: nada queued > ${QUEUED_STUCK_MIN} min nem in_progress > ${PROGRESS_STUCK_MIN} min`,
    );
    return;
  }
  for (const line of stuck) console.error(line);
  console.error(
    `\n${stuck.length} run(s) presa(s). Se o labschat-ci-1 estiver offline, é o runner ` +
      `self-hosted do servidor — systemctl status actions.runner.TheCapybaraLabs.labschat-ci-1. ` +
      `Outubro/2026: uma semana de fila silenciosa virou 10 mil minutos hosted.`,
  );
  process.exit(1);
})().catch((err) => {
  console.error(err.message);
  process.exit(2);
});
