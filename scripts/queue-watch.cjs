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
 * Regra: uma run QUEUED há mais de QUEUED_STUCK_MIN, um JOB queued há mais
 * de QUEUED_STUCK_MIN dentro de uma run IN_PROGRESS, ou uma run IN_PROGRESS
 * há mais de PROGRESS_STUCK_MIN acende vermelho nomeando workflow e idade.
 * Os limites são calibrados pelo pico LEGÍTIMO observado: com um runner só,
 * o backlog do release v0.9.65 do erp deixou runs ~40 min na fila (18/10).
 * 60 min de fila é anormal; os timeouts dos workflows (5-25 min) matam
 * qualquer IN_PROGRESS legítima muito antes de 120 min.
 *
 * O job na fila é o caso do runner que morre NO MEIO de uma run: o primeiro
 * job rodou, a run virou in_progress, e o resto espera um runner que não
 * volta — pela regra da run só acenderia em 120 min. Um job dependente só
 * nasce (created_at) quando os `needs` dele terminam, então a idade dele é
 * fila de verdade, não espera pelos irmãos.
 *
 * A idade conta do início da TENTATIVA (run_started_at, que o re-run zera),
 * não do created_at: re-run de uma run de três dias estaria "na fila há
 * três dias" no primeiro minuto. E compara sem arredondar — Math.round
 * empurrava o limite real de 60 para 60,5 min.
 *
 * Limite inválido no env ("60m", "abc") falha alto, código 2: Number() daria
 * NaN, e `idade > NaN` é falso para sempre — o vigia calaria em silêncio.
 *
 * Saída: 0 fila saudável, 1 algo preso, 2 o vigia não conseguiu olhar.
 *
 * Roda no ubuntu-latest DE PROPÓSITO: este vigia tem que funcionar
 * justamente quando o self-hosted está morto. A última linha para ESTE
 * workflow é o email de Actions failure do GitHub. A prova é
 * scripts/queue-watch.selftest.cjs.
 */
const API = 'https://api.github.com';

/** Minutos de env[nome]; ausente ou vazio cai no padrão, inválido lança. */
function limitOf(env, nome, padrao) {
  const bruto = env[nome];
  if (bruto === undefined || bruto === '') return padrao;
  const texto = String(bruto).trim();
  if (!/^\d+(\.\d+)?$/.test(texto) || !(Number(texto) > 0)) {
    throw new Error(
      `${nome}="${bruto}" não é um número positivo de minutos (ex.: ${padrao}); ` +
        'sem limite válido o vigia calaria em silêncio',
    );
  }
  return Number(texto);
}

/** Todas as páginas de `url`, juntando body[key]; resposta fora da forma lança com a URL. */
async function paginate(url, key, { token, fetchImpl }) {
  const items = [];
  while (url) {
    const res = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!res.ok) throw new Error(`GitHub ${res.status} em ${url}`);
    let body;
    try {
      body = await res.json();
    } catch {
      throw new Error(`GitHub ${res.status} sem JSON em ${url}`);
    }
    if (!Array.isArray(body?.[key])) {
      throw new Error(`GitHub ${res.status} sem ${key} em ${url}`);
    }
    items.push(...body[key]);
    url = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') || '')?.[1];
  }
  return items;
}

/** Minutos desde `iso`, sem arredondar; data ausente ou ilegível lança. */
function ageMin(iso, now, onde) {
  const age = (now - Date.parse(iso)) / 60000;
  if (!Number.isFinite(age)) throw new Error(`sem data utilizável (${iso}) em ${onde}`);
  return age;
}

const fmt = (min) => min.toFixed(1);

/** Linhas de alarme, uma por run ou job preso. */
async function findStuck({ repo, token, limits, now, fetchImpl }) {
  const get = (url, key) => paginate(url, key, { token, fetchImpl });
  const runs = (status) =>
    get(`${API}/repos/${repo}/actions/runs?status=${status}&per_page=50`, 'workflow_runs');
  const stuck = [];
  for (const run of await runs('queued')) {
    const age = ageMin(run.run_started_at || run.created_at, now, run.html_url);
    if (age > limits.queued)
      stuck.push(
        `QUEUED há ${fmt(age)} min (limite ${limits.queued}): ${run.name} — ${run.html_url}`,
      );
  }
  for (const run of await runs('in_progress')) {
    const age = ageMin(run.run_started_at || run.created_at, now, run.html_url);
    if (age > limits.progress)
      stuck.push(
        `IN_PROGRESS há ${fmt(age)} min (limite ${limits.progress}): ${run.name} — ${run.html_url}`,
      );
    const jobs = await get(
      `${API}/repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
      'jobs',
    );
    for (const job of jobs) {
      if (job.status !== 'queued') continue;
      const jobAge = ageMin(job.created_at || job.started_at, now, job.html_url);
      if (jobAge > limits.queued)
        stuck.push(
          `job QUEUED há ${fmt(jobAge)} min (limite ${limits.queued}) na run IN_PROGRESS ` +
            `${run.name}: ${job.name} — ${job.html_url}`,
        );
    }
  }
  return stuck;
}

/** Código de saída: 0 saudável, 1 preso, 2 não conseguiu olhar. */
async function main({ env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const repo = env.REPO;
  const token = env.GITHUB_TOKEN;
  if (!repo || !token) {
    console.error('REPO e GITHUB_TOKEN são obrigatórios');
    return 2;
  }
  let stuck;
  try {
    const limits = {
      queued: limitOf(env, 'QUEUED_STUCK_MIN', 60),
      progress: limitOf(env, 'PROGRESS_STUCK_MIN', 120),
    };
    stuck = await findStuck({ repo, token, limits, now, fetchImpl });
    if (stuck.length === 0) {
      console.log(
        `fila saudável: nada queued > ${limits.queued} min (run ou job) nem ` +
          `in_progress > ${limits.progress} min`,
      );
      return 0;
    }
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  for (const line of stuck) console.error(line);
  console.error(
    `\n${stuck.length} run(s)/job(s) preso(s). Se o labschat-ci-1 estiver offline, é o runner ` +
      `self-hosted do servidor — systemctl status actions.runner.TheCapybaraLabs.labschat-ci-1. ` +
      `Outubro/2026: uma semana de fila silenciosa virou 10 mil minutos hosted.`,
  );
  return 1;
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err.message);
      process.exit(2);
    },
  );
}

module.exports = { limitOf, paginate, ageMin, findStuck, main };
