#!/usr/bin/env node
/**
 * Prova do gate de procedência (scripts/provenance-gate.cjs).
 *
 * Um gate que passou a aprovar tudo parece um main saudável, então cada caso
 * monta um GitHub falso em memória (commits, PRs, checks, issues) atrás do
 * `fetch`, roda o gate DE VERDADE pelo `main()` e afere o código de saída, as
 * escritas na API e a saída. Rota não prevista responde 599 e o gate tem de
 * sair 2 (falha fechado), nunca 0. Os casos "(controle)" provam o outro lado:
 * sem eles, um gate que reprova tudo passaria nos casos de reprovação.
 *
 *   node --test scripts/provenance-gate.selftest.cjs
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { main, ZERO_SHA } = require('./provenance-gate.cjs');

const REPO = 'acme/repo';
const API = `https://api.github.com/repos/${REPO}`;
const NOW = Date.parse('2026-10-27T12:00:00Z');
const OWNER = 'lailson';
const REQUIRED = ['lint'];

/** SHA de 40 hex derivado do nome, para o caso ler como texto. */
const sha = (nome) => Buffer.from(nome).toString('hex').padEnd(40, '0').slice(0, 40);
const at = (min) => new Date(NOW + min * 60000).toISOString();

/**
 * GitHub falso. `state` descreve o mundo; devolve { fetchImpl, writes, calls }.
 * commits: { sha: { parents, tree, message, date } }; pulls: [{ number, ... }]
 * com `commits` (SHAs que a API associa à PR); checks/statuses: { headSha: [...] }.
 * `pageSize`: as listagens saem em páginas desse tamanho, com o `link` rel="next"
 * da API real (sem ele, uma página só).
 */
function fakeGitHub(state) {
  const writes = [];
  const calls = [];
  const s = {
    branch: 'main',
    head: null,
    pulls: [],
    checks: {},
    statuses: {},
    issues: [],
    runs: [],
    workflow: { state: 'active', created_at: at(-60 * 24 * 30) },
    compare: {},
    deny: {},
    ...state,
  };
  let nextCommit = 0;
  let nextIssue = 100;

  /**
   * A run como o GitHub a mostra: sem estado explícito no fixture, ela conclui
   * quando os jobs da tentativa concluem (failure se algum falhou, cancelled se
   * algum foi cancelado), e o updated_at é o fim do último. Fixture com
   * `status` (startup_failure, fila) fica como está.
   */
  function comEstado(wr, headSha) {
    if (wr.status) return wr;
    const ids = s.actionsJobs?.[`${wr.id}:${wr.run_attempt || 1}`]?.map((j) => String(j.id));
    const jobs = (s.checks[headSha] || []).filter((c) => {
      const [, run, job] = /\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(c.details_url || '') || [];
      return run === String(wr.id) && (!ids || ids.includes(job));
    });
    if (jobs.length === 0) return { ...wr, status: 'queued', conclusion: null };
    if (jobs.some((c) => c.status !== 'completed')) {
      return { ...wr, status: 'in_progress', conclusion: null };
    }
    const fim = Math.max(...jobs.map((c) => Date.parse(c.completed_at)));
    let conclusion = 'success';
    if (jobs.some((c) => c.conclusion === 'cancelled')) conclusion = 'cancelled';
    if (jobs.some((c) => ['failure', 'timed_out'].includes(c.conclusion))) conclusion = 'failure';
    return { ...wr, status: 'completed', conclusion, updated_at: new Date(fim).toISOString() };
  }

  const json = (status, body, link = '') => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (h.toLowerCase() === 'link' ? link : null) },
    text: async () => JSON.stringify(body),
  });

  async function fetchImpl(url, { method = 'GET', body } = {}) {
    calls.push(`${method} ${url.replace(API, '')}`);
    // A página sai da rota: as regras abaixo casam a listagem sem ela.
    const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] || 1);
    const semPagina = url.replace(/&page=\d+/, '');
    const route = `${method} ${semPagina.replace(API, '')}`;
    // Uma listagem: a página `page` de `items` (dentro de `key`, se houver).
    const pagina = (items, key = null) => {
      const tam = s.pageSize || Infinity;
      const chunk = items.slice((page - 1) * tam, page * tam);
      const link = page * tam < items.length ? `<${semPagina}&page=${page + 1}>; rel="next"` : '';
      return json(200, key ? { [key]: chunk } : chunk, link);
    };
    const data = body ? JSON.parse(body) : null;
    if (s.deny[route.split('?')[0]]) return json(...s.deny[route.split('?')[0]]);
    let m;
    if (route === 'GET ') return json(200, { default_branch: s.branch });
    if ((m = /^GET \/git\/commits\/(\w+)$/.exec(route))) {
      const c = s.commits[m[1]];
      if (!c) return json(404, { message: 'Not Found' });
      return json(200, {
        sha: m[1],
        message: c.message || `commit ${m[1].slice(0, 6)}`,
        tree: { sha: c.tree || `tree-${m[1]}` },
        parents: (c.parents || []).map((p) => ({ sha: p })),
        author: { email: c.authorEmail || 'dev@acme.dev' },
        committer: { date: c.date || at(-10), email: c.committerEmail || 'noreply@github.com' },
        verification: { verified: c.verified ?? true },
      });
    }
    if ((m = /^GET \/commits\/(\w+)\?per_page=1$/.exec(route))) {
      return json(200, { author: { login: s.commits[m[1]]?.authorLogin || 'dev' } });
    }
    if (route.startsWith(`GET /commits?sha=${s.branch}&since=`)) {
      // A listagem real traz data e pais; aqui, todos os commits do mundo
      // (o vigia completa um a um o que faltar).
      return pagina(
        Object.entries(s.commits).map(([x, c]) => ({
          sha: x,
          parents: (c.parents || []).map((p) => ({ sha: p })),
          commit: {
            message: c.message || `commit ${x.slice(0, 6)}`,
            committer: { date: c.date || at(-10), email: c.committerEmail || 'noreply@github.com' },
          },
        })),
      );
    }
    if (route === `GET /git/ref/heads/${s.branch}`) return json(200, { object: { sha: s.head } });
    if ((m = /^GET \/commits\/(\w+)\/pulls\?per_page=100$/.exec(route))) {
      // `pullsLate`: a associação commit→PR chega atrasada (consistência eventual)
      if (s.pullsLate > 0) {
        s.pullsLate--;
        return pagina([]);
      }
      const doCommit = s.pulls.filter((p) => p.commits.includes(m[1]));
      // `pullsStale`: a PR já vem associada, mas ainda sem merged_at e merge_commit_sha
      if (s.pullsStale > 0) {
        s.pullsStale--;
        return pagina(doCommit.map((p) => ({ ...p, merged_at: null, merge_commit_sha: null })));
      }
      return pagina(doCommit);
    }
    if ((m = /^GET \/pulls\/(\d+)$/.exec(route))) {
      const pr = s.pulls.find((p) => String(p.number) === m[1]);
      return pr ? json(200, pr) : json(404, { message: 'Not Found' });
    }
    if ((m = /^GET \/pulls\/(\d+)\/commits\?per_page=100$/.exec(route))) {
      return pagina(s.pullCommits?.[m[1]] || []);
    }
    if ((m = /^GET \/actions\/runs\?head_sha=(\w+)&per_page=100$/.exec(route))) {
      return pagina(
        (s.actionsRuns?.[m[1]] || []).map((wr) => comEstado(wr, m[1])),
        'workflow_runs',
      );
    }
    if ((m = /^GET \/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs\?per_page=100$/.exec(route))) {
      return pagina(s.actionsJobs?.[`${m[1]}:${m[2]}`] || [], 'jobs');
    }
    // `actionsAttempts`: { 'runId:n': a run como estava na tentativa n }
    if ((m = /^GET \/actions\/runs\/(\d+)\/attempts\/(\d+)$/.exec(route))) {
      const tentativa = s.actionsAttempts?.[`${m[1]}:${m[2]}`];
      if (!tentativa) return json(404, { message: 'Not Found' });
      const head = Object.keys(s.actionsRuns || {}).find((h) =>
        s.actionsRuns[h].some((wr) => String(wr.id) === m[1]),
      );
      return json(200, comEstado(tentativa, head));
    }
    if ((m = /^GET \/pulls\/(\d+)\/files\?per_page=100$/.exec(route))) {
      return pagina(s.files?.[m[1]] || []);
    }
    if ((m = /^GET \/commits\/(\w+)\/check-runs\?filter=all&per_page=100$/.exec(route))) {
      return pagina(s.checks[m[1]] || [], 'check_runs');
    }
    if ((m = /^GET \/commits\/(\w+)\/statuses\?per_page=100$/.exec(route))) {
      return pagina(s.statuses[m[1]] || []);
    }
    if ((m = /^GET \/compare\/(\w+)\.\.\.(\w+)\?per_page=100$/.exec(route))) {
      // Os commits de m[2] que m[1] não alcança, por todos os pais.
      const alcanca = (de) => {
        const vistos = new Set();
        for (const fila = [de]; fila.length; ) {
          const x = fila.pop();
          if (vistos.has(x) || !s.commits[x]) continue;
          vistos.add(x);
          fila.push(...(s.commits[x].parents || []));
        }
        return vistos;
      };
      const base = alcanca(m[1]);
      const doPush = [...alcanca(m[2])].filter((x) => !base.has(x));
      return pagina(
        doPush.map((x) => {
          const c = s.commits[x];
          return {
            sha: x,
            parents: (c.parents || []).map((p) => ({ sha: p })),
            commit: {
              message: c.message || `commit ${x.slice(0, 6)}`,
              author: { email: c.authorEmail || 'dev@acme.dev' },
              committer: { email: c.committerEmail || 'noreply@github.com' },
              verification: { verified: c.verified ?? true },
            },
          };
        }),
        'commits',
      );
    }
    if ((m = /^GET \/compare\/(\w+)\.\.\.(\w+)\?per_page=1$/.exec(route))) {
      return json(200, { status: s.compare[`${m[1]}...${m[2]}`] || 'diverged' });
    }
    if (route === 'POST /git/commits') {
      const novo = sha(`revert${nextCommit++}`);
      writes.push({ route, data });
      return json(201, { sha: novo });
    }
    if (route === 'POST /git/refs' || route.startsWith('PATCH /git/refs/')) {
      writes.push({ route, data });
      return json(201, {});
    }
    if (route === 'POST /pulls') {
      writes.push({ route, data });
      return json(201, { html_url: 'https://github.com/acme/repo/pull/900' });
    }
    if (route === 'POST /labels') return json(201, {});
    if (
      (m = /^GET \/issues\?state=(open|all)&labels=([^&]+)(?:&since=([^&]+))?&per_page=100$/.exec(
        route,
      ))
    ) {
      const label = decodeURIComponent(m[2]);
      // `since` filtra por updated_at, como a API; issue sem a data é de agora.
      const desde = m[3] ? Date.parse(decodeURIComponent(m[3])) : -Infinity;
      return pagina(
        s.issues.filter(
          (i) =>
            i.labels.includes(label) &&
            (m[1] === 'all' || i.state === 'open') &&
            Date.parse(i.updated_at || at(0)) >= desde,
        ),
      );
    }
    if (route === 'POST /issues') {
      writes.push({ route, data });
      const i = {
        ...data,
        user: { login: 'github-actions[bot]' }, // o gate abre com o GITHUB_TOKEN
        number: nextIssue++,
        state: 'open',
        html_url: `https://github.com/acme/repo/issues/${nextIssue}`,
      };
      s.issues.push(i);
      return json(201, i);
    }
    // `comments`: { número: [comentários] }, do mais velho para o mais novo
    if ((m = /^GET \/issues\/(\d+)\/comments\?per_page=100$/.exec(route))) {
      return pagina(s.comments?.[m[1]] || []);
    }
    if ((m = /^POST \/issues\/(\d+)\/comments$/.exec(route))) {
      writes.push({ route, data });
      s.comments = s.comments || {};
      (s.comments[m[1]] ??= []).push({ ...data, user: { login: 'github-actions[bot]' } });
      return json(201, {});
    }
    if ((m = /^PATCH \/issues\/\d+$/.exec(route))) {
      writes.push({ route, data });
      return json(200, {});
    }
    if (route === '/actions/workflows/gate.yml'.replace(/^/, 'GET ')) {
      return s.workflow ? json(200, s.workflow) : json(404, { message: 'Not Found' });
    }
    if (
      (m = /^GET \/actions\/workflows\/gate\.yml\/runs\?head_sha=(\w+)&per_page=100$/.exec(route))
    ) {
      return pagina(
        (s.oldRuns || []).filter((r) => r.head_sha === m[1]),
        'workflow_runs',
      );
    }
    if (route.startsWith('GET /actions/workflows/gate.yml/runs?branch=main')) {
      return pagina(s.runs, 'workflow_runs');
    }
    return json(599, { message: `rota não prevista: ${route}` });
  }
  return { fetchImpl, writes, calls, state: s };
}

/**
 * Roda o gate num push before..after (ou, com `dispatch`, num workflow_dispatch
 * com inputs.before no head `after`). Devolve { code, out, writes, gh }.
 */
async function gate(
  world,
  {
    before,
    after,
    actor = 'dev',
    forced = false,
    deleted = false,
    ref = 'refs/heads/main',
    dispatch = false,
    dispatchAfter = '',
  },
) {
  const gh = fakeGitHub(world);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgate-'));
  fs.mkdirSync(path.join(dir, '.github'));
  fs.writeFileSync(
    path.join(dir, '.github/provenance-gate.json'),
    JSON.stringify({
      owners: [OWNER],
      requiredChecks: REQUIRED,
      gateWorkflow: 'gate.yml',
      ...(world.exemptPaths ? { exemptPaths: world.exemptPaths } : {}),
    }),
  );
  const eventPath = path.join(dir, 'event.json');
  fs.writeFileSync(
    eventPath,
    JSON.stringify(
      dispatch
        ? { ref, inputs: { before, after: dispatchAfter }, repository: { default_branch: 'main' } }
        : { ref, before, after, forced, deleted, repository: { default_branch: 'main' } },
    ),
  );
  const lines = [];
  const log = console.log;
  console.log = (l) => lines.push(String(l));
  let code;
  try {
    code = await main({
      argv: ['gate'],
      env: {
        GITHUB_TOKEN: 't',
        GITHUB_REPOSITORY: REPO,
        PROVENANCE_GATE_CONFIG: path.join(dir, '.github/provenance-gate.json'),
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_ACTOR: actor,
        GITHUB_EVENT_NAME: dispatch ? 'workflow_dispatch' : 'push',
        PROVENANCE_GATE_RETRY_MS: '0',
        GITHUB_SHA: after,
        GITHUB_RUN_ID: '1',
      },
      fetchImpl: gh.fetchImpl,
      now: NOW,
    }).catch((err) => {
      lines.push(`ERRO ${err.message}`);
      return 2;
    });
  } finally {
    console.log = log;
  }
  return { code, out: lines.join('\n'), writes: gh.writes, gh };
}

const green = (name, startMin, endMin, extra = {}) => ({
  name,
  app: { id: 15368 },
  status: 'completed',
  conclusion: 'success',
  started_at: at(startMin),
  completed_at: at(endMin),
  html_url: `https://x/${name}`,
  ...extra,
});

/** Mundo base: main em B; PR #7 com head H mergeada como M (merge commit), checks verdes. */
function prWorld(over = {}) {
  const B = sha('base');
  const H = sha('head');
  const M = sha('merge');
  return {
    B,
    H,
    M,
    world: {
      head: M,
      commits: {
        [B]: { parents: [sha('older')], tree: 'tree-B' },
        [M]: { parents: [B, H], tree: 'tree-M' },
        [H]: { parents: [B], tree: 'tree-H' },
      },
      pulls: [
        {
          number: 7,
          merged_at: at(-5),
          merge_commit_sha: M,
          base: { ref: 'main' },
          head: { sha: H, ref: 'feat/x' },
          user: { login: 'dev' },
          commits: [M, H],
        },
      ],
      checks: { [H]: [green('lint', -30, -20), green('test', -30, -10)] },
      ...over,
    },
  };
}

const writesOf = (r, prefix) => r.writes.filter((w) => w.route.startsWith(prefix));

test('(controle) merge de PR com checks verdes no head antes do merge passa sem ruído', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /aprovado: .* #7 \(verde no head antes do merge\)/);
  assert.deepEqual(r.writes, [], 'aprovação não escreve nada');
});

test('(controle) squash merge e re-run pós-merge vermelho não contam contra', async () => {
  const { B, H, world } = prWorld();
  const S = sha('squash');
  world.head = S;
  world.commits[S] = { parents: [B], tree: 'tree-S' };
  world.pulls[0].merge_commit_sha = S;
  world.pulls[0].commits = [S, H];
  // re-run do lint DEPOIS do merge, vermelho: começou depois, é ruído
  world.checks[H].push(green('lint', 2, 4, { conclusion: 'failure' }));
  const r = await gate(world, { before: B, after: S });
  assert.equal(r.code, 0, r.out);
});

test('push direto reprova, abre PR de revert restaurando a árvore de before e a issue', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: D,
    commits: {
      [B]: { parents: [sha('older')], tree: 'tree-B' },
      [D]: { parents: [B], tree: 'tree-D' },
    },
  };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /REPROVADO/);
  assert.match(r.out, /sem PR mergeada \(push direto\)/);
  const [commit] = writesOf(r, 'POST /git/commits');
  assert.equal(commit.data.tree, 'tree-B', 'o revert restaura a árvore de before');
  assert.deepEqual(commit.data.parents, [D], 'sobre o after, sem reescrever história');
  assert.match(commit.data.message, new RegExp(`Gate-Restores: ${B}`));
  const [ref] = writesOf(r, 'POST /git/refs');
  assert.equal(ref.data.ref, `refs/heads/gate/revert-${D.slice(0, 12)}`);
  const [pr] = writesOf(r, 'POST /pulls');
  assert.equal(pr.data.base, 'main');
  const [issue] = writesOf(r, 'POST /issues');
  assert.deepEqual(issue.data.labels, ['provenance-gate']);
  assert.match(issue.data.body, /pull\/900/);
});

test('merge com check vermelho no head reprova', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [green('lint', -30, -20), green('test', -30, -10, { conclusion: 'failure' })];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "test" estava failure no merge/);
});

test('merge com check ainda rodando (verde só depois do merge) reprova', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [green('lint', -30, -20), green('test', -30, 3)];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /"test" pendente no merge/);
});

test('check obrigatório ausente reprova mesmo com outro check verde', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [green('i18n', -30, -20)];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /obrigatório "lint" não rodou no head antes do merge/);
});

test('PR sem check nenhum reprova (ausência não é verde)', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /nenhum check com success/);
});

test('status de commit vermelho no head reprova', async () => {
  const { B, H, M, world } = prWorld();
  world.statuses = { [H]: [{ context: 'ext/ci', state: 'failure', created_at: at(-8) }] };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /status "ext\/ci" estava failure/);
});

test('push forçado reprova', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M, forced: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /push forçado/);
});

test('cadeia que não chega em before (força-push sem flag) reprova', async () => {
  const X = sha('outro');
  const D = sha('direto');
  const world = { head: D, commits: { [D]: { parents: [] } } };
  const r = await gate(world, { before: X, after: D });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /não chega em/);
});

test('push de PR mergeada junto com commit direto reprova o push inteiro', async () => {
  const { B, M, world } = prWorld();
  const D = sha('direto');
  world.head = D;
  world.commits[D] = { parents: [M] };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /sem PR mergeada/);
  assert.equal(writesOf(r, 'POST /git/commits')[0].data.tree, 'tree-B');
});

test('main andou desde o push: não reverte às cegas, pede na issue', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: sha('novo'),
    commits: { [B]: { parents: [sha('o')], tree: 'tree-B' }, [D]: { parents: [B] } },
  };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(writesOf(r, 'POST /git/commits'), []);
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /andou desde o push/);
});

test('sem permissão de abrir PR: branch pronto e link na issue, ainda vermelho', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: D,
    commits: { [B]: { parents: [sha('o')], tree: 'tree-B' }, [D]: { parents: [B] } },
    deny: {
      'POST /pulls': [
        403,
        { message: 'GitHub Actions is not permitted to create or approve pull requests.' },
      ],
    },
  };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  assert.equal(writesOf(r, 'POST /git/refs').length, 1);
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /compare\/main\.\.\.gate\/revert-/);
});

test('push que mexe em workflow: GITHUB_TOKEN recusado vira pedido de revert à mão', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: D,
    commits: { [B]: { parents: [sha('o')], tree: 'tree-B' }, [D]: { parents: [B] } },
    deny: {
      'POST /git/refs': [
        422,
        {
          message:
            'refusing to allow a GitHub App to create or update workflow without `workflows` permission',
        },
      ],
    },
  };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /\.github\/workflows/);
});

test('re-run com o branch do revert já criado move o branch em vez de falhar', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: D,
    commits: { [B]: { parents: [sha('o')], tree: 'tree-B' }, [D]: { parents: [B] } },
    deny: { 'POST /git/refs': [422, { message: 'Reference already exists' }] },
  };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  const [patch] = writesOf(r, 'PATCH /git/refs/heads/gate/revert-');
  assert.equal(patch.data.force, true);
  assert.equal(writesOf(r, 'POST /pulls').length, 1);
});

test('bypass do dono: verde, com issue de auditoria dizendo o que o gate teria dito', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: D,
    commits: {
      [B]: { parents: [sha('o')] },
      [D]: {
        parents: [B],
        message: 'fix: hotfix\n\nGate-Bypass: produção fora do ar',
        authorLogin: OWNER,
        committerEmail: 'lailson@acme.dev',
      },
    },
  };
  const r = await gate(world, { before: B, after: D, actor: OWNER });
  assert.equal(r.code, 0, r.out);
  const [issue] = writesOf(r, 'POST /issues');
  assert.deepEqual(issue.data.labels, ['provenance-gate-bypass']);
  assert.match(issue.data.body, /produção fora do ar/);
  assert.match(issue.data.body, /sem PR mergeada/);
  assert.deepEqual(writesOf(r, 'POST /git/commits'), [], 'bypass não reverte');
});

test('(controle) Gate-Bypass do dono num push sem violação não abre issue de bypass', async () => {
  const { B, M, world } = prWorld();
  world.commits[M].message =
    'Merge pull request #7 from acme/x\n\nGate-Bypass: por via das dúvidas';
  world.commits[M].authorLogin = OWNER;
  const r = await gate(world, { before: B, after: M, actor: OWNER });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /sem efeito: o push passa sem ele/);
  assert.match(r.out, /aprovado: .* #7 \(verde no head antes do merge\)/);
  assert.deepEqual(r.writes, [], 'nem issue de bypass');
});

test('trailer de bypass de quem não é dono é ignorado e anotado', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: D,
    commits: {
      [B]: { parents: [sha('o')], tree: 'tree-B' },
      [D]: { parents: [B], message: 'x\n\nGate-Bypass: confia' },
    },
  };
  const r = await gate(world, { before: B, after: D, actor: 'dev' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Gate-Bypass ignorado: @dev não está em owners/);
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /Aviso: trailer Gate-Bypass ignorado/);
});

test('(controle) trailer Gate-Bypass recusado numa PR verde não reprova sozinho', async () => {
  const { B, M, world } = prWorld();
  world.commits[M].message = 'Merge pull request #7 from acme/x\n\nGate-Bypass: confia';
  const r = await gate(world, { before: B, after: M, actor: 'dev' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /aviso: trailer Gate-Bypass ignorado: @dev não está em owners/);
  assert.match(r.out, /aprovado: .* #7 \(verde no head antes do merge\)/);
  assert.deepEqual(r.writes, [], 'nem revert nem issue');
});

/** Mundo do revert: main em D (violação); o gate abriu R (árvore de B); merge vira RM. */
function revertWorld() {
  const B = sha('base');
  const D = sha('direto');
  const R = sha('revert');
  const RM = sha('revmerge');
  return {
    B,
    D,
    R,
    RM,
    world: {
      head: RM,
      commits: {
        [B]: { parents: [sha('o')], tree: 'tree-B' },
        [D]: { parents: [B], tree: 'tree-D' },
        [R]: {
          parents: [D],
          tree: 'tree-B',
          authorEmail: '41898282+github-actions[bot]@users.noreply.github.com',
          message: `revert: x\n\nGate-Restores: ${B}\nGate-Reverts: ${B}..${D}`,
        },
        [RM]: { parents: [D, R], tree: 'tree-B' },
      },
      pulls: [
        {
          number: 900,
          merged_at: at(-5),
          merge_commit_sha: RM,
          base: { ref: 'main' },
          head: { sha: R, ref: `gate/revert-${D.slice(0, 12)}` },
          user: { login: 'github-actions[bot]' },
          commits: [RM, R],
        },
      ],
      compare: { [`${B}...${RM}`]: 'ahead' },
    },
  };
}

test('(controle) merge da PR de revert do gate passa pela regra de restauração, sem CI', async () => {
  const { D, RM, world } = revertWorld();
  const r = await gate(world, { before: D, after: RM });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#900 \(revert do gate, árvore restaurada\)/);
  assert.deepEqual(r.writes, []);
});

test('sem laço: revert do gate que não restaura reprova, mas não abre revert do revert', async () => {
  const { D, RM, world } = revertWorld();
  world.commits[RM].tree = 'tree-outra'; // o main andou antes do merge do revert
  const r = await gate(world, { before: D, after: RM });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /árvore difere/);
  assert.deepEqual(writesOf(r, 'POST /git/commits'), [], 'nenhum revert sobre revert');
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /evita laço/);
});

test('sem laço: merge local de gate/revert-* (bot no 2º pai) não abre revert do revert', async () => {
  const { D, R, world } = revertWorld();
  // git merge --no-ff origin/gate/revert-… e push: o commit do bot fica no 2º pai
  const LM = sha('merge-local');
  world.head = LM;
  world.commits[LM] = {
    parents: [D, R],
    tree: 'tree-B',
    committerEmail: 'dev@acme.dev',
    verified: false,
  };
  world.pulls = [];
  const r = await gate(world, { before: D, after: LM });
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(writesOf(r, 'POST /git/commits'), [], 'nenhum revert sobre revert');
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /evita laço/);
});

test('PR humana em gate/revert-* com commit próprio não ganha a regra de restauração', async () => {
  const { B, D, RM, world } = revertWorld();
  const X = sha('humano');
  // mesma árvore e mesmos trailers do revert do gate, mas o commit é do dev
  world.commits[X] = {
    parents: [D],
    tree: 'tree-B',
    message: `revert: x\n\nGate-Restores: ${B}\nGate-Reverts: ${B}..${D}`,
  };
  world.commits[RM].parents = [D, X];
  world.pulls[0].user.login = 'dev';
  world.pulls[0].head.sha = X;
  world.pulls[0].commits = [RM, X];
  const r = await gate(world, { before: D, after: RM });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /sem o commit de revert gravado pelo gate: julgada como PR comum/);
  assert.match(r.out, /nenhum check com success/);
});

test('(controle) dono abre a PR do branch de revert do bot e mescla por squash: aprovado, sem novo revert', async () => {
  const { B, D, R, world } = revertWorld();
  // sem "Allow GitHub Actions to create … pull requests", o dono abre a PR pelo
  // link da issue; o squash grava um commit novo, do GitHub, com a árvore do bot
  const SQ = sha('squash-revert');
  world.head = SQ;
  world.commits[SQ] = { parents: [D], tree: 'tree-B', authorLogin: OWNER };
  world.pulls[0].user.login = OWNER;
  world.pulls[0].merge_commit_sha = SQ;
  world.pulls[0].commits = [SQ, R];
  world.compare = { [`${B}...${SQ}`]: 'ahead' };
  const r = await gate(world, { before: D, after: SQ, actor: OWNER });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#900 \(revert do gate, árvore restaurada\)/);
  assert.deepEqual(r.writes, [], 'nem revert do revert, nem issue');
});

test('falha fechado: erro de API sai 2, nunca 0', async () => {
  const { B, M, world } = prWorld();
  world.deny = { [`GET /commits/${sha('head')}/check-runs`]: [502, { message: 'Bad Gateway' }] };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /GitHub 502/);
});

test('re-run de violação já registrada comenta na issue aberta em vez de duplicar', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: D,
    commits: { [B]: { parents: [sha('o')], tree: 'tree-B' }, [D]: { parents: [B] } },
    issues: [
      {
        number: 5,
        state: 'open',
        labels: ['provenance-gate'],
        user: { login: 'github-actions[bot]' },
        title: `Gate de procedência: main@${D.slice(0, 9)} reprovado`,
        html_url: 'u',
      },
    ],
  };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(writesOf(r, 'POST /issues '), []);
  assert.equal(writesOf(r, 'POST /issues/5/comments').length, 1);
});

test('push fora do branch padrão não é julgado; criação do branch padrão reprova', async () => {
  const fora = await gate(
    { commits: {} },
    { before: sha('a'), after: sha('b'), ref: 'refs/heads/master' },
  );
  assert.equal(fora.code, 0, fora.out);
  assert.match(fora.out, /não no branch padrão/);
  assert.deepEqual(fora.gh.calls, [], 'nem consulta a API');
  const z = await gate(
    { head: sha('b'), commits: { [sha('b')]: { parents: [] } } },
    { before: ZERO_SHA, after: sha('b') },
  );
  assert.equal(z.code, 1, z.out);
  assert.match(z.out, /criação do branch padrão/);
});

test('branch padrão apagado reprova', async () => {
  const r = await gate({ commits: {} }, { before: sha('a'), after: ZERO_SHA, deleted: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /APAGADO/);
});

test('(controle) workflow_dispatch julga o intervalo inputs.before..GITHUB_SHA', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M, dispatch: true });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /aprovado: .* #7/);
});

test('workflow_dispatch julga push direto como push direto, sem revert automático', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: D,
    commits: { [B]: { parents: [sha('o')], tree: 'tree-B' }, [D]: { parents: [B] } },
  };
  const r = await gate(world, { before: B, after: D, dispatch: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /push direto/);
  assert.deepEqual(writesOf(r, 'POST /git/commits'), [], 'dispatch não reverte sozinho');
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /reverter só o push à mão/);
});

test('workflow_dispatch com after explícito julga só aquele intervalo', async () => {
  const { B, M, world } = prWorld();
  const D = sha('direto');
  world.head = D;
  world.commits[D] = { parents: [M] };
  const r = await gate(world, { before: B, after: D, dispatch: true, dispatchAfter: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /aprovado: .*\.\.[0-9a-f]+ veio de #7/);
});

test('(controle) vigia: dispatch com after explícito cobre o intervalo dele, não o head', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  // C2 ficou sem run; o dispatch rodou no head C3 mas julgou C1..C2.
  world.runs = [
    gateRun(1, C0, C1),
    gateRun(3, C2, C3),
    { ...gateRun(4, C1, C2, { event: 'workflow_dispatch' }), head_sha: C3 },
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('workflow_dispatch fora do branch padrão sai 2, sem julgar', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M, dispatch: true, ref: 'refs/heads/feat/x' });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /rode no branch padrão/);
  assert.deepEqual(r.writes, []);
});

test('workflow_dispatch com before ou after fora da cadeia de primeiros pais sai 2', async () => {
  const { B, H, M, world } = prWorld();
  world.commits[sha('older')] = { parents: [] }; // a cadeia desce até a raiz
  // before = o head da PR: ancestral do main, mas pelo 2º pai do merge
  const antes = await gate(world, { before: H, after: M, dispatch: true });
  assert.equal(antes.code, 2, antes.out);
  assert.match(antes.out, /não está na cadeia de primeiros pais/);
  assert.deepEqual(antes.writes, [], 'nem issue: o intervalo não é um push');
  // after = o head da PR, com o head do branch em M
  const depois = await gate(world, { before: B, after: M, dispatch: true, dispatchAfter: H });
  assert.equal(depois.code, 2, depois.out);
  assert.match(depois.out, /inputs\.after .* não está entre before e o head/);
});

test('workflow_dispatch com before que não é SHA completo sai 2', async () => {
  const { M, world } = prWorld();
  const r = await gate(world, { before: 'abc123', after: M, dispatch: true });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /não é um SHA completo/);
});

test('falha fechado: evento sem before/after (gate antigo lendo dispatch) sai 2', async () => {
  const { M, world } = prWorld();
  const r = await gate(world, { before: undefined, after: M });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /evento sem before utilizável/);
});

test('falha fechado: before igual a after não aprova cadeia vazia', async () => {
  const { M, world } = prWorld();
  const r = await gate(world, { before: M, after: M, dispatch: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /sem commit a julgar/);
});

test('(controle) PR só de caminhos isentos (paths-ignore do CI) passa sem check', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.exemptPaths = ['**.md'];
  world.files = { 7: [{ filename: 'docs/guia.md' }, { filename: 'README.md' }] };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#7 \(só caminhos isentos de CI\)/);
});

test('PR que mistura isento e código ainda exige os checks', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.exemptPaths = ['**.md'];
  world.files = { 7: [{ filename: 'docs/guia.md' }, { filename: 'src/app.ts' }] };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /nenhum check com success/);
});

test('rename de código para .md não é isento', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.exemptPaths = ['**.md'];
  world.files = { 7: [{ filename: 'docs/x.md', previous_filename: 'src/x.ts' }] };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
});

test('arquivo não isento na primeira página: para de listar os arquivos da PR', async () => {
  const { B, M, world } = prWorld();
  world.exemptPaths = ['**.md'];
  world.pageSize = 1;
  world.files = {
    7: [{ filename: 'src/app.ts' }, { filename: 'docs/a.md' }, { filename: 'docs/b.md' }],
  };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#7 \(verde no head antes do merge\)/);
  assert.equal(r.gh.calls.filter((c) => c.includes('/pulls/7/files')).length, 1);
});

test('(controle) PR com mais de MAX_PAGES páginas de arquivos é julgada pelos checks, não sai 2', async () => {
  const { B, M, world } = prWorld();
  world.exemptPaths = ['**.md'];
  world.pageSize = 1;
  world.files = { 7: Array.from({ length: 11 }, (_, i) => ({ filename: `docs/${i}.md` })) };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#7 \(verde no head antes do merge\)/);
});

test('(controle) sem exemptPaths o gate nem lista os arquivos da PR', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.gh.calls.filter((c) => c.includes('/files')).length, 0);
});

test('bypass plantado no título da PR (copiado no merge commit) não vale, nem com o dono mergeando', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [green('lint', -30, -20), green('test', -30, -10, { conclusion: 'failure' })];
  world.commits[M].message = 'Merge pull request #7 from acme/x\n\nGate-Bypass: urgente';
  world.commits[M].authorLogin = OWNER; // o dono mergeou
  world.pulls[0].title = 'Gate-Bypass: urgente';
  const r = await gate(world, { before: B, after: M, actor: OWNER });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Gate-Bypass ignorado: veio do conteúdo da PR #7/);
});

test('merge pela UI com título "Gate-Bypass: x" e associação vazia não vale bypass', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.commits[M].message = 'Merge pull request #7 from acme/x\n\nGate-Bypass: x';
  world.commits[M].authorLogin = OWNER; // o dono clicou em merge
  world.pulls[0].title = 'Gate-Bypass: x';
  world.pulls[0].commits = [H]; // a associação commit→PR do merge não veio
  const r = await gate(world, { before: B, after: M, actor: OWNER });
  assert.equal(r.code, 1, r.out);
  assert.doesNotMatch(r.out, /BYPASS do dono/);
  assert.match(r.out, /Gate-Bypass ignorado: .* merge de PR ou foi gravado pelo GitHub/);
});

test('bypass plantado numa mensagem de commit da PR (squash) não vale', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.commits[M].message = 'feat: x (#7)\n\n* wip\n\nGate-Bypass: confia';
  world.commits[M].authorLogin = OWNER;
  world.pullCommits = { 7: [{ commit: { message: 'wip\n\nGate-Bypass: confia' } }] };
  const r = await gate(world, { before: B, after: M, actor: OWNER });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /veio do conteúdo da PR #7/);
});

test('Gate-Bypass fora do bloco final da mensagem não é trailer', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: D,
    commits: {
      [B]: { parents: [sha('o')], tree: 'tree-B' },
      [D]: { parents: [B], message: 'x\n\nGate-Bypass: no meio\n\nmais texto' },
    },
  };
  const r = await gate(world, { before: B, after: D, actor: OWNER });
  assert.equal(r.code, 1, r.out);
  assert.doesNotMatch(r.out, /BYPASS/);
});

test('merge feito localmente e empurrado (commit não gravado pelo GitHub) reprova', async () => {
  const { B, M, world } = prWorld();
  world.commits[M].committerEmail = 'dev@acme.dev';
  world.commits[M].verified = false;
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /não foi gravado pelo GitHub/);
});

const deRun = (id) => ({ details_url: `https://github.com/acme/repo/actions/runs/${id}/job/9` });

test('job de mesmo nome em workflows diferentes: o verde de um não esconde o vermelho do outro', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 1, path: '.github/workflows/a.yml', created_at: at(-40) },
      { id: 2, path: '.github/workflows/b.yml', created_at: at(-20) },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, deRun(1)),
    green('build', -30, -25, { ...deRun(1), conclusion: 'failure' }),
    green('build', -20, -15, deRun(2)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /"build" estava failure/);
});

test('(controle) re-run verde do mesmo workflow substitui a tentativa vermelha', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 1, path: '.github/workflows/a.yml', created_at: at(-40) },
      { id: 3, path: '.github/workflows/a.yml', created_at: at(-20) },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, deRun(1)),
    green('build', -30, -25, { ...deRun(1), conclusion: 'failure' }),
    // a run nova do workflow traz todos os jobs dele de novo
    green('lint', -20, -18, deRun(3)),
    green('build', -20, -15, deRun(3)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('novo run do mesmo workflow substitui checks cancelados com nomes de matriz antigos', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      {
        id: 1,
        path: '.github/workflows/ci.yml',
        event: 'pull_request',
        created_at: at(-50),
      },
      {
        id: 2,
        path: '.github/workflows/ci.yml',
        event: 'pull_request',
        created_at: at(-30),
      },
    ],
  };
  world.checks[H] = [
    green('lint', -50, -45, deRun(1)),
    green('Tests (pkg: old-name)', -50, -45, { ...deRun(1), conclusion: 'cancelled' }),
    green('lint', -30, -25, deRun(2)),
    green('Tests (pkg: new-name)', -30, -20, deRun(2)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('rerun parcial preserva jobs verdes reutilizados e ignora job cancelado antigo', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      {
        id: 1,
        run_attempt: 1,
        path: '.github/workflows/ci.yml',
        event: 'pull_request',
        created_at: at(-50),
        run_started_at: at(-50),
      },
      {
        id: 1,
        run_attempt: 2,
        path: '.github/workflows/ci.yml',
        event: 'pull_request',
        created_at: at(-50),
        run_started_at: at(-30),
      },
    ],
  };
  world.actionsJobs = {
    '1:2': [
      { id: 110, name: 'lint', conclusion: 'success' },
      { id: 120, name: 'Tests (pkg: new-name)', conclusion: 'success' },
    ],
  };
  world.checks[H] = [
    green('lint', -50, -45, { details_url: 'https://github.com/acme/repo/actions/runs/1/job/110' }),
    green('Tests (pkg: old-name)', -50, -45, {
      details_url: 'https://github.com/acme/repo/actions/runs/1/job/11',
      conclusion: 'cancelled',
    }),
    green('Tests (pkg: new-name)', -20, -10, {
      details_url: 'https://github.com/acme/repo/actions/runs/1/job/120',
    }),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

const deJob = (run, job) => ({
  details_url: `https://github.com/acme/repo/actions/runs/${run}/job/${job}`,
});

/**
 * PR #7 (merge em -5) com duas runs do mesmo workflow no head: a 1 (criada em
 * -60) e a 2 (criada em -40), cuja tentativa 2 é um re-run DEPOIS do merge.
 * `vermelha` diz qual das duas tinha o "test" vermelho no merge.
 */
function rerunDepoisDoMerge(vermelha) {
  const { B, H, M, world } = prWorld();
  const ci = { path: '.github/workflows/ci.yml', event: 'pull_request' };
  world.actionsRuns = {
    [H]: [
      { id: 1, run_attempt: 1, ...ci, created_at: at(-60), run_started_at: at(-60) },
      { id: 2, run_attempt: 2, ...ci, created_at: at(-40), run_started_at: at(2) },
    ],
  };
  world.actionsAttempts = { '2:1': { id: 2, run_attempt: 1, ...ci, run_started_at: at(-40) } };
  world.actionsJobs = { '2:1': [{ id: 21 }, { id: 22 }], '2:2': [{ id: 23 }, { id: 24 }] };
  const testDe = (run) => (vermelha === run ? { conclusion: 'failure' } : {});
  world.checks[H] = [
    green('lint', -60, -55, deJob(1, 11)),
    green('test', -60, -55, { ...deJob(1, 12), ...testDe(1) }),
    green('lint', -40, -35, deJob(2, 21)),
    green('test', -40, -35, { ...deJob(2, 22), ...testDe(2) }),
    // a tentativa 2, depois do merge, com o resultado oposto ao do merge
    green('lint', 2, 4, deJob(2, 23)),
    green('test', 2, 4, { ...deJob(2, 24), ...(vermelha === 2 ? {} : { conclusion: 'failure' }) }),
  ];
  return { B, M, world };
}

test('re-run depois do merge não devolve o veredito a uma run verde mais velha', async () => {
  const { B, M, world } = rerunDepoisDoMerge(2);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "test" estava failure no merge/);
});

test('(controle) re-run vermelho depois do merge não reprova a run que estava verde', async () => {
  const { B, M, world } = rerunDepoisDoMerge(1);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('check obrigatório só pulado (skipped) não satisfaz', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [green('lint', -30, -20, { conclusion: 'skipped' }), green('test', -30, -10)];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /obrigatório "lint" foi pulado/);
});

test('dispatch do dono sobre commit alheio com Gate-Bypass não vale bypass', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: D,
    commits: {
      [B]: { parents: [sha('o')], tree: 'tree-B' },
      [D]: { parents: [B], message: 'x\n\nGate-Bypass: confia', authorLogin: 'dev' },
    },
  };
  const r = await gate(world, { before: B, after: D, actor: OWNER, dispatch: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /bypass não vale em workflow_dispatch/);
});

test('bypass do dono não é recusado por citação do trailer no meio do corpo de uma PR', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.commits[M].message = 'Merge pull request #7\n\nGate-Bypass: produção fora do ar';
  world.commits[M].authorLogin = OWNER;
  world.pulls[0].body = 'O trailer `Gate-Bypass: <motivo>` no topo do push';
  const r = await gate(world, { before: B, after: M, actor: OWNER });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /BYPASS do dono/);
});

test('revert do gate com head trocado por humano (árvore do push reprovado) não passa', async () => {
  const { D, RM, world } = revertWorld();
  // o dev empurrou no branch do revert um commit com a árvore de D e Gate-Restores: D
  const R = world.pulls[0].head.sha;
  world.commits[R] = {
    parents: [D],
    tree: 'tree-D',
    message: `x\n\nGate-Restores: ${D}\nGate-Reverts: ${D}..${D}`,
  };
  world.commits[RM].tree = 'tree-D';
  world.compare = { [`${D}...${RM}`]: 'ahead' };
  const r = await gate(world, { before: D, after: RM });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /sem o commit de revert gravado pelo gate/);
});

test('linha Gate-Restores num push direto humano não desliga o revert automático', async () => {
  const B = sha('base');
  const D = sha('direto');
  const world = {
    head: D,
    commits: {
      [B]: { parents: [sha('o')], tree: 'tree-B' },
      [D]: { parents: [B], message: `doc\n\nGate-Restores: ${B}` },
    },
  };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  assert.equal(writesOf(r, 'POST /pulls').length, 1);
});

test('rebase-merge de N commits da mesma PR julga os checks uma vez só', async () => {
  const { B, H, world } = prWorld();
  const [R1, R2, R3] = ['r1', 'r2', 'r3'].map(sha);
  world.head = R3;
  world.commits[R1] = { parents: [B] };
  world.commits[R2] = { parents: [R1] };
  world.commits[R3] = { parents: [R2] };
  world.pulls[0].merge_commit_sha = R3;
  world.pulls[0].commits = [R1, R2, R3, H];
  const r = await gate(world, { before: B, after: R3 });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.gh.calls.filter((c) => c.includes('/check-runs')).length, 1);
});

test('(controle) associação commit→PR que chega atrasada não vira push direto', async () => {
  const { B, M, world } = prWorld();
  world.pullsLate = 2;
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('(controle) PR associada ainda sem merged_at (consistência eventual) não vira push direto', async () => {
  const { B, M, world } = prWorld();
  world.pullsStale = 1;
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.gh.calls.filter((c) => c.endsWith('/pulls?per_page=100')).length, 2);
});

test('push e pull_request do mesmo workflow no head são checks diferentes', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 1, path: '.github/workflows/ci.yml', event: 'push', created_at: at(-40) },
      { id: 2, path: '.github/workflows/ci.yml', event: 'pull_request', created_at: at(-39) },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, deRun(1)),
    green('Tests (api)', -40, -30, { ...deRun(1), conclusion: 'failure' }),
    green('Tests (api)', -39, -20, deRun(2)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /"Tests \(api\)" estava failure/);
});

test('(controle) runs vermelhas ou canceladas de workflow_dispatch e schedule no head não vetam o CI de pull_request verde', async () => {
  const { B, H, M, world } = prWorld();
  const ci = { path: '.github/workflows/ci.yml' };
  world.actionsRuns = {
    [H]: [
      { id: 1, ...ci, event: 'pull_request', created_at: at(-40) },
      // disparada à mão no branch da PR depois da run de pull_request: vermelha, um job ainda rodando
      { id: 2, ...ci, event: 'workflow_dispatch', created_at: at(-20) },
      // um cron que rodou no branch da PR, cancelado antes de criar job
      {
        id: 3,
        path: '.github/workflows/nightly.yml',
        event: 'schedule',
        created_at: at(-15),
        status: 'completed',
        conclusion: 'cancelled',
        updated_at: at(-14),
      },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, deJob(1, 11)),
    green('test', -40, -30, deJob(1, 12)),
    green('lint', -20, -18, { ...deJob(2, 21), conclusion: 'failure' }),
    green('test', -20, 3, deJob(2, 22)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /aprovado: .* #7 \(verde no head antes do merge\)/);
});

test('run verde de workflow_dispatch sozinha não faz as vezes do CI de pull_request', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      {
        id: 2,
        path: '.github/workflows/ci.yml',
        event: 'workflow_dispatch',
        created_at: at(-20),
      },
    ],
  };
  world.checks[H] = [green('lint', -20, -18, deJob(2, 21)), green('test', -20, -15, deJob(2, 22))];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /obrigatório "lint" não rodou no head antes do merge/);
  assert.match(r.out, /nenhum check com success no head antes do merge/);
});

test('(controle) check de app sem started_at criado depois do merge não reprova', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H].push({
    name: 'app externo',
    app: { id: 9 },
    status: 'queued',
    started_at: null,
    html_url: 'x',
  });
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('re-run pedido antes do merge e pego depois reprova: o verde antigo não vale', async () => {
  const { B, H, M, world } = prWorld();
  const ci = { path: '.github/workflows/ci.yml', event: 'pull_request' };
  // tentativa 2 pedida em -10; o runner pegou o "test" só em +3 (o started_at
  // real é o da pega, não o da criação do job)
  world.actionsRuns = {
    [H]: [{ id: 1, run_attempt: 2, ...ci, created_at: at(-60), run_started_at: at(-10) }],
  };
  world.actionsJobs = { '1:2': [{ id: 11 }, { id: 21 }] };
  world.checks[H] = [
    green('lint', -60, -50, deJob(1, 11)),
    green('test', -60, -50, deJob(1, 12)),
    green('test', 3, 9, deJob(1, 21)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /"test" pendente no merge/);
});

/**
 * PR #7 (merge em -5) com o CI do Actions como o GitHub o mostra: run criada em
 * -30, started_at de cada check = a hora em que o runner pegou o job.
 */
function ciReal(checks, extraRuns = []) {
  const { B, H, M, world } = prWorld();
  const ci = { path: '.github/workflows/ci.yml', event: 'pull_request' };
  world.actionsRuns = {
    [H]: [{ id: 5, run_attempt: 1, ...ci, created_at: at(-30), run_started_at: at(-30) }].concat(
      extraRuns,
    ),
  };
  world.checks[H] = [green('test', -30, -10)].concat(checks);
  return { B, M, world };
}

test('job do Actions na fila no merge, pego depois, reprova (started_at é o da pega)', async () => {
  const { B, M, world } = ciReal([
    green('lint', -30, -20, deJob(5, 51)),
    green('setup', 2, 4, deJob(5, 52)),
  ]);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "setup" pendente no merge/);
});

test('run inteira na fila no merge (fora dos requiredChecks) reprova e não devolve a vez à anterior', async () => {
  const e2e = { path: '.github/workflows/e2e.yml', event: 'pull_request' };
  const { B, M, world } = ciReal(
    [
      green('lint', -30, -20, deJob(5, 51)),
      green('e2e', -60, -40, deJob(7, 71)),
      green('e2e', 2, 40, deJob(6, 61)),
    ],
    [
      { id: 7, run_attempt: 1, ...e2e, created_at: at(-60), run_started_at: at(-60) },
      { id: 6, run_attempt: 1, ...e2e, created_at: at(-8), run_started_at: at(-8) },
    ],
  );
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "e2e" pendente no merge/);
});

test('(controle) CI do Actions todo concluído antes do merge aprova', async () => {
  const { B, M, world } = ciReal([
    green('lint', -28, -20, deJob(5, 51)),
    green('setup', -27, -25, deJob(5, 52)),
    green('deploy-preview', -24, -6, { ...deJob(5, 53), conclusion: 'skipped' }),
  ]);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

const semJobs = (extra) => ({
  id: 9,
  run_attempt: 1,
  name: 'Lint do YAML',
  path: '.github/workflows/yaml.yml',
  event: 'pull_request',
  created_at: at(-20),
  run_started_at: at(-20),
  ...extra,
});

test('workflow com startup_failure e zero jobs reprova: sem check-run, mas sem conclusão válida', async () => {
  const { B, M, world } = ciReal(
    [green('lint', -28, -20, deJob(5, 51))],
    [semJobs({ status: 'completed', conclusion: 'startup_failure', updated_at: at(-19) })],
  );
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /workflow "Lint do YAML" sem conclusão válida no merge \(tentativa 1: startup_failure\)/,
  );
});

test('workflow na fila sem jobs no merge reprova', async () => {
  const { B, M, world } = ciReal(
    [green('lint', -28, -20, deJob(5, 51))],
    [semJobs({ status: 'queued', conclusion: null, updated_at: at(-20) })],
  );
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /workflow "Lint do YAML" sem conclusão válida no merge \(tentativa 1: queued\)/,
  );
});

test('(controle) workflow verde, concluído antes do merge, aprova', async () => {
  const { B, M, world } = ciReal(
    [green('lint', -28, -20, deJob(5, 51))],
    [semJobs({ status: 'completed', conclusion: 'success', updated_at: at(-12) })],
  );
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('job dependente criado depois do merge numa run criada antes reprova', async () => {
  // "e2e" depende do "build", que acabou em +1: o GitHub só cria o check do e2e
  // depois do merge
  const { B, M, world } = ciReal([
    green('lint', -28, -20, deJob(5, 51)),
    green('build', -27, 1, deJob(5, 52)),
    green('e2e', 1, 6, deJob(5, 53)),
  ]);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "e2e" pendente no merge/);
});

test('bypass do dono no squash: autor é o da PR, mas quem mergeou (merged_by) é o dono', async () => {
  const { B, H, world } = prWorld();
  const S = sha('squash');
  world.head = S;
  world.commits[S] = {
    parents: [B],
    message: 'fix: hotfix (#7)\n\nGate-Bypass: produção fora do ar',
    authorLogin: 'dev',
  };
  world.pulls[0].merge_commit_sha = S;
  world.pulls[0].commits = [S, H];
  world.pulls[0].merged_by = { login: OWNER };
  world.checks[H] = [];
  const r = await gate(world, { before: B, after: S, actor: OWNER });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /BYPASS do dono/);
});

test('push forçado não desce a cadeia e não abre PR de revert: pede força de volta', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M, forced: true });
  assert.equal(r.code, 1, r.out);
  assert.equal(r.gh.calls.filter((c) => c.startsWith('GET /git/commits/')).length, 1);
  assert.deepEqual(writesOf(r, 'POST /git/commits'), []);
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /force-with-lease/);
  assert.doesNotMatch(r.out, /em 100 commits/);
});

test('push direto longo: espera de retry é do push, e o julgamento para no primeiro reprovado', async () => {
  const B = sha('base');
  const commits = { [B]: { parents: [sha('o')], tree: 'tree-B' } };
  let pai = B;
  for (let i = 0; i < 40; i++) {
    const x = sha(`d${i}`);
    commits[x] = { parents: [pai] };
    pai = x;
  }
  const r = await gate({ head: pai, commits }, { before: B, after: pai });
  assert.equal(r.code, 1, r.out);
  // 1 consulta + 2 novas tentativas no topo; nenhuma dos outros 39
  assert.equal(r.gh.calls.filter((c) => c.endsWith('/pulls?per_page=100')).length, 3);
  assert.equal(writesOf(r, 'POST /pulls').length, 1);
});

test('dispatch com SHA colado com espaço sai 2 (o vigia não leria o intervalo)', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: `${B} `, after: M, dispatch: true });
  assert.equal(r.code, 2, r.out);
});

test('check-runs em mais de uma página: o vermelho da página 2 reprova', async () => {
  const { B, H, M, world } = prWorld();
  world.pageSize = 2;
  world.checks[H] = [
    green('lint', -30, -20),
    green('test', -30, -10),
    green('build', -30, -10, { conclusion: 'failure' }),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "build" estava failure no merge/);
  assert.ok(
    r.gh.calls.some((c) => /\/check-runs\?.*&page=2$/.test(c)),
    'leu a página 2',
  );
});

test('(controle) mundo paginado de um em um: o merge verde passa', async () => {
  const { B, M, world } = prWorld();
  world.pageSize = 1;
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.ok(
    r.gh.calls.some((c) => c.endsWith('&page=2')),
    'alguma listagem paginou',
  );
});

test('glob: **/ casa zero diretórios (README.md da raiz em **/*.md)', () => {
  const { globToRegExp } = require('./provenance-gate.cjs');
  assert.ok(globToRegExp('**/*.md').test('README.md'));
  assert.ok(globToRegExp('**/*.md').test('docs/a/b.md'));
  assert.ok(!globToRegExp('**/*.md').test('src/a.ts'));
});

test('glob: * não cruza barra, ** cruza, ponto é literal', () => {
  const { globToRegExp } = require('./provenance-gate.cjs');
  assert.ok(globToRegExp('**.md').test('a/b/c.md'));
  assert.ok(globToRegExp('docs/*.md').test('docs/a.md'));
  assert.ok(!globToRegExp('docs/*.md').test('docs/a/b.md'));
  assert.ok(!globToRegExp('*.md').test('xmd'));
  assert.ok(!globToRegExp('**.md').test('a.mdx'));
});

// ---- vigia ---------------------------------------------------------------

async function health(world, env = {}) {
  const gh = fakeGitHub(world);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgate-'));
  fs.mkdirSync(path.join(dir, '.github'));
  fs.writeFileSync(
    path.join(dir, '.github/provenance-gate.json'),
    JSON.stringify({ owners: [OWNER], requiredChecks: REQUIRED, gateWorkflow: 'gate.yml' }),
  );
  const lines = [];
  const log = console.log;
  console.log = (l) => lines.push(String(l));
  let code;
  try {
    code = await main({
      argv: ['health'],
      env: {
        GITHUB_TOKEN: 't',
        GITHUB_REPOSITORY: REPO,
        PROVENANCE_GATE_CONFIG: path.join(dir, '.github/provenance-gate.json'),
        ...env,
      },
      fetchImpl: gh.fetchImpl,
      now: NOW,
    }).catch((err) => {
      lines.push(`ERRO ${err.message}`);
      return 2;
    });
  } finally {
    console.log = log;
  }
  return { code, out: lines.join('\n'), writes: gh.writes, calls: gh.calls };
}

const gateRun = (id, before, after, extra = {}) => ({
  id,
  head_sha: after,
  event: 'push',
  display_title: `gate ${before}..${after}`,
  status: 'completed',
  conclusion: 'success',
  created_at: at(-100),
  html_url: `https://x/runs/${id}`,
  ...extra,
});

/** main: C1 <- C2 <- C3 (head), todos de hoje; o gate criado há 30 dias. */
function healthWorld() {
  const [C0, C1, C2, C3] = ['c0', 'c1', 'c2', 'c3'].map(sha);
  return {
    C0,
    C1,
    C2,
    C3,
    world: {
      head: C3,
      commits: {
        [C0]: { parents: [], date: at(-60 * 24 * 10) },
        [C1]: { parents: [C0], date: at(-300) },
        [C2]: { parents: [C1], date: at(-200) },
        [C3]: { parents: [C2], date: at(-100) },
      },
      runs: [],
    },
  };
}

test('(controle) vigia verde quando todo push tem veredito, e fecha a issue antiga', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3)]; // C2 vem no push C1..C3
  world.issues = [
    {
      number: 9,
      state: 'open',
      labels: ['provenance-gate-health'],
      title: 'Gate de procedência: o vigia acusou',
      html_url: 'u',
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
  assert.equal(writesOf(r, 'PATCH /issues/9').length, 1);
});

test('commit sem run do gate passado o prazo acende o vigia (gate ausente = alerta)', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(3, sha('c2'), C3)]; // C2 ficou sem run
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`o gate não rodou para ${sha('c2').slice(0, 9)}`));
  const [issue] = writesOf(r, 'POST /issues');
  assert.deepEqual(issue.data.labels, ['provenance-gate-health']);
});

test('run do gate presa na fila além do limite acende; recente não', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [
    gateRun(1, C0, C1),
    gateRun(2, C1, C3, { status: 'queued', conclusion: null, created_at: at(-200) }),
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /queued há 200 min/);
  world.runs[1].created_at = at(-20);
  const ok = await health(world);
  assert.equal(ok.code, 0, ok.out);
});

test('vigia não repete o comentário enquanto a lista de problemas não muda', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3, { conclusion: 'cancelled' })];
  // issues e comentários compartilhados entre as rodadas do vigia
  world.issues = [];
  world.comments = {};
  const primeira = await health(world);
  assert.equal(primeira.code, 1, primeira.out);
  assert.equal(writesOf(primeira, 'POST /issues').length, 1, 'abre a issue');
  const igual = await health(world);
  assert.equal(igual.code, 1, igual.out);
  assert.deepEqual(igual.writes, [], 'a issue já diz isso');
  world.workflow = { state: 'disabled_manually', created_at: at(-60 * 24 * 30) };
  const mudou = await health(world);
  assert.equal(writesOf(mudou, 'POST /issues/').length, 1, 'problema novo: comenta');
  const deNovo = await health(world);
  assert.deepEqual(deNovo.writes, [], 'compara com o último comentário do vigia');
});

test('workflow do gate desativado acende', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3)];
  world.workflow = { state: 'disabled_manually', created_at: at(-60 * 24 * 30) };
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /disabled_manually/);
});

test('workflow do gate ausente (404) acende com issue, não sai 2', async () => {
  const { world } = healthWorld();
  world.workflow = null;
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /gate\.yml\) está ausente/);
  assert.deepEqual(writesOf(r, 'POST /issues')[0].data.labels, ['provenance-gate-health']);
});

test('head reprovado no gate acende; reprovação antiga já revertida não', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [
    gateRun(1, C0, C1, { conclusion: 'failure' }),
    gateRun(2, C1, C3, { conclusion: 'failure' }),
  ];
  world.issues = [
    {
      number: 3,
      state: 'closed',
      labels: ['provenance-gate'],
      user: { login: 'github-actions[bot]' },
      title: `Gate de procedência: main@${C1.slice(0, 9)} reprovado`,
    },
    {
      number: 4,
      state: 'open',
      labels: ['provenance-gate'],
      user: { login: 'github-actions[bot]' },
      title: `Gate de procedência: main@${C3.slice(0, 9)} reprovado`,
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /head do main .* está reprovado/);
  assert.doesNotMatch(r.out, new RegExp(sha('c1').slice(0, 9)));
});

test('issue de reprovação aberta por humano não dá a run que saiu 2 por registrada', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1, { conclusion: 'failure' }), gateRun(2, C1, C3)];
  world.issues = [
    {
      number: 3,
      state: 'closed',
      labels: ['provenance-gate'],
      user: { login: 'dev' },
      title: `Gate de procedência: main@${C1.slice(0, 9)} reprovado`,
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /falhou sem reprovação registrada/);
});

test('(controle) run de workflow_dispatch cobre o commit; run de outro evento não', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3, { event: 'workflow_dispatch' })];
  const ok = await health(world);
  assert.equal(ok.code, 0, ok.out);
  world.runs[1].event = 'pull_request';
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /o gate não rodou para/);
});

test('run do gate que falhou sem issue (erro, saída 2) acende mesmo fora do head', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1, { conclusion: 'failure' }), gateRun(2, C1, C3)];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /falhou sem reprovação registrada/);
});

test('(controle) dispatch verde que cobre a run que saiu 2 a dá por julgada', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [
    gateRun(1, C0, C1, { conclusion: 'failure' }),
    gateRun(2, C1, C3),
    gateRun(3, C0, C3, { event: 'workflow_dispatch' }),
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('(controle) dispatch verde com after = o commit da run que saiu 2 o dá por julgado', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  world.runs = [
    gateRun(1, C0, C1),
    gateRun(2, C1, C2, { conclusion: 'failure' }),
    gateRun(3, C2, C3),
    { ...gateRun(4, C1, C2, { event: 'workflow_dispatch' }), head_sha: C3 },
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('dispatch verde no mesmo head não apaga o push reprovado', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [
    gateRun(1, C0, C1),
    gateRun(2, C1, C3, { conclusion: 'failure' }),
    gateRun(3, C1, C3, { event: 'workflow_dispatch' }),
  ];
  world.issues = [
    {
      number: 5,
      state: 'open',
      labels: ['provenance-gate'],
      user: { login: 'github-actions[bot]' },
      title: `Gate de procedência: main@${C3.slice(0, 9)} reprovado`,
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /head do main .* está reprovado/);
});

test('(controle) dispatch que cobre mais para trás não é encolhido por run interna', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  // C1 ficou sem run (push C0..C1); C1..C2 e C2..C3 têm run; o dispatch em C3 cobre desde C0.
  world.runs = [
    gateRun(2, C1, C2),
    gateRun(3, C2, C3),
    gateRun(4, C0, C3, { event: 'workflow_dispatch' }),
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('janela com commits demais acusa em vez de calar', async () => {
  const commits = {};
  const shas = Array.from({ length: 302 }, (_, i) => sha(`n${i}`));
  shas.forEach((x, i) => {
    commits[x] = { parents: i + 1 < shas.length ? [shas[i + 1]] : [], date: at(-100 - i) };
  });
  const runs = [gateRun(1, shas[301], shas[0])];
  const r = await health({ head: shas[0], commits, runs });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /mais de 300 commits na janela/);
});

test('push forçado não deixa cobertura aberta para os commits de baixo', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  const velho = sha('reescrito');
  world.commits[velho] = { parents: [C1], date: at(-150) };
  // C2 sem run; o push forçado velho..C3 não cobre nada abaixo de C3.
  world.runs = [gateRun(1, C0, C1), gateRun(3, velho, C3, { conclusion: 'failure' })];
  world.issues = [
    {
      number: 2,
      state: 'open',
      labels: ['provenance-gate'],
      user: { login: 'github-actions[bot]' },
      title: `Gate de procedência: main@${C3.slice(0, 9)} reprovado`,
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`o gate não rodou para ${C2.slice(0, 9)}`));
});

test('re-run recente de uma run antiga não está presa na fila', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [
    gateRun(1, C0, C1),
    gateRun(2, C1, C3, {
      status: 'queued',
      conclusion: null,
      created_at: at(-2880),
      run_started_at: at(-5),
    }),
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('(controle) startup_failure ou fila presa rejulgados por dispatch verde não acendem', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  world.runs = [
    gateRun(1, C0, C1, { conclusion: 'startup_failure' }),
    gateRun(2, C1, C2),
    gateRun(3, C2, C3, { status: 'queued', conclusion: null, created_at: at(-500) }),
    gateRun(4, C0, C1, { event: 'workflow_dispatch' }),
    gateRun(5, C2, C3, { event: 'workflow_dispatch' }),
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('commit local com data forjada para trás não encerra a descida', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  const X = sha('forjado');
  // head X (local, data de 20 dias atrás) -> C3 -> C2 -> ...; C2 ficou sem run.
  world.head = X;
  world.commits[X] = { parents: [C3], date: at(-60 * 24 * 20), committerEmail: 'dev@acme.dev' };
  world.runs = [gateRun(1, C0, C1), gateRun(3, C2, C3), gateRun(9, C3, X)];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`o gate não rodou para ${C2.slice(0, 9)}`));
});

test('dispatch que falhou sem veredito não cobre o commit órfão', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  // C2 sem run; o dispatch C1..C3 saiu 2 (sem issue): não cobre C2.
  world.runs = [
    gateRun(1, C0, C1),
    gateRun(3, C2, C3),
    gateRun(4, C1, C3, { event: 'workflow_dispatch', conclusion: 'failure' }),
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`o gate não rodou para ${C2.slice(0, 9)}`));
});

test('(controle) commit local antigo na janela (bypass do dono) acha a run pelo SHA', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  const X = sha('bypass-velho');
  // C3 -> X (commit vazio do dono, local, de 9 dias atrás) -> C2
  world.commits[X] = { parents: [C2], date: at(-60 * 24 * 9), committerEmail: 'lailson@acme.dev' };
  world.commits[C3].parents = [X];
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C2), gateRun(3, X, C3)];
  world.oldRuns = [gateRun(7, C2, X, { created_at: at(-60 * 24 * 9) })];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('run cancelada (sem veredito) acende', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3, { conclusion: 'cancelled' })];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /terminou cancelled/);
});

test('commit recente ainda sem run fica no prazo de carência', async () => {
  const { C0, C1, C2, world } = healthWorld();
  world.commits[sha('c3')].date = at(-5);
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C2)];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('(controle) criação do branch com bypass do dono (run vermelha pelo workflow) é veredito', async () => {
  const { C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, ZERO_SHA, C1, { conclusion: 'failure' }), gateRun(2, C1, C3)];
  const bypass = {
    number: 6,
    state: 'closed',
    labels: ['provenance-gate-bypass'],
    title: `Gate de procedência: bypass do dono em main@${C1.slice(0, 9)}`,
    user: { login: 'github-actions[bot]' },
  };
  world.issues = [bypass];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
  // a mesma issue aberta por um humano não vale
  world.issues = [{ ...bypass, user: { login: 'dev' } }];
  const humano = await health(world);
  assert.equal(humano.code, 1, humano.out);
  assert.match(humano.out, /falhou sem reprovação registrada/);
});

test('limite inválido no env falha alto (2), não cala o vigia', async () => {
  const { world } = healthWorld();
  const r = await health(world, { HEALTH_GRACE_MIN: '30m' });
  assert.equal(r.code, 2, r.out);
});

test('vigia: issues de reprovação só desde o piso da janela', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1, { conclusion: 'failure' }), gateRun(2, C1, C3)];
  world.issues = [
    {
      number: 3,
      state: 'closed',
      labels: ['provenance-gate'],
      user: { login: 'github-actions[bot]' },
      title: `Gate de procedência: main@${C1.slice(0, 9)} reprovado`,
      updated_at: at(-90),
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
  const [q] = r.calls.filter((c) => c.startsWith('GET /issues?state=all'));
  const since = /[?&]since=([^&]+)/.exec(q)?.[1];
  assert.ok(since, `sem since na listagem: ${q}`);
  // janela de 7 dias (o gate tem 30), menos o dia de folga das runs
  assert.equal(Date.parse(decodeURIComponent(since)), NOW - 8 * 86400000);
});

test('(controle) vigia: run achada por SHA, de antes da janela, ainda acha a issue dela', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  const X = sha('bypass-velho');
  world.commits[X] = { parents: [C2], date: at(-60 * 24 * 9), committerEmail: 'lailson@acme.dev' };
  world.commits[C3].parents = [X];
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C2), gateRun(3, X, C3)];
  world.oldRuns = [gateRun(7, C2, X, { created_at: at(-60 * 24 * 9), conclusion: 'failure' })];
  world.issues = [
    {
      number: 4,
      state: 'closed',
      labels: ['provenance-gate'],
      user: { login: 'github-actions[bot]' },
      title: `Gate de procedência: main@${X.slice(0, 9)} reprovado`,
      updated_at: at(-60 * 24 * 9 + 5),
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('(controle) vigia paginado de um em um continua verde', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3)];
  world.pageSize = 1;
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.calls.some((c) => c.includes('/runs?branch=main') && c.endsWith('&page=2')));
});
