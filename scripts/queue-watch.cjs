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
 * 60 min de fila é anormal; os timeouts dos workflows (5-30 min) matam
 * qualquer IN_PROGRESS legítima muito antes de 120 min.
 *
 * O job na fila é o caso do runner que morre NO MEIO de uma run: o primeiro
 * job rodou, a run virou in_progress, e o resto espera um runner que não
 * volta — pela regra da run só acenderia em 120 min. A idade do job conta
 * do último MOVIMENTO da run (o created_at dele, ou o started_at/completed_at
 * mais recente de um irmão que já saiu da fila), não do created_at sozinho:
 * irmãos nascem juntos quando o mesmo `needs` termina, e com um runner só a
 * última perna da matriz espera a execução das outras — fila legítima de
 * mais de 60 min. Um irmão em execução conta como movimento AGORA: o runner
 * está vivo, e job pendurado é assunto do PROGRESS_STUCK_MIN da run. Enquanto
 * a run anda, nada acende; runner morto para a run. Run mais nova que o
 * limite de fila nem tem os jobs consultados: nenhum job dela tem como
 * passar dele.
 *
 * A idade da run conta do início da TENTATIVA (run_started_at, que o re-run
 * zera), não do created_at: re-run de uma run de três dias estaria "na fila
 * há três dias" no primeiro minuto. E compara em segundos inteiros, a
 * resolução das datas da API — Math.round em minutos empurrava o limite real
 * de 60 para 60,5 min — e a mensagem mostra o mesmo número que foi comparado.
 *
 * Limite inválido no env ("60m", "abc") falha alto, código 2: Number() daria
 * NaN, e `idade > NaN` é falso para sempre — o vigia calaria em silêncio.
 *
 * Saída: 0 fila saudável, 1 algo preso, 2 o vigia não conseguiu olhar. Uma
 * consulta que falha não descarta o que as outras acharam: cada alarme e
 * cada erro sai na hora em que aparece (o job de 5 min que estoura não leva
 * os já achados junto), e o código é 1 se houver alarme.
 *
 * Roda no ubuntu-latest DE PROPÓSITO: este vigia tem que funcionar
 * justamente quando o self-hosted está morto. A última linha para ESTE
 * workflow é o email de Actions failure do GitHub. A prova é
 * scripts/queue-watch.selftest.cjs.
 */
const API = 'https://api.github.com';
/** Prazo por requisição: abaixo dos 5 min do job, para o erro sair com a URL. */
const FETCH_TIMEOUT_MS = 30000;

/** Minutos de env[nome]; ausente ou vazio (só espaços inclusive) cai no padrão, inválido lança. */
function limitOf(env, nome, padrao) {
  const bruto = env[nome];
  const texto = bruto === undefined ? '' : String(bruto).trim();
  if (texto === '') return padrao;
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
    let res;
    try {
      res = await fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      throw new Error(`GitHub sem resposta em ${url}: ${err.message}`);
    }
    if (!res.ok) throw new Error(`GitHub ${res.status} em ${url}`);
    let body;
    try {
      body = await res.json();
    } catch (err) {
      throw new Error(`GitHub ${res.status} sem JSON em ${url}: ${err.message}`);
    }
    if (!Array.isArray(body?.[key])) {
      throw new Error(`GitHub ${res.status} sem ${key} em ${url}`);
    }
    items.push(...body[key]);
    url = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') || '')?.[1];
  }
  return items;
}

/** Milissegundos de `iso`; data ausente ou ilegível lança. */
function timeOf(iso, onde) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) throw new Error(`sem data utilizável (${iso}) em ${onde}`);
  return t;
}

/** Segundos inteiros desde `desde` (ms), a resolução das datas da API. */
const ageSec = (desde, now) => Math.floor((now - desde) / 1000);

/** Passou do limite em minutos? Comparado em segundos, sem arredondar o limite. */
const over = (sec, limitMin) => sec > limitMin * 60;

const fmt = (sec) => `${Math.floor(sec / 60)} min ${sec % 60} s`;

/**
 * Último movimento da run: o created_at do job, o início/fim de um irmão fora
 * da fila, ou `now` se um irmão está rodando.
 */
function lastMoveOf(job, jobs, now) {
  let t = timeOf(job.created_at || job.started_at, job.html_url);
  for (const irmao of jobs) {
    if (irmao.status === 'queued') continue;
    if (irmao.status === 'in_progress') return now;
    for (const iso of [irmao.started_at, irmao.completed_at]) {
      const m = iso ? Date.parse(iso) : NaN;
      if (Number.isFinite(m) && m > t) t = m;
    }
  }
  return t;
}

/**
 * { stuck, errors }: uma linha por run ou job preso, e por consulta que falhou.
 * `report` recebe cada linha na hora em que ela aparece.
 */
async function findStuck({ repo, token, limits, now, fetchImpl, report = () => {} }) {
  const get = (url, key) => paginate(url, key, { token, fetchImpl });
  const stuck = [];
  const errors = [];
  const alarma = (line) => {
    stuck.push(line);
    report(line);
  };
  /** Roda `fn`; se lançar, guarda o erro e devolve `vazio` — uma falha não cala as outras. */
  const tenta = async (fn, vazio) => {
    try {
      return await fn();
    } catch (err) {
      errors.push(err.message);
      report(`não consegui olhar: ${err.message}`);
      return vazio;
    }
  };
  const runs = (status) =>
    tenta(
      () => get(`${API}/repos/${repo}/actions/runs?status=${status}&per_page=50`, 'workflow_runs'),
      [],
    );

  for (const run of await runs('queued')) {
    await tenta(() => {
      const age = ageSec(timeOf(run.run_started_at || run.created_at, run.html_url), now);
      if (over(age, limits.queued))
        alarma(
          `QUEUED há ${fmt(age)} (limite ${limits.queued} min): ${run.name} — ${run.html_url}`,
        );
    });
  }
  for (const run of await runs('in_progress')) {
    await tenta(async () => {
      const age = ageSec(timeOf(run.run_started_at || run.created_at, run.html_url), now);
      if (over(age, limits.progress))
        alarma(
          `IN_PROGRESS há ${fmt(age)} (limite ${limits.progress} min): ${run.name} — ${run.html_url}`,
        );
      if (!over(age, limits.queued)) return;
      const jobs = await get(
        `${API}/repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
        'jobs',
      );
      for (const job of jobs) {
        if (job.status !== 'queued') continue;
        const parada = ageSec(lastMoveOf(job, jobs, now), now);
        if (over(parada, limits.queued))
          alarma(
            `job QUEUED com a run parada há ${fmt(parada)} (limite ${limits.queued} min) ` +
              `na run IN_PROGRESS ${run.name}: ${job.name} — ${job.html_url}`,
          );
      }
    });
  }
  return { stuck, errors };
}

/** Código de saída: 0 saudável, 1 preso, 2 não conseguiu olhar. */
async function main({ env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const repo = env.REPO;
  const token = env.GITHUB_TOKEN;
  if (!repo || !token) {
    console.error('REPO e GITHUB_TOKEN são obrigatórios');
    return 2;
  }
  let limits;
  try {
    limits = {
      queued: limitOf(env, 'QUEUED_STUCK_MIN', 60),
      progress: limitOf(env, 'PROGRESS_STUCK_MIN', 120),
    };
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  const report = (line) => console.error(line);
  const { stuck, errors } = await findStuck({ repo, token, limits, now, fetchImpl, report });
  if (stuck.length === 0 && errors.length === 0) {
    console.log(
      `fila saudável: nada queued > ${limits.queued} min (run ou job) nem ` +
        `in_progress > ${limits.progress} min`,
    );
    return 0;
  }
  if (stuck.length === 0) return 2;
  console.error(
    `\n${stuck.length} alarme(s) de fila. Se o labschat-ci-1 estiver offline, é o runner ` +
      `self-hosted do servidor — systemctl status actions.runner.TheCapybaraLabs.labschat-ci-1. ` +
      `Online e mesmo assim parado: job [self-hosted, labschat, trusted] só roda nele — ` +
      `confira se ele ainda tem o rótulo trusted. Job in_progress que não anda pode estar ` +
      `no thereza-wsl (máquina pessoal, best-effort) dormindo: cancele e rode de novo. ` +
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

module.exports = { limitOf, paginate, lastMoveOf, findStuck, main };
