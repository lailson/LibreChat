#!/usr/bin/env node
/*
 * Gate de procedência do branch padrão (card #322; decisão da #213, opção b).
 *
 * No plano free do GitHub não há branch protection em repo privado: qualquer
 * membro com write empurra direto no main, e um merge com check vermelho entra
 * igual. Este script não impede nada no ato; ele DETECTA e CORRIGE depois, com
 * a janela de uma execução. Cópia byte-idêntica em labschat, labschat-dashboard,
 * dashboard e labschat-ansible: o que muda por repo mora em
 * .github/provenance-gate.json. Processo e atos do dono: docs/provenance-gate.md.
 *
 *   node scripts/provenance-gate.cjs gate     # no push do branch padrão
 *   node scripts/provenance-gate.cjs health   # cron hosted: o gate rodou?
 *
 * GATE. Para cada commit da cadeia de primeiros pais do push (after até before,
 * exclusivo), exige uma PR mergeada no branch padrão cujo merge_commit_sha está
 * no push, um commit gravado e assinado pelo próprio GitHub (merge local
 * empurrado também marca a PR como mergeada), e o HEAD da PR com os checks
 * verdes ANTES do merged_at:
 *   - de cada workflow do Actions vale a run mais nova CRIADA até o merge, na
 *     tentativa que era a atual no merge, e TODOS os checks dela têm de ter
 *     terminado até o merge com success, neutral ou skipped: job na fila,
 *     rodando ou que só nasceu depois (dependente de outro) é pendente e
 *     reprova. Run criada depois do merge (re-run, o próprio gate) não conta.
 *     O started_at não serve: o GitHub o reescreve quando o runner pega o job.
 *     Run de workflow_dispatch ou schedule não conta: nem veta nem satisfaz.
 *     Check de app externo: a última execução INICIADA até o merge, terminada
 *     antes dele. Status, por contexto;
 *   - os requiredChecks do config têm de ter rodado com SUCCESS (skipped não
 *     prova nada): um PR cujo CI nem disparou não passa por "tudo verde";
 *   - nenhum check verde = reprovado. Ausência não é verde;
 *   - exceção: PR cujos arquivos casam todos com `exemptPaths` do config (o
 *     paths-ignore do CI do repo, ex.: só .md) dispensa checks.
 * Push forçado, criação do branch e cadeia que não fecha em before (ou passa
 * de MAX_CHAIN) reprovam sem olhar PR.
 *
 * Falha fechado: qualquer erro de API, config ilegível ou evento estranho sai 2,
 * que é vermelho como o 1. Só um veredito positivo sai 0.
 *
 * REVERT. Reprovado, o gate abre uma PR que restaura a árvore de `before` sobre
 * `after` (commit da API de git data, sem checkout): branch gate/revert-<after>,
 * autora github-actions[bot]. Só quando o head do branch ainda é `after` — se o
 * main andou, restaurar `before` desfaria trabalho alheio, e o revert vira
 * pedido na issue. Push forçado não ganha PR (before deixou de ser ancestral):
 * a issue traz o force-with-lease que devolve a história. Sem laço: (1) PR aberta com GITHUB_TOKEN não dispara
 * workflow, então ela não tem CI; o gate a aceita pela REGRA DE RESTAURAÇÃO —
 * PR de gate/revert-* (do bot, ou aberta pelo dono a partir do branch), head
 * sendo o commit que o gate gravou (autor o bot, committer e assinatura do
 * GitHub), merge, squash ou rebase, trailers Gate-Restores/Gate-Reverts
 * coerentes com o pai dele, árvore do commit no main igual à de before, e
 * before ancestral do main. (2) Um push reprovado que contém revert do gate (a
 * PR dele ou o commit do bot, em qualquer pai: um merge local do branch do
 * revert o deixa no 2º) nunca gera outro revert: fica vermelho com issue, e o
 * dono decide.
 *
 * BYPASS do dono: trailer `Gate-Bypass: <motivo>` no bloco final da mensagem do
 * commit do topo do push, escrito (autor do commit) e empurrado (GITHUB_ACTOR)
 * por um login de `owners`.
 * Passa verde, mas abre issue provenance-gate-bypass com motivo, autor,
 * intervalo e o que o gate teria dito (só quando há o que ignorar). Ignorado se vem de outro login ou do
 * conteúdo de uma PR do push — título, corpo ou commits, que o merge e o squash
 * copiam para a mensagem. Sem a PR do topo associada, só vale em commit que o
 * dono criou e empurrou: um pai, committer que não é o GitHub. Bypass ignorado não reprova sozinho: fica como aviso
 * na saída da run e, se o push reprovar por outro motivo, na issue.
 *
 * LIMITE. O GitHub roda o YAML do workflow que está no commit empurrado: quem
 * tem write e QUER burlar reescreve o workflow no mesmo push. O gate pega o
 * erro honesto (push direto por engano, merge com vermelho) e deixa o
 * adversário à vista no diff e no vigia, não o impede. Rodar o script de
 * `before` só fecha o atalho de editar o script sem tocar o workflow.
 *
 * HEALTH. Roda hosted, como o gate, e acusa o gate que não rodou. Percorre
 * os primeiros pais do main desde a criação do workflow do gate (no máximo
 * HEALTH_LOOKBACK_DAYS) e exige, por commit, uma run do gate com aquele
 * head_sha, ou estar dentro do intervalo before..after de uma (o run-name do
 * workflow é `gate <before>..<after>`). Alarma: workflow do gate desativado,
 * commit sem run passado o HEALTH_GRACE_MIN, run presa na fila além de
 * HEALTH_QUEUED_MAX_MIN, run que não concluiu (cancelada, pulada), run vermelha
 * sem a issue de reprovação (o gate saiu 2, sem julgar; a criação do branch com
 * bypass do dono, que o workflow pinta de vermelho, vale pela issue de bypass do
 * bot), o head do main com o
 * gate vermelho (o veredito de um SHA é o da run de push; dispatch não o
 * apaga) e janela com mais de HEALTH_MAX_COMMITS. Abre (ou comenta) uma issue
 * provenance-gate-health e a fecha quando a saúde volta.
 *
 * A prova é scripts/provenance-gate.selftest.cjs.
 */
const fs = require('fs');
const path = require('path');

/** Prazo por requisição: abaixo do timeout do job, para o erro sair com a URL. */
const FETCH_TIMEOUT_MS = 30000;
const ZERO_SHA = '0000000000000000000000000000000000000000';
/** Novas tentativas da associação commit→PR quando ela vem vazia. */
const PULLS_RETRIES = 2;
/** Commits por push. Mais que isso não é merge de PR, e o gate não pagina às cegas. */
const MAX_CHAIN = 100;
/** Commits de primeiros pais que o vigia percorre; passou, ele acusa em vez de calar. */
const HEALTH_MAX_COMMITS = 300;
/** Páginas por listagem: 1.000 itens. Passou disso, falha alto em vez de truncar. */
const MAX_PAGES = 10;
const OK_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);
/**
 * Runs que não dizem nada da PR: alguém disparou o workflow à mão no branch da
 * PR, ou um cron rodou lá. Uma vermelha vetaria uma PR cujo CI de
 * pull_request está verde; uma verde faria as vezes de um CI que a PR não teve.
 */
const IGNORED_EVENTS = new Set(['workflow_dispatch', 'schedule']);
const REVERT_PREFIX = 'gate/revert-';
const BOT_LOGIN = 'github-actions[bot]';
/** Committer dos commits que o GitHub grava (merge pela UI/API, API de git data). */
const GITHUB_COMMITTER = 'noreply@github.com';
const BOT_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';
const LABEL_FAIL = 'provenance-gate';
const LABEL_BYPASS = 'provenance-gate-bypass';
const LABEL_HEALTH = 'provenance-gate-health';
const HEALTH_TITLE = 'Gate de procedência: o vigia acusou';
const DEFAULTS = { HEALTH_LOOKBACK_DAYS: 7, HEALTH_GRACE_MIN: 30, HEALTH_QUEUED_MAX_MIN: 180 };

/** Erro de resposta da API, com status e mensagem para o chamador decidir. */
class ApiError extends Error {
  constructor(method, url, status, detail) {
    super(`GitHub ${status} em ${method} ${url}: ${detail}`);
    this.status = status;
    this.detail = detail;
  }
}

/** Listagem com mais de MAX_PAGES páginas; quem pode decidir sem o resto a apanha. */
class PageLimitError extends Error {
  constructor(pathAndQuery) {
    super(`mais de ${MAX_PAGES} páginas em ${pathAndQuery}`);
  }
}

/** Cliente mínimo da API REST, preso a um repo. `fetchImpl` é a costura da prova. */
function createApi({ token, repo, apiUrl = 'https://api.github.com', fetchImpl = fetch }) {
  const base = `${apiUrl}/repos/${repo}`;

  async function call(method, url, body) {
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      throw new Error(`GitHub sem resposta em ${method} ${url}: ${err.message}`);
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        if (res.ok) throw new Error(`GitHub ${res.status} sem JSON em ${method} ${url}`);
      }
    }
    if (!res.ok) {
      throw new ApiError(method, url, res.status, data?.message || text.slice(0, 200));
    }
    return { data, link: res.headers.get('link') || '' };
  }

  /**
   * As páginas uma a uma, para quem decide antes do fim; `key` nulo quando o
   * corpo já é a lista. Passar de MAX_PAGES lança PageLimitError.
   */
  async function* pagesOf(pathAndQuery, key = null) {
    let url = `${base}${pathAndQuery}`;
    for (let page = 0; url; page++) {
      if (page >= MAX_PAGES) throw new PageLimitError(pathAndQuery);
      const { data, link } = await call('GET', url);
      const chunk = key ? data?.[key] : data;
      if (!Array.isArray(chunk)) throw new Error(`resposta sem lista em GET ${url}`);
      yield chunk;
      url = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1];
    }
  }

  /**
   * Todas as páginas. Com `pages`, para nelas sem erro (o chamador completa o
   * que faltar).
   */
  async function list(pathAndQuery, key = null, pages = null) {
    const items = [];
    let lidas = 0;
    for await (const chunk of pagesOf(pathAndQuery, key)) {
      items.push(...chunk);
      if (pages !== null && ++lidas >= pages) break;
    }
    return items;
  }

  const get = async (p) => (await call('GET', `${base}${p}`)).data;
  const send = async (method, p, body) => (await call(method, `${base}${p}`, body)).data;
  const enc = encodeURIComponent;

  return {
    defaultBranch: async () => (await get('')).default_branch,
    gitCommit: (sha) => get(`/git/commits/${sha}`),
    commitAuthorLogin: async (sha) =>
      (await get(`/commits/${sha}?per_page=1`)).author?.login ?? null,
    commitsSince: (branch, since, pages) =>
      list(`/commits?sha=${enc(branch)}&since=${enc(since)}&per_page=100`, null, pages),
    branchHead: async (branch) => (await get(`/git/ref/heads/${branch}`)).object.sha,
    pullsForCommit: (sha) => list(`/commits/${sha}/pulls?per_page=100`),
    getPull: (n) => get(`/pulls/${n}`),
    pullFilePages: (n) => pagesOf(`/pulls/${n}/files?per_page=100`),
    pullCommits: (n) => list(`/pulls/${n}/commits?per_page=100`),
    actionsRunsFor: (sha) => list(`/actions/runs?head_sha=${sha}&per_page=100`, 'workflow_runs'),
    actionsRunAttempt: (runId, attempt) => get(`/actions/runs/${runId}/attempts/${attempt}`),
    actionsJobsForAttempt: (runId, attempt) =>
      list(`/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`, 'jobs'),
    checkRuns: (sha) => list(`/commits/${sha}/check-runs?filter=all&per_page=100`, 'check_runs'),
    statuses: (sha) => list(`/commits/${sha}/statuses?per_page=100`),
    compareStatus: async (b, h) => (await get(`/compare/${b}...${h}?per_page=1`)).status,
    /** Todos os commits de h que b não tem, de qualquer pai (forma do /commits). */
    pushCommits: (b, h) => list(`/compare/${b}...${h}?per_page=100`, 'commits'),
    createCommit: (body) => send('POST', '/git/commits', body),
    createRef: (ref, sha) => send('POST', '/git/refs', { ref: `refs/heads/${ref}`, sha }),
    updateRef: (ref, sha) => send('PATCH', `/git/refs/heads/${ref}`, { sha, force: true }),
    createPull: (body) => send('POST', '/pulls', body),
    openPullsFrom: (owner, ref) => list(`/pulls?state=open&head=${enc(`${owner}:${ref}`)}`),
    ensureLabel: async (name, color) => {
      try {
        await send('POST', '/labels', { name, color });
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 422)) throw err;
      }
    },
    openIssues: (label) => list(`/issues?state=open&labels=${enc(label)}&per_page=100`),
    /** `since`: só as atualizadas desde então (o filtro da API é por updated_at). */
    allIssues: (label, since) =>
      list(`/issues?state=all&labels=${enc(label)}&since=${enc(since)}&per_page=100`),
    createIssue: (body) => send('POST', '/issues', body),
    commentIssue: (n, body) => send('POST', `/issues/${n}/comments`, { body }),
    issueComments: (n) => list(`/issues/${n}/comments?per_page=100`),
    closeIssue: (n) => send('PATCH', `/issues/${n}`, { state: 'closed' }),
    workflow: (file) => get(`/actions/workflows/${enc(file)}`),
    gateRunsFor: (file, sha) =>
      list(`/actions/workflows/${enc(file)}/runs?head_sha=${sha}&per_page=100`, 'workflow_runs'),
    workflowRuns: (file, branch, since) =>
      list(
        `/actions/workflows/${enc(file)}/runs?branch=${enc(branch)}` +
          `&created=${enc(`>=${since}`)}&per_page=100`,
        'workflow_runs',
      ),
  };
}

/** Config do repo, validada: campo ausente ou de tipo errado lança. */
function loadConfig(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const isStrList = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string' && s);
  if (!isStrList(raw.owners) || raw.owners.length === 0) {
    throw new Error(`${file}: owners tem de ser lista não vazia de logins`);
  }
  if (!isStrList(raw.requiredChecks)) {
    throw new Error(`${file}: requiredChecks tem de ser lista de nomes de check`);
  }
  if (typeof raw.gateWorkflow !== 'string' || !raw.gateWorkflow.endsWith('.yml')) {
    throw new Error(`${file}: gateWorkflow tem de ser o arquivo .yml do gate`);
  }
  const exemptPaths = raw.exemptPaths ?? [];
  if (!isStrList(exemptPaths)) {
    throw new Error(`${file}: exemptPaths, se existir, tem de ser lista de globs`);
  }
  return {
    owners: raw.owners,
    requiredChecks: raw.requiredChecks,
    gateWorkflow: raw.gateWorkflow,
    exemptPaths: exemptPaths.map(globToRegExp),
  };
}

/**
 * Glob no estilo do `paths` do Actions, o subconjunto que os configs usam:
 * `**` casa qualquer coisa (barras inclusive), `*` não cruza barra, `?` um
 * caractere. O resto é literal.
 */
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*' && glob[i + 2] === '/') {
      re += '(?:.*/)?'; // `**/` casa zero ou mais diretórios: `**/*.md` pega o README.md da raiz
      i += 2;
    } else if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[\\^$.|+()[\]{}]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/**
 * A PR só mexe em caminhos isentos (o `paths-ignore` do CI do repo)? Rename
 * conta pelos dois nomes: tirar código de src/ para docs/ não é só doc. Para na
 * primeira página com arquivo não isento; PR com mais de MAX_PAGES páginas de
 * arquivos não é isenta (julga-se pelos checks), em vez de falhar o push.
 */
async function onlyExempt(api, pr, exempt) {
  if (exempt.length === 0) return false;
  const isento = (f) => typeof f === 'string' && exempt.some((re) => re.test(f));
  let algum = false;
  try {
    for await (const files of api.pullFilePages(pr.number)) {
      for (const f of files) {
        if (!isento(f.filename) || (f.previous_filename && !isento(f.previous_filename))) {
          return false;
        }
        algum = true;
      }
    }
  } catch (err) {
    if (err instanceof PageLimitError) return false;
    throw err;
  }
  return algum;
}

/** Milissegundos de `iso`; ausente ou ilegível lança. */
function timeOf(iso, onde) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) throw new Error(`sem data utilizável (${iso}) em ${onde}`);
  return t;
}

/** Valor do trailer `nome` (última ocorrência), ou null. */
function trailerOf(message, nome) {
  const re = new RegExp(`^${nome}:[ \\t]*(\\S.*?)[ \\t]*$`, 'gm');
  let valor = null;
  for (const m of String(message || '').matchAll(re)) valor = m[1];
  return valor;
}

/**
 * Trailer `nome` só no bloco final da mensagem (o último parágrafo), como o git
 * lê trailers. Linha solta no meio — o título de uma PR que o merge commit
 * copia, um parágrafo do corpo — não vale.
 */
function trailerBlockOf(message, nome) {
  const paragrafos = String(message || '')
    .trim()
    .split(/\n[ \t]*\n/);
  return trailerOf(paragrafos[paragrafos.length - 1], nome);
}

const short = (sha) => String(sha).slice(0, 9);

/**
 * Cadeia de primeiros pais de `after` até `before` (exclusivo).
 * { commits, closed }: closed=false se não chegou em before (raiz ou MAX_CHAIN).
 */
async function firstParentChain(api, before, after, max = MAX_CHAIN) {
  const commits = [];
  let sha = after;
  while (sha !== before) {
    if (commits.length >= max) return { commits, closed: false };
    const c = await api.gitCommit(sha);
    commits.push(c);
    if (!c.parents?.length) return { commits, closed: false };
    sha = c.parents[0].sha;
  }
  return { commits, closed: true };
}

/** Um workflow por arquivo e evento: push e pull_request do mesmo .yml são dois. */
const workflowKey = (wr) => `${wr.path || ''}@${wr.event || ''}`;

/**
 * Os checks do head estavam verdes no merge? Devolve os problemas (vazio = verde).
 *
 * Do Actions, por workflow e evento, vale a run mais nova criada até o merge, e
 * todos os checks dela: dois workflows com um job de mesmo nome são checks
 * diferentes (o verde de um não esconde o vermelho do outro), enquanto re-run e
 * nova run do mesmo workflow substituem a anterior. O workflow sai do run id no
 * details_url do check, mapeado pelas runs do Actions naquele SHA, com o evento
 * (push e pull_request do mesmo workflow são checks diferentes). Runs de
 * IGNORED_EVENTS ficam de fora. Run com mais de
 * uma tentativa conta só os jobs da tentativa que era a atual no merge. Check
 * de app externo: a última execução iniciada até o merge, por app e nome.
 */
async function checksAtMerge(api, headSha, mergedAt, requiredChecks) {
  const merged = timeOf(mergedAt, `merged_at do head ${short(headSha)}`);
  const problems = [];
  const greenNames = new Set();
  const successNames = new Set();
  const seenNames = new Set();

  const [checks, runsDoActions, statusList] = await Promise.all([
    api.checkRuns(headSha),
    api.actionsRunsFor(headSha),
    api.statuses(headSha),
  ]);
  const workflowOf = new Map(runsDoActions.map((wr) => [String(wr.id), wr]));
  // A newer run of the same workflow/event replaces the whole prior check set.
  // Keeping old matrix names lets a cancelled job from a previous run veto a
  // newer green run when that run expands to a different set of job names.
  // Runs are ordered and excluded by creation (the first attempt): a re-run
  // after the merge moves run_started_at, and must not hand the verdict back
  // to an older run of the same workflow.
  const latestWorkflowRun = new Map();
  for (const wr of runsDoActions) {
    // Os checks dela também saem abaixo: a chave dela nunca ganha run julgada.
    if (IGNORED_EVENTS.has(wr.event)) continue;
    const criado = wr.created_at || wr.run_started_at;
    const inicio = criado ? timeOf(criado, `workflow run ${wr.id}`) : Infinity;
    if (inicio > merged) continue;
    const key = workflowKey(wr);
    const atual = latestWorkflowRun.get(key);
    if (!atual || inicio >= atual.inicio) latestWorkflowRun.set(key, { wr, inicio });
  }
  // The attempt that was current at the merge: the last one started up to it.
  // A run whose attempts all started later was still queued at the merge, and
  // its first attempt is judged (its checks had no conclusion yet, so they
  // count as pending below). An attempt without run_started_at is not skipped:
  // fail closed. Returns the attempt number and the run as it was in it.
  const tentativaNoMerge = async (wr) => {
    let n = Number(wr.run_attempt || 1);
    let estado = wr;
    while (
      n > 1 &&
      estado.run_started_at &&
      timeOf(estado.run_started_at, `run ${wr.id}`) > merged
    ) {
      n--;
      estado = await api.actionsRunAttempt(wr.id, n);
    }
    return { n, estado };
  };
  // A partial rerun reuses successful jobs from prior attempts. Its attempt
  // jobs endpoint lists the job IDs of that attempt, including reused jobs, and
  // omits replaced failed jobs; check runs list every attempt's jobs.
  const julgadas = await Promise.all(
    [...latestWorkflowRun.values()].map(async ({ wr }) => ({
      wr,
      ...(await tentativaNoMerge(wr)),
    })),
  );
  const jobsDaTentativa = new Map(
    await Promise.all(
      julgadas
        .filter(({ wr }) => Number(wr.run_attempt || 1) > 1)
        .map(async ({ wr, n }) => {
          const jobs = await api.actionsJobsForAttempt(wr.id, n);
          return [String(wr.id), { n, ids: new Set(jobs.map((job) => String(job.id))) }];
        }),
    ),
  );
  // A run em si também tem de ter concluído até o merge: um workflow que falha
  // antes de criar jobs (startup_failure, YAML inválido) ou está na fila sem
  // jobs não deixa check-run nenhum, e passaria calado. A API de runs não dá a
  // hora do fim; o updated_at da tentativa é o que mais se aproxima.
  for (const { wr, n, estado } of julgadas) {
    const fim = estado.updated_at ? Date.parse(estado.updated_at) : NaN;
    if (
      estado.status !== 'completed' ||
      !OK_CONCLUSIONS.has(estado.conclusion) ||
      !(fim <= merged)
    ) {
      const como = estado.status === 'completed' ? estado.conclusion : estado.status;
      problems.push(
        `workflow "${wr.name || wr.path}" sem conclusão válida no merge ` +
          `(tentativa ${n}: ${como ?? '?'}${fim > merged ? ', terminou depois' : ''})`,
      );
    }
  }
  // Check do Actions situa-se pela run dele, não pelo started_at: o GitHub
  // reescreve o started_at para a hora em que o runner PEGA o job (medido: job
  // criado 13:36:10, started_at 13:47:09), então um job na fila no merge parece
  // "iniciado depois" e sairia da conta. Da run julgada (a mais nova criada até
  // o merge, na tentativa vigente nele) contam TODOS os checks, inclusive o job
  // que só nasce depois do merge por depender de outro: sem conclusão no merge
  // é pendente. Run criada depois do merge não conta. Check sem run do Actions
  // (app externo) segue pelo started_at, a última execução iniciada até o merge.
  const avaliar = [];
  const ultimo = new Map();
  for (const run of checks) {
    const runId = /\/actions\/runs\/(\d+)/.exec(run.details_url || '')?.[1];
    const wr = runId ? workflowOf.get(runId) : null;
    if (wr) {
      const julgada = latestWorkflowRun.get(workflowKey(wr));
      if (!julgada || String(julgada.wr.id) !== String(wr.id)) continue;
      const tentativa = jobsDaTentativa.get(runId);
      if (tentativa) {
        const jobId = /\/job\/(\d+)/.exec(run.details_url || '')?.[1];
        if (!jobId) {
          problems.push(`check "${run.name}" sem job id para confirmar a tentativa ${tentativa.n}`);
          continue;
        }
        if (!tentativa.ids.has(jobId)) continue;
      }
      avaliar.push(run);
      continue;
    }
    const inicio = run.started_at ? timeOf(run.started_at, run.html_url) : Infinity;
    if (inicio > merged) continue;
    const key = `${run.app?.id ?? '?'}:${runId ? `run ${runId}` : ''}:${run.name}`;
    const atual = ultimo.get(key);
    if (!atual || inicio >= atual.inicio) ultimo.set(key, { run, inicio });
  }
  for (const { run } of ultimo.values()) avaliar.push(run);
  for (const run of avaliar) {
    seenNames.add(run.name);
    const fim = run.completed_at ? Date.parse(run.completed_at) : NaN;
    if (run.status !== 'completed' || !(fim <= merged)) {
      problems.push(`check "${run.name}" pendente no merge (ainda não tinha terminado)`);
    } else if (!OK_CONCLUSIONS.has(run.conclusion)) {
      problems.push(`check "${run.name}" estava ${run.conclusion} no merge`);
    } else {
      greenNames.add(run.name);
      if (run.conclusion === 'success') successNames.add(run.name);
    }
  }

  // A API devolve os status do mais novo para o mais antigo.
  const vistos = new Set();
  for (const st of statusList) {
    if (timeOf(st.created_at, `status ${st.context}`) > merged || vistos.has(st.context)) continue;
    vistos.add(st.context);
    seenNames.add(st.context);
    if (st.state === 'success') {
      greenNames.add(st.context);
      successNames.add(st.context);
    } else problems.push(`status "${st.context}" estava ${st.state} no merge`);
  }

  // Obrigatório que ficou vermelho já está acima. Aqui: o que nem rodou antes do
  // merge, e o que só foi pulado — skipped não prova nada (o caso da #135 com um `if:`).
  for (const nome of requiredChecks) {
    if (!seenNames.has(nome)) {
      problems.push(`check obrigatório "${nome}" não rodou no head antes do merge`);
    } else if (greenNames.has(nome) && !successNames.has(nome)) {
      problems.push(`check obrigatório "${nome}" foi pulado (skipped/neutral), não passou`);
    }
  }
  if (successNames.size === 0) problems.push('nenhum check com success no head antes do merge');
  return problems;
}

/** Commit gravado pelo gate via API de git data: autor o bot, committer e assinatura do GitHub. */
const isGateRevertCommit = (c) =>
  c.author?.email === BOT_EMAIL &&
  c.committer?.email === GITHUB_COMMITTER &&
  c.verification?.verified === true &&
  Boolean(trailerBlockOf(c.message, 'Gate-Restores'));

const SEM_LACO =
  'o push contém um revert do próprio gate: sem revert automático (evita laço); o dono decide';

/**
 * A PR vem de um branch de revert do gate? Qualquer autor: sem "Allow GitHub
 * Actions to create and approve pull requests", o gate só deixa o branch, e
 * quem abre a PR pelo link da issue é o dono. Quem garante é o head (ver judgePr).
 */
const isGateRevertPr = (pr) => Boolean(pr.head?.ref?.startsWith(REVERT_PREFIX));

/**
 * Regra de restauração: `head` (o commit que o gate gravou) desfaz o push que
 * os trailers dizem, e o commit no main tem a árvore de um ancestral? Vale para
 * merge, squash e rebase: os três põem no main a árvore do head.
 */
async function restoreProblems(api, head, commit) {
  const restores = trailerBlockOf(head.message, 'Gate-Restores');
  const [, de, ate] =
    /^([0-9a-f]{40})\.\.([0-9a-f]{40})$/.exec(trailerBlockOf(head.message, 'Gate-Reverts') || '') ||
    [];
  if (!restores || restores !== de || ate !== head.parents?.[0]?.sha || de === ate) {
    return [
      'trailers Gate-Restores/Gate-Reverts não descrevem o revert do push sobre o qual ele foi gravado',
    ];
  }
  const alvo = await api.gitCommit(restores);
  if (alvo.tree.sha !== commit.tree.sha) {
    return [`árvore difere da de ${short(restores)} (o main andou antes do merge do revert?)`];
  }
  const rel = await api.compareStatus(restores, commit.sha);
  if (rel !== 'ahead') return [`${short(restores)} não é ancestral do commit (compare: ${rel})`];
  return [];
}

/** Veredito de um commit da cadeia: { sha, kind, pr, problems }. */
async function judgeCommit(api, commit, pushShas, ctx) {
  // A associação commit→PR é eventualmente consistente: logo depois do merge
  // ela pode vir vazia por alguns segundos, ou com a PR ainda sem merged_at e
  // merge_commit_sha, e um merge legítimo viraria "push direto" com revert.
  // Nenhuma PR que sirva (vazia ou toda filtrada) é tentada de novo antes de
  // concluir. Por commit: o judgePush para no primeiro reprovado, então um push
  // direto longo só espera no topo; um rebase-merge com a associação atrasada
  // em vários commits ganha a espera em cada um.
  const servem = async () =>
    (await api.pullsForCommit(commit.sha)).filter(
      (p) => p.merged_at && p.base?.ref === ctx.branch && pushShas.has(p.merge_commit_sha),
    );
  let pulls = await servem();
  for (let restam = PULLS_RETRIES; pulls.length === 0 && restam > 0; restam--) {
    await new Promise((ok) => setTimeout(ok, ctx.retryMs ?? 10000));
    pulls = await servem();
  }
  const pr = pulls.find((p) => p.merge_commit_sha === commit.sha) || pulls[0];
  if (!pr) {
    return {
      sha: commit.sha,
      kind: 'direct',
      pr: null,
      problems: ['sem PR mergeada (push direto)'],
    };
  }
  // O GitHub assina o que ele mesmo grava no merge (merge, squash, rebase e o
  // commit de revert da API). Merge feito localmente e empurrado também marca a
  // PR como mergeada, com o commit empurrado no merge_commit_sha — e pode
  // carregar código que nenhum check viu.
  if (commit.committer?.email !== GITHUB_COMMITTER || commit.verification?.verified !== true) {
    return {
      sha: commit.sha,
      kind: 'local',
      pr,
      problems: ['commit não foi gravado pelo GitHub no merge da PR (merge local empurrado?)'],
    };
  }
  const cached = ctx.porPr?.get(pr.number);
  if (cached) return { ...cached, sha: commit.sha };
  const r = await judgePr(api, pr, commit, ctx);
  ctx.porPr?.set(pr.number, r);
  return r;
}

/** Veredito da PR (uma vez por PR: rebase-merge põe N commits da mesma PR no push). */
async function judgePr(api, pr, commit, ctx) {
  // O head tem de ser o commit que o próprio gate gravou: qualquer um com write
  // empurra no branch gate/revert-* um commit com a árvore do push reprovado.
  // Sem ele, a PR é julgada como qualquer outra (e a reprovação diz por quê).
  const head = isGateRevertPr(pr) ? await api.gitCommit(pr.head.sha) : null;
  const semRevertDoGate = head && !isGateRevertCommit(head);
  if (head && !semRevertDoGate) {
    const restore = await restoreProblems(api, head, commit);
    if (restore.length === 0) return { sha: commit.sha, kind: 'revert', pr, problems: [] };
    // A regra não fecha; um CI rodado à mão na PR de revert ainda vale.
    const checks = await checksAtMerge(api, pr.head.sha, pr.merged_at, ctx.requiredChecks);
    return {
      sha: commit.sha,
      kind: 'revert',
      pr,
      problems: checks.length ? restore.concat(checks) : [],
    };
  }
  // CI que não dispara para docs (paths-ignore) não deixa check a cobrar.
  if (await onlyExempt(api, pr, ctx.exemptPaths)) {
    return { sha: commit.sha, kind: 'exempt', pr, problems: [] };
  }
  const problems = await checksAtMerge(api, pr.head.sha, pr.merged_at, ctx.requiredChecks);
  if (semRevertDoGate && problems.length) {
    problems.unshift(
      `PR em ${pr.head.ref} sem o commit de revert gravado pelo gate: julgada como PR comum`,
    );
  }
  return { sha: commit.sha, kind: 'pr', pr, problems };
}

/** Julga o push inteiro. { violations, results, chain } — violations vazio = aprovado. */
async function judgePush(api, event, ctx) {
  const violations = [];
  if (event.forced) violations.push('push forçado no branch padrão');
  if (event.before === ZERO_SHA) violations.push('criação do branch padrão por push');
  // Já reprovado (forçado, criação): só o topo interessa (bypass, revert do
  // bot), e descer 100 commits que nunca chegam em before só gasta o prazo.
  const max = violations.length ? 1 : MAX_CHAIN;
  const { commits, closed } = await firstParentChain(api, event.before, event.after, max);
  if (!closed && max === MAX_CHAIN && event.before !== ZERO_SHA) {
    // Também o rebase-merge de uma PR com mais de MAX_CHAIN commits: ler mais
    // custaria duas chamadas por commit contra o teto de 1.000/h do token.
    violations.push(
      `a cadeia de primeiros pais não chega em ${short(event.before)} em ${MAX_CHAIN} commits ` +
        `(rebase-merge de PR com mais de ${MAX_CHAIN} commits? use squash ou merge commit)`,
    );
  }
  if (commits.length === 0) violations.push('push sem commit a julgar (before igual a after)');
  const pushShas = new Set(commits.map((c) => c.sha));
  const results = [];
  if (violations.length === 0) {
    const porPr = new Map();
    // Para no primeiro commit reprovado: ele já reprova o push inteiro, e julgar
    // os de baixo só gasta prazo e chamadas de API.
    for (const c of commits) {
      const r = await judgeCommit(api, c, pushShas, { ...ctx, porPr });
      results.push(r);
      if (r.problems.length) break;
    }
  }
  for (const r of results) {
    for (const p of r.problems)
      violations.push(`${short(r.sha)}${r.pr ? ` (PR #${r.pr.number})` : ''}: ${p}`);
  }
  return { violations, results, chain: commits };
}

/** Abre a PR de revert. { url } ou { branch, compare, error } ou { error }. */
async function openRevert(api, event, ctx) {
  if (event.before === ZERO_SHA) return { error: 'sem estado anterior para restaurar' };
  // Push forçado reescreveu a história: `before` já não é ancestral, e a PR de
  // revert nunca passaria pela regra de restauração. Voltar é força de volta.
  if (event.forced) {
    return {
      error:
        `push forçado: restaurar a história com \`git push --force-with-lease=${ctx.branch}:${event.after} ` +
        `origin ${event.before}:${ctx.branch}\` (ato do dono, com bypass)`,
    };
  }
  const head = await api.branchHead(ctx.branch);
  if (head !== event.after) {
    return { error: `o ${ctx.branch} andou desde o push (head ${short(head)}): reverter à mão` };
  }
  // O revert do gate pode estar fora da cadeia de primeiros pais: um
  // `git merge --no-ff origin/gate/revert-*` local deixa o commit do bot como
  // 2º pai. Qualquer commit do push, de qualquer pai, conta; erro aqui cai no
  // catch do chamador, e sem revert.
  const doPush = await api.pushCommits(event.before, event.after);
  if (doPush.some((c) => isGateRevertCommit({ ...c.commit, sha: c.sha }))) {
    return { error: SEM_LACO };
  }
  const antes = await api.gitCommit(event.before);
  const ref = `${REVERT_PREFIX}${event.after.slice(0, 12)}`;
  const message =
    `revert: restaura ${ctx.branch} a ${short(event.before)} (gate de procedência)\n\n` +
    `O push ${short(event.before)}..${short(event.after)} de @${ctx.actor} reprovou no gate:\n` +
    ctx.violations.map((v) => `- ${v}`).join('\n') +
    `\n\nRun: ${ctx.runUrl}\n\nGate-Restores: ${event.before}\nGate-Reverts: ${event.before}..${event.after}\n`;
  let commit;
  try {
    commit = await api.createCommit({ message, tree: antes.tree.sha, parents: [event.after] });
    try {
      await api.createRef(ref, commit.sha);
    } catch (err) {
      // Só o 422 de branch existente (re-run); o de workflow sem permissão também é 422.
      if (!(err instanceof ApiError && err.status === 422 && /already exists/i.test(err.detail)))
        throw err;
      await api.updateRef(ref, commit.sha);
    }
  } catch (err) {
    if (err instanceof ApiError && /workflow/i.test(err.detail)) {
      return {
        error:
          'o push mexe em .github/workflows e o GITHUB_TOKEN não pode gravar isso: reverter à mão',
      };
    }
    throw err;
  }
  const compare = `${ctx.serverUrl}/${ctx.repo}/compare/${ctx.branch}...${ref}?expand=1`;
  const body =
    `Restaura \`${ctx.branch}\` à árvore de ${event.before}, desfazendo o push ` +
    `${short(event.before)}..${short(event.after)} de @${ctx.actor}, que reprovou no gate de procedência:\n\n` +
    ctx.violations.map((v) => `- ${v}`).join('\n') +
    `\n\nRun do gate: ${ctx.runUrl}\n\n` +
    'Esta PR não tem CI: PR aberta com o `GITHUB_TOKEN` não dispara workflow. O gate a aceita pela ' +
    'regra de restauração (árvore igual à de um ancestral do main), desde que o main não ande antes ' +
    'do merge. Se o push era legítimo, feche esta PR e registre o bypass (docs/provenance-gate.md).';
  try {
    const pr = await api.createPull({
      title: `[gate] Reverte o push ${short(event.after)} no ${ctx.branch}`,
      head: ref,
      base: ctx.branch,
      body,
    });
    return { url: pr.html_url };
  } catch (err) {
    if (err instanceof ApiError && err.status === 422) {
      const [aberta] = await api.openPullsFrom(ctx.repo.split('/')[0], ref);
      if (aberta) return { url: aberta.html_url };
    }
    if (err instanceof ApiError && err.status === 403) {
      return {
        branch: ref,
        compare,
        error:
          'o GitHub Actions não tem permissão de abrir PR neste repo (Settings → Actions → General → ' +
          '"Allow GitHub Actions to create and approve pull requests"); o branch do revert está pronto',
      };
    }
    throw err;
  }
}

/**
 * Abre a issue `title` com `label`, ou comenta na aberta de mesmo título. Devolve
 * a URL. `jaAberta` (undefined = procurar) poupa a listagem a quem já a fez.
 */
async function fileIssue(api, label, color, title, body, jaAberta) {
  await api.ensureLabel(label, color);
  const aberta =
    jaAberta !== undefined
      ? jaAberta
      : (await api.openIssues(label)).find((i) => i.title === title && !i.pull_request);
  if (aberta) {
    await api.commentIssue(aberta.number, body);
    return aberta.html_url;
  }
  return (await api.createIssue({ title, body, labels: [label] })).html_url;
}

const lista = (itens) => (itens.length ? itens.map((v) => `- ${v}`).join('\n') : '- nada');

/**
 * O Gate-Bypass veio de texto que o autor da PR controla? O merge commit copia
 * o título, e o squash copia corpo e mensagens dos commits: quem só abre a PR
 * não pode ganhar o bypass porque o dono clicou em merge. Devolve "PR #N" ou null.
 */
async function bypassFromPr(api, results) {
  // Só linha que COMEÇA com o trailer vira trailer na mensagem; citação no meio
  // de uma frase (a doc do gate, esta PR) não conta.
  const tem = (texto) => /^Gate-Bypass:/m.test(String(texto || ''));
  const vistas = new Set();
  for (const { pr } of results) {
    if (!pr || vistas.has(pr.number)) continue;
    vistas.add(pr.number);
    if (tem(pr.title) || tem(pr.body)) return `PR #${pr.number}`;
    for (const c of await api.pullCommits(pr.number)) {
      if (tem(c.commit?.message)) return `PR #${pr.number}`;
    }
  }
  return null;
}

/** O gate. Devolve o código de saída; `out` recebe cada linha do relatório. */
async function runGate({ api, event, actor, config, repo, serverUrl, runUrl, out, retryMs }) {
  const branch = event.repository?.default_branch;
  if (!branch) throw new Error('evento sem repository.default_branch');
  if (event.ref !== `refs/heads/${branch}`) {
    // No dispatch, o script é o do head do ref disparado: fora do branch padrão
    // ele julgaria o padrão com o script de outro branch.
    if (event.manual)
      throw new Error(`dispatch em ${event.ref}: rode no branch padrão (${branch})`);
    out(`push em ${event.ref}, não no branch padrão (${branch}): nada a julgar`);
    return 0;
  }
  if (event.deleted || event.after === ZERO_SHA) {
    out(
      `o branch padrão ${branch} foi APAGADO por @${actor}: restaurar à mão a partir de ${event.before}`,
    );
    return 1;
  }
  // Evento sem os dois SHAs montaria cadeia vazia, e cadeia vazia não tem o que reprovar.
  for (const campo of ['before', 'after']) {
    if (!/^[0-9a-f]{40}$/.test(String(event[campo]))) {
      throw new Error(`evento sem ${campo} utilizável (${event[campo]})`);
    }
  }
  if (event.manual) {
    // O intervalo digitado tem de ser um trecho da história do branch: `before`
    // na cadeia de primeiros pais do head, e `after` entre os dois. Um commit
    // qualquer (2º pai de um merge, outro branch) julgaria o que não entrou.
    const { commits, closed } = await firstParentChain(
      api,
      event.before,
      event.head,
      HEALTH_MAX_COMMITS,
    );
    if (!closed) {
      throw new Error(
        `inputs.before ${short(event.before)} não está na cadeia de primeiros pais de ${branch} ` +
          `até o head ${short(event.head)} (${HEALTH_MAX_COMMITS} commits)`,
      );
    }
    if (event.after !== event.head && !commits.some((c) => c.sha === event.after)) {
      throw new Error(
        `inputs.after ${short(event.after)} não está entre before e o head na cadeia de primeiros pais`,
      );
    }
  }
  const ctx = {
    branch,
    actor,
    repo,
    serverUrl,
    runUrl,
    requiredChecks: config.requiredChecks,
    exemptPaths: config.exemptPaths,
    retryMs,
  };
  const intervalo = `${short(event.before)}..${short(event.after)}`;
  const { violations, results, chain } = await judgePush(api, event, ctx);

  const topo = chain[0];
  const motivo = topo ? trailerBlockOf(topo.message, 'Gate-Bypass') : null;
  // O bypass é do dono que ESCREVEU o commit do topo, não só de quem empurra ou
  // dispara: um dispatch do dono sobre um commit alheio com o trailer não vale.
  let recusa = null;
  if (motivo && event.manual) {
    // No dispatch, o "autor" do commit é só o e-mail que quem o escreveu pôs,
    // sem verificação: o dono rejulgando um commit alheio viraria bypass.
    recusa = 'bypass não vale em workflow_dispatch; empurre um commit com o trailer';
  } else if (motivo && !config.owners.includes(actor)) {
    recusa = `@${actor} não está em owners`;
  } else if (
    motivo &&
    !results.some((r) => r.sha === topo.sha && r.pr) &&
    (topo.parents?.length > 1 || topo.committer?.email === GITHUB_COMMITTER)
  ) {
    // Sem a PR do topo julgada (associação vazia, push forçado, criação), o
    // bypassFromPr não tem conteúdo de PR a conferir. Merge de PR (mais de um
    // pai) ou commit gravado pelo GitHub (merge pela UI, que copia o título da
    // PR para a mensagem) pode trazer o trailer de quem só abriu a PR: aqui o
    // bypass só vale em commit que o próprio dono criou e empurrou.
    recusa =
      `o commit ${short(topo.sha)} é merge de PR ou foi gravado pelo GitHub, sem a PR ` +
      'associada para conferir de onde veio o trailer';
  } else if (motivo) {
    // Merge commit pela UI: o autor é quem mergeou. Squash e rebase: o autor é o
    // da PR, e quem escreveu a mensagem é quem mergeou (merged_by), se o
    // commit foi gravado pelo GitHub.
    let autor = await api.commitAuthorLogin(topo.sha);
    const daPr = results.find((r) => r.sha === topo.sha && r.pr && r.kind !== 'local');
    if (!config.owners.includes(autor) && daPr) {
      autor = (await api.getPull(daPr.pr.number)).merged_by?.login ?? autor;
    }
    if (!config.owners.includes(autor)) {
      recusa = `o commit ${short(topo.sha)} é de @${autor ?? '?'}, não de um dono`;
    } else {
      const pr = await bypassFromPr(api, results);
      if (pr) recusa = `veio do conteúdo da ${pr}`;
    }
  }
  // Bypass válido num push que passaria sem ele não tem o que ignorar: sem
  // issue de bypass (o pós-incidente seria de nada), segue como aprovação.
  if (motivo && !recusa && violations.length === 0) {
    out(`Gate-Bypass do dono sem efeito: o push passa sem ele (${motivo})`);
  } else if (motivo && !recusa) {
    const url = await fileIssue(
      api,
      LABEL_BYPASS,
      'd93f0b',
      `Gate de procedência: bypass do dono em ${branch}@${short(event.after)}`,
      `@${actor} usou o bypass de emergência no push ${intervalo}.\n\n` +
        `**Motivo:** ${motivo}\n\n**O que o gate teria dito:**\n${lista(violations)}\n\n` +
        `Run: ${runUrl}\n\nFeche esta issue depois de registrar o pós-incidente.`,
    );
    out(`BYPASS do dono (@${actor}): ${motivo}`);
    out(`o gate teria dito:\n${lista(violations)}`);
    out(`auditoria: ${url}`);
    return 0;
  }
  // Recusado, o trailer não vale nada: nem aprova, nem reprova um push que
  // passaria. Fica o aviso na run e, se o push reprovar, na issue.
  const aviso = recusa ? `trailer Gate-Bypass ignorado: ${recusa}` : null;
  if (aviso) out(`aviso: ${aviso}`);

  if (violations.length === 0) {
    const comoPassou = {
      revert: 'revert do gate, árvore restaurada',
      exempt: 'só caminhos isentos de CI',
      pr: 'verde no head antes do merge',
    };
    const prs = new Set(results.map((r) => `#${r.pr.number} (${comoPassou[r.kind]})`));
    out(`aprovado: ${intervalo} veio de ${[...prs].join(', ')}`);
    return 0;
  }

  out(`REPROVADO: ${intervalo} empurrado por @${actor}\n${lista(violations)}`);
  // Revert do gate no push: pela PR dele, ou o commit do bot empurrado direto
  // (cherry-pick). Revertê-lo de novo restauraria o push que ele desfez.
  const doGate = results.some((r) => r.kind === 'revert') || chain.some(isGateRevertCommit);
  let revert;
  if (doGate) {
    revert = { error: SEM_LACO };
  } else if (event.manual) {
    revert = {
      error:
        'julgamento por workflow_dispatch: sem revert automático, o intervalo pode ter merges ' +
        'legítimos depois do push órfão; reverter só o push à mão',
    };
  } else {
    try {
      revert = await openRevert(api, event, { ...ctx, violations });
    } catch (err) {
      revert = { error: `falhou ao abrir o revert: ${err.message}` };
    }
  }
  const linhaRevert = revert.url
    ? `PR de revert: ${revert.url}`
    : `Sem PR de revert: ${revert.error}${revert.compare ? `\nAbra pelo link: ${revert.compare}` : ''}`;
  out(linhaRevert);
  try {
    const url = await fileIssue(
      api,
      LABEL_FAIL,
      'b60205',
      `Gate de procedência: ${branch}@${short(event.after)} reprovado`,
      `O push ${intervalo} de @${actor} no \`${branch}\` não veio de PR mergeada com os checks verdes:\n\n` +
        `${lista(violations)}\n\n${aviso ? `Aviso: ${aviso}.\n\n` : ''}${linhaRevert}\n\nRun: ${runUrl}\n\n` +
        'Push legítimo de emergência: o dono registra o bypass (trailer `Gate-Bypass: <motivo>` num ' +
        'commit do topo) e fecha o revert. Ver docs/provenance-gate.md.',
    );
    out(`issue: ${url}`);
  } catch (err) {
    out(`não abriu a issue: ${err.message}`);
  }
  return 1;
}

/** Inteiro positivo de env[nome], ou o padrão; inválido lança (NaN calaria o vigia). */
function intOf(env, nome) {
  const bruto = String(env[nome] ?? '').trim();
  if (bruto === '') return DEFAULTS[nome];
  if (!/^\d+$/.test(bruto) || Number(bruto) === 0) {
    throw new Error(`${nome}="${env[nome]}" não é um inteiro positivo (ex.: ${DEFAULTS[nome]})`);
  }
  return Number(bruto);
}

/** Problemas de saúde do gate (vazio = saudável). */
async function healthProblems({ api, config, branch, now, limits }) {
  const problems = [];
  let wf;
  try {
    wf = await api.workflow(config.gateWorkflow);
  } catch (err) {
    // Workflow apagado (ou renomeado sem o config): é o alarme, não erro do vigia.
    if (!(err instanceof ApiError && err.status === 404)) throw err;
    return [`o workflow do gate (${config.gateWorkflow}) está ausente do repo: o gate não roda`];
  }
  if (wf.state !== 'active') problems.push(`o workflow ${config.gateWorkflow} está ${wf.state}`);
  const instalado = timeOf(wf.created_at, 'workflow do gate');
  const floor = Math.max(now - limits.lookbackDays * 86400000, instalado);
  const since = new Date(floor - 86400000).toISOString().slice(0, 10);

  // O head ANTES das runs: um push que chega entre as duas leituras não pode
  // aparecer como head sem run (a run dele nasceu depois da listagem).
  const head = await api.branchHead(branch);
  const { chain, truncado } = await firstParentWindow(api, branch, head, floor, instalado);

  // Por SHA: o veredito é o da run de PUSH mais recente (um dispatch posterior no
  // mesmo head não apaga um push reprovado); dispatch só julga SHA sem push.
  // Todas as runs, de qualquer evento, contam para a cobertura do intervalo.
  const veredito = new Map();
  const inicios = new Map();
  // Piso das issues de reprovação: a issue nasce durante a run, então não é
  // mais velha que a run mais antiga que o vigia vai olhar (as do `created>=`
  // e as achadas por SHA, de antes da janela).
  let pisoIssues = floor - 86400000;
  const registra = (run) => {
    if (run.event !== 'push' && run.event !== 'workflow_dispatch') return;
    pisoIssues = Math.min(pisoIssues, timeOf(run.created_at, run.html_url));
    // O intervalo vem do run-name; o `after` dele é o SHA julgado (um dispatch
    // com `after` explícito roda no head, mas julga outro commit).
    const [, before, after = run.head_sha] =
      /^gate ([0-9a-f]{40})\.\.([0-9a-f]{40})$/.exec(run.display_title || '') || [];
    const atual = veredito.get(after);
    const melhor =
      !atual ||
      (run.event === 'push' && atual.event !== 'push') ||
      (run.event === atual.event && run.id > atual.id);
    if (melhor) veredito.set(after, run);
    const julgou = run.event === 'workflow_dispatch' && run.conclusion === 'success';
    inicios.set(after, [...(inicios.get(after) || []), { before, julgou, run }]);
  };
  for (const run of await api.workflowRuns(config.gateWorkflow, branch, since)) registra(run);
  // Commit local com data anterior à janela (bypass do dono, push direto antigo)
  // ainda é percorrido, mas a run dele ficou fora do `created>=`: busca por SHA.
  for (const c of chain) {
    if (c.date < floor && !veredito.has(c.sha)) {
      for (const run of await api.gateRunsFor(config.gateWorkflow, c.sha)) registra(run);
    }
  }
  // Dispatch verde com `after` = o SHA: rejulgou o commit.
  const dispatchVerde = new Set(
    [...inicios].filter(([, l]) => l.some((x) => x.julgou)).map(([after]) => after),
  );
  // Reprovação "tratada" é a que deixou issue: run que saiu 2 (API fora,
  // checkout que falhou) também é failure, mas sem veredito nem revert.
  let comIssue = null;
  const reprovacaoRegistrada = async (sha) => {
    // Só a issue que o próprio gate abriu: com o título certo, qualquer um com
    // acesso a issues calaria o alarme de uma run que saiu 2.
    comIssue ??= (await api.allIssues(LABEL_FAIL, new Date(pisoIssues).toISOString()))
      .filter((i) => i.user?.login === BOT_LOGIN)
      .map((i) => i.title);
    return comIssue.some((t) => t.endsWith(`@${short(sha)} reprovado`));
  };
  // Criação do branch com bypass do dono: o script aprovou e abriu a issue de
  // bypass, mas o workflow pinta a run de vermelho, porque o script era o do
  // próprio push e não decide a cor. Só nessa run, e só com a issue aberta pelo
  // bot, a falha vale como verde.
  let comBypass = null;
  const bypassDaCriacao = async (run, sha) => {
    if (run.status !== 'completed' || run.conclusion !== 'failure') return false;
    if (!String(run.display_title || '').startsWith(`gate ${ZERO_SHA}..`)) return false;
    comBypass ??= (await api.allIssues(LABEL_BYPASS, new Date(pisoIssues).toISOString()))
      .filter((i) => i.user?.login === BOT_LOGIN)
      .map((i) => i.title);
    return comBypass.some((t) => t.endsWith(` em ${branch}@${short(sha)}`));
  };

  const naCadeia = new Set(chain.map((c) => c.sha));

  // Um `before` só abre cobertura se estiver na cadeia de primeiros pais (ou
  // antes da janela, quando cobre até o fim dela). O `before` de um push forçado
  // é o head reescrito, que a descida nunca alcança: deixá-lo pendente cobriria
  // todo commit abaixo dele até o fim da janela.
  const dataDe = new Map();
  const antesDaJanela = async (sha) => {
    if (!dataDe.has(sha)) {
      dataDe.set(sha, timeOf((await api.gitCommit(sha)).committer?.date, `commit ${short(sha)}`));
    }
    return dataDe.get(sha) < floor;
  };
  // E só run COM veredito cobre o intervalo: verde, reprovada com issue, ou
  // ainda rodando (a fila presa acende por si). Run que saiu 2, cancelada ou
  // em startup_failure não julgou os commits de baixo, e calá-los seria o
  // silêncio que o vigia existe para quebrar.
  const temVeredito = async (run, after) =>
    run.status !== 'completed' ||
    run.conclusion === 'success' ||
    (run.conclusion === 'failure' && (await reprovacaoRegistrada(after)));
  const validos = new Map();
  for (const [after, lista] of inicios) {
    const ok = [];
    for (const item of lista) {
      if (!item.before || item.before === ZERO_SHA) continue;
      if (!(await temVeredito(item.run, after))) continue;
      if (naCadeia.has(item.before) || (await antesDaJanela(item.before))) ok.push(item);
    }
    validos.set(after, ok);
  }

  // Intervalos abertos: cada `before` pendente ainda não alcançado na descida.
  // Um conjunto, não um valor só: uma run interna de intervalo curto não pode
  // encolher a cobertura de um dispatch que vai mais para trás.
  const pendentes = new Map(); // before -> algum dispatch VERDE cobre até ele?
  for (const c of chain) {
    const sha = c.sha;
    pendentes.delete(sha);
    const coberto = pendentes.size > 0;
    // Run que saiu 2 sem julgar e cuja re-run não ajuda (ex.: o YAML daquele
    // commit sem a permissão): um dispatch verde que cobre o commit julgou-o.
    const rejulgado = dispatchVerde.has(sha) || [...pendentes.values()].some(Boolean);
    const run = veredito.get(sha);
    const verde =
      run?.status === 'completed' &&
      (run.conclusion === 'success' || (await bypassDaCriacao(run, sha)));
    if (run && !verde) {
      // Reprovação com issue é veredito: some do alarme fora do head, e nenhum
      // dispatch a apaga. Todo o resto (saiu 2, cancelada, startup_failure,
      // presa na fila) é falta de veredito, que um dispatch verde supre.
      const registrada =
        run.status === 'completed' &&
        run.conclusion === 'failure' &&
        (await reprovacaoRegistrada(sha));
      // Idade da TENTATIVA: re-run de uma run antiga não está na fila há dias.
      const inicio = run.run_started_at || run.created_at;
      const idadeMin = (now - timeOf(inicio, run.html_url)) / 60000;
      if (registrada) {
        if (sha === head) {
          problems.push(
            `o head do ${branch} (${short(sha)}) está reprovado no gate: ${run.html_url}`,
          );
        }
      } else if (rejulgado) {
        // julgado de novo por um dispatch verde
      } else if (run.status !== 'completed') {
        if (idadeMin > limits.queuedMaxMin) {
          problems.push(
            `run do gate em ${short(sha)} está ${run.status} há ${Math.floor(idadeMin)} min: ${run.html_url}`,
          );
        }
      } else if (run.conclusion === 'failure') {
        problems.push(
          `run do gate em ${short(sha)} falhou sem reprovação registrada (erro do gate?): ${run.html_url}`,
        );
      } else {
        problems.push(
          `run do gate em ${short(sha)} terminou ${run.conclusion}, sem veredito: ${run.html_url}`,
        );
      }
    } else if (!run && !coberto && (now - c.date) / 60000 > limits.graceMin) {
      problems.push(`o gate não rodou para ${short(sha)} (${c.titulo})`);
    }
    for (const { before, julgou } of validos.get(sha) || []) {
      pendentes.set(before, pendentes.get(before) || julgou);
    }
  }
  if (truncado) {
    problems.push(
      `mais de ${HEALTH_MAX_COMMITS} commits na janela: o vigia parou em ${short(truncado)} sem auditar o resto`,
    );
  }
  return problems;
}

/**
 * Primeiros pais de `head` dentro da janela (o head sempre entra). A listagem
 * `/commits?since=` traz data e pais de até 300 commits em 3 chamadas; o que
 * ela não trouxer (pai fora do `since`, página além) sai um a um.
 * { chain: [{ sha, date, titulo }], truncado: sha onde parou, ou null }.
 */
async function firstParentWindow(api, branch, head, floor, instalado) {
  const desde = new Date(floor - 86400000).toISOString();
  const porSha = new Map();
  for (const c of await api.commitsSince(branch, desde, 3)) porSha.set(c.sha, c);
  const chain = [];
  let sha = head;
  while (sha) {
    if (chain.length >= HEALTH_MAX_COMMITS) return { chain, truncado: sha };
    const lido = porSha.get(sha);
    const c = lido
      ? { parents: lido.parents, committer: lido.commit?.committer, message: lido.commit?.message }
      : await api.gitCommit(sha);
    const date = timeOf(c.committer?.date, `commit ${short(sha)}`);
    // A data de um commit local é a que o autor quiser (GIT_COMMITTER_DATE,
    // rebase). Só para numa data que o GitHub gravou (merge pela UI/API) ou
    // anterior à instalação do gate: um commit empurrado com data velha não
    // encerra a descida e esconde os de baixo.
    const doGitHub = c.committer?.email === GITHUB_COMMITTER;
    if (chain.length > 0 && date < floor && (doGitHub || date < instalado)) break;
    chain.push({
      sha,
      date,
      titulo: String(c.message || '')
        .split('\n')[0]
        .slice(0, 70),
    });
    sha = c.parents?.[0]?.sha;
  }
  return { chain, truncado: null };
}

/** O vigia. Devolve o código de saída. */
async function runHealth({ api, config, branch, now, limits, out }) {
  const problems = await healthProblems({ api, config, branch, now, limits });
  const aberta = (await api.openIssues(LABEL_HEALTH)).find(
    (i) => i.title === HEALTH_TITLE && !i.pull_request,
  );
  if (problems.length === 0) {
    out(
      `gate saudável: todo push no ${branch} dos últimos ${limits.lookbackDays} dias tem veredito`,
    );
    if (aberta) {
      await api.commentIssue(aberta.number, 'O vigia voltou ao verde; fechando.');
      await api.closeIssue(aberta.number);
      out(`issue ${aberta.html_url} fechada`);
    }
    return 0;
  }
  out(`ALARME do gate de procedência:\n${lista(problems)}`);
  // A cada 6 h o mesmo alarme viraria o mesmo comentário: só comenta quando a
  // lista mudou desde o último texto do vigia (o comentário dele, ou a issue).
  if (aberta) {
    const doVigia = (await api.issueComments(aberta.number)).filter(
      (c) => c.user?.login === BOT_LOGIN,
    );
    const ultimo = doVigia.length ? doVigia[doVigia.length - 1].body : aberta.body;
    if (String(ultimo ?? '').split('\n\n')[0] === lista(problems)) {
      out(`issue ${aberta.html_url} já traz estes problemas: sem comentário novo`);
      return 1;
    }
  }
  const url = await fileIssue(
    api,
    LABEL_HEALTH,
    'fbca04',
    HEALTH_TITLE,
    `${lista(problems)}\n\nSem gate, push direto no \`${branch}\` passa calado. Run presa na fila ` +
      '(o gate roda no ubuntu-latest): githubstatus.com e a cota de minutos do Actions. Workflow desativado: ' +
      'reative em Actions. Commit sem run: rode o gate por workflow_dispatch no branch padrão, com ' +
      '`before` = o commit anterior ao push que ficou sem veredito.',
    aberta ?? null,
  );
  out(`issue: ${url}`);
  return 1;
}

/**
 * O evento a julgar. Push: o payload. workflow_dispatch (julgar um push que ficou
 * sem run): o intervalo `inputs.before`..`inputs.after` (vazio = o head do branch
 * disparado, que tem de ser o padrão; o runGate confere a cadeia), sem flag
 * de forçado — a cadeia que não fecha em before reprova do mesmo jeito. Sem
 * revert automático: o intervalo pode trazer merges legítimos posteriores ao
 * push órfão, e restaurar `before` os desfaria.
 */
function gateEvent(env) {
  const payload = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch') return payload;
  // Sem trim: o run-name interpola o input cru, e o vigia lê o intervalo dele
  // com 40 hex estritos. Um espaço colado julgaria certo e não cobriria nada.
  const before = String(payload.inputs?.before ?? '');
  const after = String(payload.inputs?.after ?? '') || env.GITHUB_SHA;
  if (!/^[0-9a-f]{40}$/.test(String(env.GITHUB_SHA))) {
    throw new Error(`GITHUB_SHA="${env.GITHUB_SHA}" não é um SHA completo`);
  }
  for (const [nome, v] of [
    ['before', before],
    ['after', after],
  ]) {
    if (!/^[0-9a-f]{40}$/.test(v))
      throw new Error(`inputs.${nome}="${v}" não é um SHA completo de 40 hex`);
  }
  return {
    ref: payload.ref,
    before,
    after,
    forced: false,
    deleted: false,
    manual: true,
    head: env.GITHUB_SHA,
    repository: payload.repository,
  };
}

async function main({
  argv = process.argv.slice(2),
  env = process.env,
  fetchImpl = fetch,
  now = Date.now(),
} = {}) {
  const out = (line) => {
    console.log(line);
    if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
  };
  const [mode] = argv;
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo } = env;
  if (!token || !repo) throw new Error('faltam GITHUB_TOKEN e GITHUB_REPOSITORY');
  // O config vem da mesma árvore do script: o gate roda o de `before` (ver o workflow).
  const configFile =
    env.PROVENANCE_GATE_CONFIG || path.resolve(__dirname, '../.github/provenance-gate.json');
  const config = loadConfig(configFile);
  const api = createApi({ token, repo, apiUrl: env.GITHUB_API_URL || undefined, fetchImpl });
  const serverUrl = env.GITHUB_SERVER_URL || 'https://github.com';

  if (mode === 'gate') {
    const event = gateEvent(env);
    const runUrl = `${serverUrl}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;
    // Espera entre tentativas da associação commit→PR; a prova zera.
    const retryMs =
      env.PROVENANCE_GATE_RETRY_MS === undefined ? 10000 : Number(env.PROVENANCE_GATE_RETRY_MS);
    return runGate({
      api,
      event,
      actor: env.GITHUB_ACTOR,
      config,
      repo,
      serverUrl,
      runUrl,
      out,
      retryMs,
    });
  }
  if (mode === 'health') {
    const limits = {
      lookbackDays: intOf(env, 'HEALTH_LOOKBACK_DAYS'),
      graceMin: intOf(env, 'HEALTH_GRACE_MIN'),
      queuedMaxMin: intOf(env, 'HEALTH_QUEUED_MAX_MIN'),
    };
    const branch = await api.defaultBranch();
    return runHealth({ api, config, branch, now, limits, out });
  }
  throw new Error(`modo desconhecido "${mode}": use gate ou health`);
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`o gate não conseguiu julgar (falha fechado): ${err.message}`);
      process.exit(2);
    },
  );
}

module.exports = {
  globToRegExp,
  createApi,
  loadConfig,
  trailerOf,
  firstParentChain,
  checksAtMerge,
  judgePush,
  runGate,
  runHealth,
  main,
  ZERO_SHA,
};
