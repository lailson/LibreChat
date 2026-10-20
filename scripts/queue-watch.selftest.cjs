#!/usr/bin/env node
/**
 * Prova do vigia da fila (scripts/queue-watch.cjs).
 *
 * O vigia só fala quando algo quebrou, então um vigia que passou a calar
 * parece um vigia de fila saudável. Cada caso roda o script DE VERDADE num
 * processo filho, com `fetch` e `Date.now` trocados por um preload que serve
 * respostas fixas da API do GitHub por URL exata, e afere código de saída e
 * CADA trecho esperado na saída. Rota não prevista reprova o caso, qualquer
 * que seja o código: uma consulta a mais é tão defeito quanto uma a menos,
 * e o vigia guarda o erro dela junto com os alarmes, saindo 1. As falhas vão para o
 * stderr, que o local-ci e o precheck deixam passar (o stdout eles calam).
 *
 * Os casos com "(controle)" provam o outro lado: sem eles, um vigia que
 * acende para tudo passaria nos casos de alarme.
 *
 *   node scripts/queue-watch.selftest.cjs
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const VIGIA = path.join(__dirname, 'queue-watch.cjs');
const REPO = 'acme/repo';
const BASE = `https://api.github.com/repos/${REPO}/actions`;
const NOW = Date.parse('2026-10-19T12:00:00Z');
const URL_QUEUED = `${BASE}/runs?status=queued&per_page=50`;
const URL_PROGRESS = `${BASE}/runs?status=in_progress&per_page=50`;
const urlJobs = (id) => `${BASE}/runs/${id}/jobs?filter=latest&per_page=100`;

/** ISO de `min` minutos antes de NOW. */
const antes = (min) => new Date(NOW - min * 60000).toISOString();

const run = (id, { criada, iniciada = criada, tentativa = 1 } = {}) => ({
  id,
  name: `wf-${id}`,
  html_url: `https://github.com/${REPO}/actions/runs/${id}`,
  run_attempt: tentativa,
  created_at: antes(criada),
  run_started_at: antes(iniciada),
});
/** Job criado há `criado` min; `iniciado`/`concluido` só para quem saiu da fila. */
const job = (id, status, criado, { iniciado, concluido } = {}) => ({
  id,
  name: `job-${id}`,
  status,
  html_url: `https://github.com/${REPO}/actions/runs/1/job/${id}`,
  created_at: antes(criado),
  started_at: antes(iniciado ?? criado),
  ...(concluido === undefined ? {} : { completed_at: antes(concluido) }),
});
const sem = (obj, chave) => {
  const copia = { ...obj };
  delete copia[chave];
  return copia;
};
const ok = (body, link) => ({ status: 200, body, link });

/** Rotas de uma fila: runs queued, runs in_progress e jobs por id de run. */
function fila({ queued = [], progress = [], jobs = {} } = {}) {
  const rotas = {
    [URL_QUEUED]: ok({ total_count: queued.length, workflow_runs: queued }),
    [URL_PROGRESS]: ok({ total_count: progress.length, workflow_runs: progress }),
  };
  for (const r of progress) rotas[urlJobs(r.id)] = ok({ jobs: jobs[r.id] || [] });
  return rotas;
}

const PRELOAD = `
const fx = JSON.parse(require('fs').readFileSync(process.env.QW_FIXTURE, 'utf8'));
Date.now = () => fx.now;
globalThis.fetch = async (url) => {
  const r = fx.rotas[url];
  if (!r) throw new Error('rota não prevista: ' + url);
  if (r.rede) throw new Error('ECONNRESET');
  return {
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    headers: { get: (h) => (h.toLowerCase() === 'link' ? r.link || null : null) },
    json: async () => (typeof r.body === 'string' ? JSON.parse(r.body) : r.body),
  };
};
`;

const CASOS = [
  {
    nome: 'fila saudável (controle)',
    rotas: fila({
      queued: [run(10, { criada: 5 })],
      progress: [run(11, { criada: 20 })],
      jobs: { 11: [job(1, 'in_progress', 19), job(2, 'queued', 10)] },
    }),
    codigo: 0,
    saida: 'fila saudável',
  },
  {
    nome: 'run queued há 90 min acende (controle)',
    rotas: fila({ queued: [run(10, { criada: 90 })] }),
    codigo: 1,
    saida: 'QUEUED há 90',
  },
  {
    nome: 're-run de run antiga conta do início da tentativa, não do created_at',
    rotas: fila({ queued: [run(10, { criada: 3 * 24 * 60, iniciada: 5, tentativa: 2 })] }),
    codigo: 0,
    saida: 'fila saudável',
  },
  {
    nome: 're-run parado na fila há 70 min acende (controle)',
    rotas: fila({ queued: [run(10, { criada: 3 * 24 * 60, iniciada: 70, tentativa: 2 })] }),
    codigo: 1,
    saida: 'QUEUED há 70',
  },
  {
    nome: 'job queued há 70 min em run in_progress acende pelo limite de fila',
    rotas: fila({
      progress: [run(11, { criada: 75 })],
      jobs: { 11: [job(1, 'completed', 75), job(2, 'queued', 70)] },
    }),
    codigo: 1,
    saida:
      'job QUEUED com a run parada há 70 min 0 s (limite 60 min) na run IN_PROGRESS wf-11: job-2',
  },
  {
    nome: 'perna da matriz atrás das irmãs, com a run andando, não acende',
    // Runner único: as quatro nasceram juntas há 90 min e rodam uma por vez.
    rotas: fila({
      progress: [run(11, { criada: 120 })],
      jobs: {
        11: [
          job(1, 'completed', 90, { iniciado: 90, concluido: 65 }),
          job(2, 'completed', 90, { iniciado: 65, concluido: 40 }),
          job(3, 'in_progress', 90, { iniciado: 40 }),
          job(4, 'queued', 90),
        ],
      },
    }),
    codigo: 0,
    saida: 'fila saudável',
  },
  {
    nome: 'perna da matriz com a run parada há 65 min acende (runner morto)',
    rotas: fila({
      progress: [run(11, { criada: 115 })],
      jobs: {
        11: [job(1, 'completed', 90, { iniciado: 90, concluido: 65 }), job(4, 'queued', 90)],
      },
    }),
    codigo: 1,
    saida: 'job QUEUED com a run parada há 65 min 0 s',
  },
  {
    nome: 'irmão ainda na fila não conta como movimento da run',
    // started_at de job queued é a data de criação, não início de execução.
    rotas: fila({
      progress: [run(11, { criada: 75 })],
      jobs: { 11: [job(2, 'queued', 70), job(3, 'queued', 10)] },
    }),
    codigo: 1,
    saida: 'job-2',
  },
  {
    nome: 'job atrás de irmão em execução há 70 min não acende (é o limite da run)',
    rotas: fila({
      progress: [run(11, { criada: 75 })],
      jobs: { 11: [job(1, 'in_progress', 75, { iniciado: 70 }), job(2, 'queued', 70)] },
    }),
    codigo: 0,
    saida: 'fila saudável',
  },
  {
    nome: 'run in_progress mais nova que o limite de fila nem consulta os jobs',
    // Sem rota de jobs: consultar reprova o caso.
    rotas: (() => {
      const r = fila({ progress: [run(11, { criada: 50 })] });
      delete r[urlJobs(11)];
      return r;
    })(),
    codigo: 0,
    saida: 'fila saudável',
  },
  {
    nome: 'rota fora do fixture aparece na saída mesmo com alarme (controle da prova)',
    // A rota de jobs some do fixture: o vigia sai 1 pelo alarme, e é o texto
    // "rota não prevista" na saída que permite à prova reprovar consulta a mais.
    rotas: (() => {
      const r = fila({ queued: [run(10, { criada: 90 })], progress: [run(11, { criada: 70 })] });
      delete r[urlJobs(11)];
      return r;
    })(),
    codigo: 1,
    saida: ['QUEUED há 90', 'não consegui olhar: GitHub sem resposta em'],
    esperaRotaNaoPrevista: true,
  },
  {
    nome: 'QUEUED_STUCK_MIN só de espaços cai no padrão (controle)',
    env: { QUEUED_STUCK_MIN: '   ' },
    rotas: fila({ queued: [run(10, { criada: 40 })] }),
    codigo: 0,
    saida: 'nada queued > 60 min',
  },
  {
    nome: 'job sem created_at usa started_at',
    rotas: fila({
      progress: [run(11, { criada: 75 })],
      jobs: { 11: [sem(job(2, 'queued', 70), 'created_at')] },
    }),
    codigo: 1,
    saida: 'job QUEUED com a run parada há 70 min',
  },
  {
    nome: 'job queued há 50 min em run in_progress não acende (controle)',
    rotas: fila({
      progress: [run(11, { criada: 75 })],
      jobs: { 11: [job(2, 'queued', 50), job(3, 'in_progress', 70)] },
    }),
    codigo: 0,
    saida: 'fila saudável',
  },
  {
    nome: 'run in_progress há 130 min acende (controle)',
    rotas: fila({ progress: [run(11, { criada: 130 })] }),
    codigo: 1,
    saida: 'IN_PROGRESS há 130',
  },
  {
    nome: 'QUEUED_STUCK_MIN="60m" falha alto',
    env: { QUEUED_STUCK_MIN: '60m' },
    rotas: fila({ queued: [run(10, { criada: 90 })] }),
    codigo: 2,
    saida: 'QUEUED_STUCK_MIN="60m" não é um número positivo',
  },
  {
    nome: 'PROGRESS_STUCK_MIN="abc" falha alto',
    env: { PROGRESS_STUCK_MIN: 'abc' },
    rotas: fila(),
    codigo: 2,
    saida: 'PROGRESS_STUCK_MIN="abc"',
  },
  {
    nome: 'QUEUED_STUCK_MIN="0" falha alto',
    env: { QUEUED_STUCK_MIN: '0' },
    rotas: fila(),
    codigo: 2,
    saida: 'QUEUED_STUCK_MIN="0"',
  },
  {
    nome: 'QUEUED_STUCK_MIN="30" vale (controle)',
    env: { QUEUED_STUCK_MIN: '30' },
    rotas: fila({ queued: [run(10, { criada: 40 })] }),
    codigo: 1,
    saida: 'QUEUED há 40',
  },
  {
    nome: 'QUEUED_STUCK_MIN vazio cai no padrão (controle)',
    env: { QUEUED_STUCK_MIN: '' },
    rotas: fila({ queued: [run(10, { criada: 40 })] }),
    codigo: 0,
    saida: 'nada queued > 60 min',
  },
  {
    nome: 'resposta sem workflow_runs falha com a URL',
    rotas: { ...fila(), [URL_QUEUED]: ok({ message: 'Server Error' }) },
    codigo: 2,
    saida: `sem workflow_runs em ${URL_QUEUED}`,
  },
  {
    nome: 'resposta sem JSON falha com a URL',
    rotas: { ...fila(), [URL_QUEUED]: ok('<html>unicorn</html>') },
    codigo: 2,
    saida: `sem JSON em ${URL_QUEUED}: `,
  },
  {
    nome: 'falha de rede falha com a URL',
    rotas: { ...fila(), [URL_QUEUED]: { rede: true } },
    codigo: 2,
    saida: `GitHub sem resposta em ${URL_QUEUED}: ECONNRESET`,
  },
  {
    nome: 'consulta de jobs que falha não cala a run presa',
    rotas: {
      ...fila({ queued: [run(10, { criada: 90 })], progress: [run(11, { criada: 70 })] }),
      [urlJobs(11)]: { status: 404, body: {} },
    },
    codigo: 1,
    saida: ['QUEUED há 90 min 0 s', `não consegui olhar: GitHub 404 em ${urlJobs(11)}`],
  },
  {
    nome: 'run sem run_started_at usa created_at',
    rotas: fila({ queued: [sem(run(10, { criada: 90 }), 'run_started_at')] }),
    codigo: 1,
    saida: 'QUEUED há 90 min',
  },
  {
    nome: 'data ilegível falha alto',
    rotas: fila({ queued: [{ ...run(10, { criada: 5 }), run_started_at: 'ontem' }] }),
    codigo: 2,
    saida: 'sem data utilizável (ontem) em https://github.com/acme/repo/actions/runs/10',
  },
  {
    nome: 'resposta de jobs sem jobs falha com a URL',
    rotas: { ...fila({ progress: [run(11, { criada: 70 })] }), [urlJobs(11)]: ok({}) },
    codigo: 2,
    saida: `sem jobs em ${urlJobs(11)}`,
  },
  {
    nome: 'HTTP 502 falha com a URL',
    rotas: { ...fila(), [URL_PROGRESS]: { status: 502, body: {} } },
    codigo: 2,
    saida: `GitHub 502 em ${URL_PROGRESS}`,
  },
  {
    nome: '60,3 min passa do limite de 60 (sem arredondar)',
    rotas: fila({ queued: [run(10, { criada: 60.3 })] }),
    codigo: 1,
    saida: 'QUEUED há 60 min 18 s (limite 60 min)',
  },
  {
    nome: 'exatamente 60 min não passa do limite (controle)',
    rotas: fila({ queued: [run(10, { criada: 60 })] }),
    codigo: 0,
    saida: 'fila saudável',
  },
  {
    nome: 'segunda página é lida (controle)',
    rotas: {
      ...fila(),
      [URL_QUEUED]: ok(
        { workflow_runs: [run(10, { criada: 5 })] },
        `<${BASE}/runs?status=queued&per_page=50&page=2>; rel="next"`,
      ),
      [`${BASE}/runs?status=queued&per_page=50&page=2`]: ok({
        workflow_runs: [run(12, { criada: 90 })],
      }),
    },
    codigo: 1,
    saida: 'wf-12',
  },
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-watch-selftest-'));
const preload = path.join(dir, 'preload.cjs');
fs.writeFileSync(preload, PRELOAD);

let falhas = 0;
try {
  CASOS.forEach((caso, i) => {
    const fixture = path.join(dir, `caso-${i}.json`);
    fs.writeFileSync(fixture, JSON.stringify({ now: NOW, rotas: caso.rotas }));
    const env = { PATH: process.env.PATH, REPO, GITHUB_TOKEN: 'x', QW_FIXTURE: fixture };
    const r = spawnSync(process.execPath, ['-r', preload, VIGIA], {
      env: { ...env, ...caso.env },
      encoding: 'utf8',
      timeout: 15000,
    });
    const saida = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    const motivos = [];
    if (r.error) motivos.push(`o filho não rodou: ${r.error.message}`);
    if (r.status !== caso.codigo) motivos.push(`saiu ${r.status}, esperado ${caso.codigo}`);
    if (saida.includes('rota não prevista') !== Boolean(caso.esperaRotaNaoPrevista))
      motivos.push(
        caso.esperaRotaNaoPrevista
          ? 'a rota não prevista sumiu da saída'
          : 'consultou rota não prevista',
      );
    for (const trecho of [caso.saida].flat())
      if (!saida.includes(trecho)) motivos.push(`sem "${trecho}"`);
    if (motivos.length === 0) {
      console.log(`  ok    ${caso.nome}`);
    } else {
      falhas++;
      console.error(`::error::queue-watch selftest: ${caso.nome} — ${motivos.join('; ')}`);
      console.error(saida.replace(/^/gm, '        '));
    }
  });
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

if (falhas) {
  console.error(`\n${falhas} de ${CASOS.length} caso(s) falharam`);
  process.exit(1);
}
console.log(`\n${CASOS.length} casos ok`);
