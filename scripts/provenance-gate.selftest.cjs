#!/usr/bin/env node
/**
 * Proof of the provenance gate (scripts/provenance-gate.cjs).
 *
 * A gate that started approving everything looks like a healthy main, so each
 * case builds a fake GitHub in memory (commits, PRs, checks, issues) behind
 * `fetch`, runs the REAL gate through `main()` and checks the exit code, the API
 * writes and the output. An unexpected route answers 599 and the gate must exit
 * 2 (fail closed), never 0. The "(control)" cases prove the other side: without
 * them, a gate that rejects everything would pass the rejection cases.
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
const BOT = 'github-actions[bot]';
const failTitle = (sha) => `Provenance gate: main@${sha.slice(0, 9)} rejected`;

/** 40-hex SHA derived from the name, so the case reads as text. */
const sha = (name) => Buffer.from(name).toString('hex').padEnd(40, '0').slice(0, 40);
const at = (min) => new Date(NOW + min * 60000).toISOString();

/**
 * Fake GitHub. `state` describes the world; returns { fetchImpl, writes, calls }.
 * commits: { sha: { parents, tree, message, date } }; pulls: [{ number, ... }]
 * with `commits` (SHAs the API associates with the PR); checks/statuses: { headSha: [...] }.
 * `pageSize`: listings come out in pages of that size, with the real API's
 * `link` rel="next" (without it, a single page).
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
   * The run as GitHub shows it: with no explicit state in the fixture, it
   * concludes when the attempt's jobs conclude (failure if one failed,
   * cancelled if one was cancelled), and updated_at is the end of the last one.
   * A fixture with `status` (startup_failure, queued) stays as it is.
   */
  function withState(wr, headSha) {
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
    const end = Math.max(...jobs.map((c) => Date.parse(c.completed_at)));
    let conclusion = 'success';
    if (jobs.some((c) => c.conclusion === 'cancelled')) conclusion = 'cancelled';
    if (jobs.some((c) => ['failure', 'timed_out'].includes(c.conclusion))) conclusion = 'failure';
    return { ...wr, status: 'completed', conclusion, updated_at: new Date(end).toISOString() };
  }

  const json = (status, body, link = '') => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (h.toLowerCase() === 'link' ? link : null) },
    text: async () => JSON.stringify(body),
  });

  async function fetchImpl(url, { method = 'GET', body } = {}) {
    calls.push(`${method} ${url.replace(API, '')}`);
    // The page comes off the route: the rules below match the listing without it.
    const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] || 1);
    const noPage = url.replace(/&page=\d+/, '');
    const route = `${method} ${noPage.replace(API, '')}`;
    // A listing: page `page` of `items` (inside `key`, if any).
    const paged = (items, key = null) => {
      const size = s.pageSize || Infinity;
      const chunk = items.slice((page - 1) * size, page * size);
      const link = page * size < items.length ? `<${noPage}&page=${page + 1}>; rel="next"` : '';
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
      // The real listing brings the date and parents; here, every commit in the
      // world (the health check fills in one by one whatever is missing).
      return paged(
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
      // `pullsLate`: the commit→PR association arrives late (eventual consistency)
      if (s.pullsLate > 0) {
        s.pullsLate--;
        return paged([]);
      }
      const ofCommit = s.pulls.filter((p) => p.commits.includes(m[1]));
      // `pullsStale`: the PR is already associated, but still without merged_at and merge_commit_sha
      if (s.pullsStale > 0) {
        s.pullsStale--;
        return paged(ofCommit.map((p) => ({ ...p, merged_at: null, merge_commit_sha: null })));
      }
      return paged(ofCommit);
    }
    if ((m = /^GET \/pulls\/(\d+)$/.exec(route))) {
      const pr = s.pulls.find((p) => String(p.number) === m[1]);
      return pr ? json(200, pr) : json(404, { message: 'Not Found' });
    }
    if ((m = /^GET \/pulls\/(\d+)\/commits\?per_page=100$/.exec(route))) {
      return paged(s.pullCommits?.[m[1]] || []);
    }
    if ((m = /^GET \/actions\/runs\?head_sha=(\w+)&per_page=100$/.exec(route))) {
      return paged(
        (s.actionsRuns?.[m[1]] || []).map((wr) => withState(wr, m[1])),
        'workflow_runs',
      );
    }
    if ((m = /^GET \/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs\?per_page=100$/.exec(route))) {
      return paged(s.actionsJobs?.[`${m[1]}:${m[2]}`] || [], 'jobs');
    }
    // `actionsAttempts`: { 'runId:n': the run as it was in attempt n }
    if ((m = /^GET \/actions\/runs\/(\d+)\/attempts\/(\d+)$/.exec(route))) {
      const attempt = s.actionsAttempts?.[`${m[1]}:${m[2]}`];
      if (!attempt) return json(404, { message: 'Not Found' });
      const head = Object.keys(s.actionsRuns || {}).find((h) =>
        s.actionsRuns[h].some((wr) => String(wr.id) === m[1]),
      );
      return json(200, withState(attempt, head));
    }
    if ((m = /^GET \/pulls\/(\d+)\/files\?per_page=100$/.exec(route))) {
      return paged(s.files?.[m[1]] || []);
    }
    if ((m = /^GET \/commits\/(\w+)\/check-runs\?filter=all&per_page=100$/.exec(route))) {
      return paged(s.checks[m[1]] || [], 'check_runs');
    }
    if ((m = /^GET \/commits\/(\w+)\/statuses\?per_page=100$/.exec(route))) {
      return paged(s.statuses[m[1]] || []);
    }
    if ((m = /^GET \/compare\/(\w+)\.\.\.(\w+)\?per_page=100$/.exec(route))) {
      // The commits of m[2] that m[1] does not reach, through every parent.
      const reach = (from) => {
        const seen = new Set();
        for (const queue = [from]; queue.length; ) {
          const x = queue.pop();
          if (seen.has(x) || !s.commits[x]) continue;
          seen.add(x);
          queue.push(...(s.commits[x].parents || []));
        }
        return seen;
      };
      const base = reach(m[1]);
      const pushed = [...reach(m[2])].filter((x) => !base.has(x));
      return paged(
        pushed.map((x) => {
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
      const created = sha(`revert${nextCommit++}`);
      writes.push({ route, data });
      return json(201, { sha: created });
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
      // `since` filters by updated_at, like the API; an issue without the date is from now.
      const since = m[3] ? Date.parse(decodeURIComponent(m[3])) : -Infinity;
      return paged(
        s.issues.filter(
          (i) =>
            i.labels.includes(label) &&
            (m[1] === 'all' || i.state === 'open') &&
            Date.parse(i.updated_at || at(0)) >= since,
        ),
      );
    }
    if (route === 'POST /issues') {
      writes.push({ route, data });
      const i = {
        ...data,
        user: { login: BOT }, // the gate opens it with the GITHUB_TOKEN
        number: nextIssue++,
        state: 'open',
        html_url: `https://github.com/acme/repo/issues/${nextIssue}`,
      };
      s.issues.push(i);
      return json(201, i);
    }
    // `comments`: { number: [comments] }, oldest to newest
    if ((m = /^GET \/issues\/(\d+)\/comments\?per_page=100$/.exec(route))) {
      return paged(s.comments?.[m[1]] || []);
    }
    if ((m = /^POST \/issues\/(\d+)\/comments$/.exec(route))) {
      writes.push({ route, data });
      s.comments = s.comments || {};
      (s.comments[m[1]] ??= []).push({ ...data, user: { login: BOT } });
      return json(201, {});
    }
    if ((m = /^PATCH \/issues\/\d+$/.exec(route))) {
      writes.push({ route, data });
      return json(200, {});
    }
    if (route === 'GET /actions/workflows/gate.yml') {
      return s.workflow ? json(200, s.workflow) : json(404, { message: 'Not Found' });
    }
    if (
      (m = /^GET \/actions\/workflows\/gate\.yml\/runs\?head_sha=(\w+)&per_page=100$/.exec(route))
    ) {
      return paged(
        (s.oldRuns || []).filter((r) => r.head_sha === m[1]),
        'workflow_runs',
      );
    }
    if (route.startsWith('GET /actions/workflows/gate.yml/runs?branch=main')) {
      return paged(s.runs, 'workflow_runs');
    }
    return json(599, { message: `unexpected route: ${route}` });
  }
  return { fetchImpl, writes, calls, state: s };
}

/**
 * Runs the gate on a push before..after (or, with `dispatch`, on a
 * workflow_dispatch with inputs.before at head `after`). Returns { code, out, writes, gh }.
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
      lines.push(`ERROR ${err.message}`);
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

/** Base world: main at B; PR #7 with head H merged as M (merge commit), green checks. */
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

test('(control) merging a PR with green checks on the head before the merge passes quietly', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /approved: .* #7 \(green on the head before the merge\)/);
  assert.deepEqual(r.writes, [], 'an approval writes nothing');
});

test('(control) squash merge and a red re-run after the merge do not count against', async () => {
  const { B, H, world } = prWorld();
  const S = sha('squash');
  world.head = S;
  world.commits[S] = { parents: [B], tree: 'tree-S' };
  world.pulls[0].merge_commit_sha = S;
  world.pulls[0].commits = [S, H];
  // lint re-run AFTER the merge, red: it started later, it is noise
  world.checks[H].push(green('lint', 2, 4, { conclusion: 'failure' }));
  const r = await gate(world, { before: B, after: S });
  assert.equal(r.code, 0, r.out);
});

test('direct push is rejected, opens a revert PR restoring the tree of before, and the issue', async () => {
  const B = sha('base');
  const D = sha('direct');
  const world = {
    head: D,
    commits: {
      [B]: { parents: [sha('older')], tree: 'tree-B' },
      [D]: { parents: [B], tree: 'tree-D' },
    },
  };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /REJECTED/);
  assert.match(r.out, /no merged PR \(direct push\)/);
  const [commit] = writesOf(r, 'POST /git/commits');
  assert.equal(commit.data.tree, 'tree-B', 'the revert restores the tree of before');
  assert.deepEqual(commit.data.parents, [D], 'on top of after, without rewriting history');
  assert.match(commit.data.message, new RegExp(`Gate-Restores: ${B}`));
  const [ref] = writesOf(r, 'POST /git/refs');
  assert.equal(ref.data.ref, `refs/heads/gate/revert-${D.slice(0, 12)}`);
  const [pr] = writesOf(r, 'POST /pulls');
  assert.equal(pr.data.base, 'main');
  const [issue] = writesOf(r, 'POST /issues');
  assert.deepEqual(issue.data.labels, ['provenance-gate']);
  assert.match(issue.data.body, /pull\/900/);
});

test('merge with a red check on the head is rejected', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [green('lint', -30, -20), green('test', -30, -10, { conclusion: 'failure' })];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "test" was failure at the merge/);
});

test('merge with a check still running (green only after the merge) is rejected', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [green('lint', -30, -20), green('test', -30, 3)];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /"test" pending at the merge/);
});

test('missing required check is rejected even with another check green', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [green('i18n', -30, -20)];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /required check "lint" did not run on the head before the merge/);
});

test('PR with no check at all is rejected (absence is not green)', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /no check with success/);
});

test('red commit status on the head is rejected', async () => {
  const { B, H, M, world } = prWorld();
  world.statuses = { [H]: [{ context: 'ext/ci', state: 'failure', created_at: at(-8) }] };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /status "ext\/ci" was failure/);
});

test('force push is rejected', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M, forced: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /force push/);
});

test('a chain that does not reach before (force push without the flag) is rejected', async () => {
  const X = sha('other');
  const D = sha('direct');
  const world = { head: D, commits: { [D]: { parents: [] } } };
  const r = await gate(world, { before: X, after: D });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /does not reach/);
});

test('a push of a merged PR together with a direct commit rejects the whole push', async () => {
  const { B, M, world } = prWorld();
  const D = sha('direct');
  world.head = D;
  world.commits[D] = { parents: [M] };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /no merged PR/);
  assert.equal(writesOf(r, 'POST /git/commits')[0].data.tree, 'tree-B');
});

test('main moved since the push: no blind revert, a request in the issue', async () => {
  const B = sha('base');
  const D = sha('direct');
  const world = {
    head: sha('newer'),
    commits: { [B]: { parents: [sha('o')], tree: 'tree-B' }, [D]: { parents: [B] } },
  };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(writesOf(r, 'POST /git/commits'), []);
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /moved since the push/);
});

test('no permission to open PRs: branch ready and a link in the issue, still red', async () => {
  const B = sha('base');
  const D = sha('direct');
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

test('a push touching workflows: GITHUB_TOKEN refused becomes a request to revert by hand', async () => {
  const B = sha('base');
  const D = sha('direct');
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

test('a re-run with the revert branch already created moves the branch instead of failing', async () => {
  const B = sha('base');
  const D = sha('direct');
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

test('owner bypass: green, with an audit issue saying what the gate would have said', async () => {
  const B = sha('base');
  const D = sha('direct');
  const world = {
    head: D,
    commits: {
      [B]: { parents: [sha('o')] },
      [D]: {
        parents: [B],
        message: 'fix: hotfix\n\nGate-Bypass: production is down',
        authorLogin: OWNER,
        committerEmail: 'lailson@acme.dev',
      },
    },
  };
  const r = await gate(world, { before: B, after: D, actor: OWNER });
  assert.equal(r.code, 0, r.out);
  const [issue] = writesOf(r, 'POST /issues');
  assert.deepEqual(issue.data.labels, ['provenance-gate-bypass']);
  assert.match(issue.data.body, /production is down/);
  assert.match(issue.data.body, /no merged PR/);
  assert.deepEqual(writesOf(r, 'POST /git/commits'), [], 'a bypass does not revert');
});

test('(control) owner Gate-Bypass on a push without violations opens no bypass issue', async () => {
  const { B, M, world } = prWorld();
  world.commits[M].message = 'Merge pull request #7 from acme/x\n\nGate-Bypass: just in case';
  world.commits[M].authorLogin = OWNER;
  const r = await gate(world, { before: B, after: M, actor: OWNER });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /no effect: the push passes without it/);
  assert.match(r.out, /approved: .* #7 \(green on the head before the merge\)/);
  assert.deepEqual(r.writes, [], 'not even a bypass issue');
});

test('a bypass trailer from a non-owner is ignored and noted', async () => {
  const B = sha('base');
  const D = sha('direct');
  const world = {
    head: D,
    commits: {
      [B]: { parents: [sha('o')], tree: 'tree-B' },
      [D]: { parents: [B], message: 'x\n\nGate-Bypass: trust me' },
    },
  };
  const r = await gate(world, { before: B, after: D, actor: 'dev' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Gate-Bypass trailer ignored: @dev is not in owners/);
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /Warning: Gate-Bypass trailer ignored/);
});

test('(control) a refused Gate-Bypass trailer on a green PR does not reject by itself', async () => {
  const { B, M, world } = prWorld();
  world.commits[M].message = 'Merge pull request #7 from acme/x\n\nGate-Bypass: trust me';
  const r = await gate(world, { before: B, after: M, actor: 'dev' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /warning: Gate-Bypass trailer ignored: @dev is not in owners/);
  assert.match(r.out, /approved: .* #7 \(green on the head before the merge\)/);
  assert.deepEqual(r.writes, [], 'neither revert nor issue');
});

/** Revert world: main at D (violation); the gate opened R (tree of B); the merge becomes RM. */
function revertWorld() {
  const B = sha('base');
  const D = sha('direct');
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
          user: { login: BOT },
          commits: [RM, R],
        },
      ],
      compare: { [`${B}...${RM}`]: 'ahead' },
    },
  };
}

test('(control) merging the gate revert PR passes by the restore rule, without CI', async () => {
  const { D, RM, world } = revertWorld();
  const r = await gate(world, { before: D, after: RM });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#900 \(gate revert, tree restored\)/);
  assert.deepEqual(r.writes, []);
});

test('no loop: a gate revert that does not restore is rejected, but opens no revert of the revert', async () => {
  const { D, RM, world } = revertWorld();
  world.commits[RM].tree = 'tree-other'; // main moved before the revert merged
  const r = await gate(world, { before: D, after: RM });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /tree differs/);
  assert.deepEqual(writesOf(r, 'POST /git/commits'), [], 'no revert on top of a revert');
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /avoids a loop/);
});

test('no loop: a local merge of gate/revert-* (bot on the 2nd parent) opens no revert of the revert', async () => {
  const { D, R, world } = revertWorld();
  // git merge --no-ff origin/gate/revert-… and push: the bot commit sits on the 2nd parent
  const LM = sha('local-merge');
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
  assert.deepEqual(writesOf(r, 'POST /git/commits'), [], 'no revert on top of a revert');
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /avoids a loop/);
});

test('a human PR on gate/revert-* with its own commit does not get the restore rule', async () => {
  const { B, D, RM, world } = revertWorld();
  const X = sha('human');
  // same tree and same trailers as the gate revert, but the commit is the dev's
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
  assert.match(r.out, /without the revert commit written by the gate: judged as an ordinary PR/);
  assert.match(r.out, /no check with success/);
});

test('(control) owner opens the PR from the bot revert branch and squash-merges it: approved, no new revert', async () => {
  const { B, D, R, world } = revertWorld();
  // when GitHub Actions may not open PRs, the owner opens the PR from the issue
  // link; the squash writes a new commit, by GitHub, with the bot's tree
  const SQ = sha('squash-revert');
  world.head = SQ;
  world.commits[SQ] = { parents: [D], tree: 'tree-B', authorLogin: OWNER };
  world.pulls[0].user.login = OWNER;
  world.pulls[0].merge_commit_sha = SQ;
  world.pulls[0].commits = [SQ, R];
  world.compare = { [`${B}...${SQ}`]: 'ahead' };
  const r = await gate(world, { before: D, after: SQ, actor: OWNER });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#900 \(gate revert, tree restored\)/);
  assert.deepEqual(r.writes, [], 'neither a revert of the revert nor an issue');
});

test('fails closed: an API error exits 2, never 0', async () => {
  const { B, M, world } = prWorld();
  world.deny = { [`GET /commits/${sha('head')}/check-runs`]: [502, { message: 'Bad Gateway' }] };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /GitHub 502/);
});

test('a re-run of an already recorded violation comments on the open issue instead of duplicating', async () => {
  const B = sha('base');
  const D = sha('direct');
  const world = {
    head: D,
    commits: { [B]: { parents: [sha('o')], tree: 'tree-B' }, [D]: { parents: [B] } },
    issues: [
      {
        number: 5,
        state: 'open',
        labels: ['provenance-gate'],
        user: { login: BOT },
        title: failTitle(D),
        html_url: 'u',
      },
    ],
  };
  const r = await gate(world, { before: B, after: D });
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(writesOf(r, 'POST /issues '), []);
  assert.equal(writesOf(r, 'POST /issues/5/comments').length, 1);
});

test('a push off the default branch is not judged; creating the default branch is rejected', async () => {
  const off = await gate(
    { commits: {} },
    { before: sha('a'), after: sha('b'), ref: 'refs/heads/master' },
  );
  assert.equal(off.code, 0, off.out);
  assert.match(off.out, /not to the default branch/);
  assert.deepEqual(off.gh.calls, [], 'does not even query the API');
  const z = await gate(
    { head: sha('b'), commits: { [sha('b')]: { parents: [] } } },
    { before: ZERO_SHA, after: sha('b') },
  );
  assert.equal(z.code, 1, z.out);
  assert.match(z.out, /creation of the default branch/);
});

test('a deleted default branch is rejected', async () => {
  const r = await gate({ commits: {} }, { before: sha('a'), after: ZERO_SHA, deleted: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /DELETED/);
});

test('(control) workflow_dispatch judges the range inputs.before..GITHUB_SHA', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M, dispatch: true });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /approved: .* #7/);
});

test('workflow_dispatch judges a direct push as a direct push, without an automatic revert', async () => {
  const B = sha('base');
  const D = sha('direct');
  const world = {
    head: D,
    commits: { [B]: { parents: [sha('o')], tree: 'tree-B' }, [D]: { parents: [B] } },
  };
  const r = await gate(world, { before: B, after: D, dispatch: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /direct push/);
  assert.deepEqual(writesOf(r, 'POST /git/commits'), [], 'a dispatch does not revert on its own');
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /revert only that push by hand/);
});

test('workflow_dispatch with an explicit after judges only that range', async () => {
  const { B, M, world } = prWorld();
  const D = sha('direct');
  world.head = D;
  world.commits[D] = { parents: [M] };
  const r = await gate(world, { before: B, after: D, dispatch: true, dispatchAfter: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /approved: .*\.\.[0-9a-f]+ came from #7/);
});

test('(control) health: a dispatch with an explicit after covers its range, not the head', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  // C2 was left without a run; the dispatch ran on head C3 but judged C1..C2.
  world.runs = [
    gateRun(1, C0, C1),
    gateRun(3, C2, C3),
    { ...gateRun(4, C1, C2, { event: 'workflow_dispatch' }), head_sha: C3 },
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('workflow_dispatch off the default branch exits 2, without judging', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M, dispatch: true, ref: 'refs/heads/feat/x' });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /run it on the default branch/);
  assert.deepEqual(r.writes, []);
});

test('workflow_dispatch with before or after off the first-parent chain exits 2', async () => {
  const { B, H, M, world } = prWorld();
  world.commits[sha('older')] = { parents: [] }; // the chain walks down to the root
  // before = the PR head: an ancestor of main, but through the merge's 2nd parent
  const before = await gate(world, { before: H, after: M, dispatch: true });
  assert.equal(before.code, 2, before.out);
  assert.match(before.out, /is not on the first-parent chain/);
  assert.deepEqual(before.writes, [], 'not even an issue: the range is not a push');
  // after = the PR head, with the branch head at M
  const after = await gate(world, { before: B, after: M, dispatch: true, dispatchAfter: H });
  assert.equal(after.code, 2, after.out);
  assert.match(after.out, /inputs\.after .* is not between before and the head/);
});

test('workflow_dispatch with a before that is not a full SHA exits 2', async () => {
  const { M, world } = prWorld();
  const r = await gate(world, { before: 'abc123', after: M, dispatch: true });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /is not a full 40-hex SHA/);
});

test('fails closed: an event without before/after (an old gate reading a dispatch) exits 2', async () => {
  const { M, world } = prWorld();
  const r = await gate(world, { before: undefined, after: M });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /event without a usable before/);
});

test('fails closed: before equal to after does not approve an empty chain', async () => {
  const { M, world } = prWorld();
  const r = await gate(world, { before: M, after: M, dispatch: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /no commit to judge/);
});

test('(control) a PR touching only exempt paths (the CI paths-ignore) passes without checks', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.exemptPaths = ['**.md'];
  world.files = { 7: [{ filename: 'docs/guide.md' }, { filename: 'README.md' }] };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#7 \(only CI-exempt paths\)/);
});

test('a PR mixing exempt paths and code still requires the checks', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.exemptPaths = ['**.md'];
  world.files = { 7: [{ filename: 'docs/guide.md' }, { filename: 'src/app.ts' }] };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /no check with success/);
});

test('renaming code to .md is not exempt', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.exemptPaths = ['**.md'];
  world.files = { 7: [{ filename: 'docs/x.md', previous_filename: 'src/x.ts' }] };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
});

test('a non-exempt file on the first page: stops listing the PR files', async () => {
  const { B, M, world } = prWorld();
  world.exemptPaths = ['**.md'];
  world.pageSize = 1;
  world.files = {
    7: [{ filename: 'src/app.ts' }, { filename: 'docs/a.md' }, { filename: 'docs/b.md' }],
  };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#7 \(green on the head before the merge\)/);
  assert.equal(r.gh.calls.filter((c) => c.includes('/pulls/7/files')).length, 1);
});

test('(control) a PR with more than MAX_PAGES pages of files is judged by its checks, does not exit 2', async () => {
  const { B, M, world } = prWorld();
  world.exemptPaths = ['**.md'];
  world.pageSize = 1;
  world.files = { 7: Array.from({ length: 11 }, (_, i) => ({ filename: `docs/${i}.md` })) };
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /#7 \(green on the head before the merge\)/);
});

test('(control) without exemptPaths the gate does not even list the PR files', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.gh.calls.filter((c) => c.includes('/files')).length, 0);
});

test('a bypass planted in the PR title (copied into the merge commit) does not count, even with the owner merging', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [green('lint', -30, -20), green('test', -30, -10, { conclusion: 'failure' })];
  world.commits[M].message = 'Merge pull request #7 from acme/x\n\nGate-Bypass: urgent';
  world.commits[M].authorLogin = OWNER; // the owner merged
  world.pulls[0].title = 'Gate-Bypass: urgent';
  const r = await gate(world, { before: B, after: M, actor: OWNER });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Gate-Bypass trailer ignored: it came from the content of PR #7/);
});

test('a UI merge titled "Gate-Bypass: x" with an empty association is no bypass', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.commits[M].message = 'Merge pull request #7 from acme/x\n\nGate-Bypass: x';
  world.commits[M].authorLogin = OWNER; // the owner clicked merge
  world.pulls[0].title = 'Gate-Bypass: x';
  world.pulls[0].commits = [H]; // the merge's commit→PR association did not arrive
  const r = await gate(world, { before: B, after: M, actor: OWNER });
  assert.equal(r.code, 1, r.out);
  assert.doesNotMatch(r.out, /owner BYPASS/);
  assert.match(r.out, /Gate-Bypass trailer ignored: .* is a PR merge or was written by GitHub/);
});

test('a bypass planted in a PR commit message (squash) does not count', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.commits[M].message = 'feat: x (#7)\n\n* wip\n\nGate-Bypass: trust me';
  world.commits[M].authorLogin = OWNER;
  world.pullCommits = { 7: [{ commit: { message: 'wip\n\nGate-Bypass: trust me' } }] };
  const r = await gate(world, { before: B, after: M, actor: OWNER });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /came from the content of PR #7/);
});

test('Gate-Bypass outside the final block of the message is not a trailer', async () => {
  const B = sha('base');
  const D = sha('direct');
  const world = {
    head: D,
    commits: {
      [B]: { parents: [sha('o')], tree: 'tree-B' },
      [D]: { parents: [B], message: 'x\n\nGate-Bypass: in the middle\n\nmore text' },
    },
  };
  const r = await gate(world, { before: B, after: D, actor: OWNER });
  assert.equal(r.code, 1, r.out);
  assert.doesNotMatch(r.out, /BYPASS/);
});

test('a merge done locally and pushed (commit not written by GitHub) is rejected', async () => {
  const { B, M, world } = prWorld();
  world.commits[M].committerEmail = 'dev@acme.dev';
  world.commits[M].verified = false;
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /not written by GitHub/);
});

const ofRun = (id) => ({ details_url: `https://github.com/acme/repo/actions/runs/${id}/job/9` });

test('a job of the same name in different workflows: the green of one does not hide the red of the other', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 1, path: '.github/workflows/a.yml', event: 'pull_request', created_at: at(-40) },
      { id: 2, path: '.github/workflows/b.yml', event: 'pull_request', created_at: at(-20) },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, ofRun(1)),
    green('build', -30, -25, { ...ofRun(1), conclusion: 'failure' }),
    green('build', -20, -15, ofRun(2)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /"build" was failure/);
});

test('(control) a green re-run of the same workflow replaces the red attempt', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 1, path: '.github/workflows/a.yml', event: 'pull_request', created_at: at(-40) },
      { id: 3, path: '.github/workflows/a.yml', event: 'pull_request', created_at: at(-20) },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, ofRun(1)),
    green('build', -30, -25, { ...ofRun(1), conclusion: 'failure' }),
    // the workflow's new run brings all its jobs again
    green('lint', -20, -18, ofRun(3)),
    green('build', -20, -15, ofRun(3)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('a new run of the same workflow replaces cancelled checks with old matrix names', async () => {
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
    green('lint', -50, -45, ofRun(1)),
    green('Tests (pkg: old-name)', -50, -45, { ...ofRun(1), conclusion: 'cancelled' }),
    green('lint', -30, -25, ofRun(2)),
    green('Tests (pkg: new-name)', -30, -20, ofRun(2)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('a partial rerun keeps reused green jobs and ignores an old cancelled job', async () => {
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

const ofJob = (run, job) => ({
  details_url: `https://github.com/acme/repo/actions/runs/${run}/job/${job}`,
});

/**
 * PR #7 (merged at -5) with two runs of the same workflow on the head: run 1
 * (created at -60) and run 2 (created at -40), whose attempt 2 is a re-run
 * AFTER the merge. `red` says which of the two had "test" red at the merge.
 */
function rerunAfterMerge(red) {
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
  const testOf = (run) => (red === run ? { conclusion: 'failure' } : {});
  world.checks[H] = [
    green('lint', -60, -55, ofJob(1, 11)),
    green('test', -60, -55, { ...ofJob(1, 12), ...testOf(1) }),
    green('lint', -40, -35, ofJob(2, 21)),
    green('test', -40, -35, { ...ofJob(2, 22), ...testOf(2) }),
    // attempt 2, after the merge, with the opposite result to the one at the merge
    green('lint', 2, 4, ofJob(2, 23)),
    green('test', 2, 4, { ...ofJob(2, 24), ...(red === 2 ? {} : { conclusion: 'failure' }) }),
  ];
  return { B, M, world };
}

test('a re-run after the merge does not hand the verdict back to an older green run', async () => {
  const { B, M, world } = rerunAfterMerge(2);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "test" was failure at the merge/);
});

test('(control) a red re-run after the merge does not reject the run that was green', async () => {
  const { B, M, world } = rerunAfterMerge(1);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('a required check that was only skipped does not satisfy', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [green('lint', -30, -20, { conclusion: 'skipped' }), green('test', -30, -10)];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /required check "lint" was skipped/);
});

test("an owner's dispatch over someone else's commit with Gate-Bypass is no bypass", async () => {
  const B = sha('base');
  const D = sha('direct');
  const world = {
    head: D,
    commits: {
      [B]: { parents: [sha('o')], tree: 'tree-B' },
      [D]: { parents: [B], message: 'x\n\nGate-Bypass: trust me', authorLogin: 'dev' },
    },
  };
  const r = await gate(world, { before: B, after: D, actor: OWNER, dispatch: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /bypass does not apply to workflow_dispatch/);
});

test('an owner bypass is not refused because a PR body quotes the trailer mid-sentence', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H] = [];
  world.commits[M].message = 'Merge pull request #7\n\nGate-Bypass: production is down';
  world.commits[M].authorLogin = OWNER;
  world.pulls[0].body = 'The `Gate-Bypass: <reason>` trailer at the top of the push';
  const r = await gate(world, { before: B, after: M, actor: OWNER });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /owner BYPASS/);
});

test('a gate revert whose head a human replaced (tree of the rejected push) does not pass', async () => {
  const { D, RM, world } = revertWorld();
  // the dev pushed to the revert branch a commit with the tree of D and Gate-Restores: D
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
  assert.match(r.out, /without the revert commit written by the gate/);
});

test('a Gate-Restores line in a human direct push does not switch off the automatic revert', async () => {
  const B = sha('base');
  const D = sha('direct');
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

test('a rebase-merge of N commits of the same PR judges the checks only once', async () => {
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

test('(control) a commit→PR association that arrives late does not become a direct push', async () => {
  const { B, M, world } = prWorld();
  world.pullsLate = 2;
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('(control) an associated PR still without merged_at (eventual consistency) does not become a direct push', async () => {
  const { B, M, world } = prWorld();
  world.pullsStale = 1;
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.gh.calls.filter((c) => c.endsWith('/pulls?per_page=100')).length, 2);
});

test('a push from the PR branch and its pull_request run are different checks: the red push rejects', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      {
        id: 1,
        path: '.github/workflows/ci.yml',
        event: 'push',
        head_branch: 'feat/x',
        created_at: at(-40),
      },
      { id: 2, path: '.github/workflows/ci.yml', event: 'pull_request', created_at: at(-39) },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, ofRun(1)),
    green('Tests (api)', -40, -30, { ...ofRun(1), conclusion: 'failure' }),
    green('Tests (api)', -39, -20, ofRun(2)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /"Tests \(api\)" was failure/);
});

test('(control) a red push run of a tag or of another branch on the PR head does not count', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 1, path: '.github/workflows/ci.yml', event: 'pull_request', created_at: at(-40) },
      // labschat-image on a `v*` tag pushed at the PR head: head_branch is the tag
      {
        id: 2,
        path: '.github/workflows/image.yml',
        event: 'push',
        head_branch: 'v0.8.8',
        created_at: at(-30),
      },
      {
        id: 3,
        path: '.github/workflows/ci.yml',
        event: 'push',
        head_branch: 'other',
        created_at: at(-30),
      },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, ofJob(1, 11)),
    green('image', -30, -25, { ...ofJob(2, 21), conclusion: 'failure' }),
    green('lint', -30, -25, { ...ofJob(3, 31), conclusion: 'failure' }),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /approved: .* #7 \(green on the head before the merge\)/);
});

test('(control) a red workflow_dispatch run on the head does not veto a green pull_request CI', async () => {
  const { B, H, M, world } = prWorld();
  const ci = { path: '.github/workflows/ci.yml' };
  world.actionsRuns = {
    [H]: [
      { id: 1, ...ci, event: 'pull_request', created_at: at(-40) },
      // dispatched by hand on the PR branch after the pull_request run: red, one job still running
      { id: 2, ...ci, event: 'workflow_dispatch', created_at: at(-20) },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, ofJob(1, 11)),
    green('test', -40, -30, ofJob(1, 12)),
    green('lint', -20, -18, { ...ofJob(2, 21), conclusion: 'failure' }),
    green('test', -20, 3, ofJob(2, 22)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /approved: .* #7 \(green on the head before the merge\)/);
});

test('a green workflow_dispatch run alone does not stand in for the pull_request CI', async () => {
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
  world.checks[H] = [green('lint', -20, -18, ofJob(2, 21)), green('test', -20, -15, ofJob(2, 22))];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /required check "lint" ran only in a workflow_dispatch run, which does not count, and neither does a run after the merge\. Merge the revert PR if the gate opened one, otherwise revert by hand; then redo the change in a PR whose pull_request CI finishes before the merge\. Or the owner records a bypass/,
  );
  assert.match(r.out, /no check with success on the head before the merge/);
});

test('a pull_request run created after the merge is the cause, not an earlier workflow_dispatch run', async () => {
  const { B, H, M, world } = prWorld();
  const ci = { path: '.github/workflows/ci.yml' };
  world.actionsRuns = {
    [H]: [
      { id: 2, ...ci, event: 'workflow_dispatch', created_at: at(-20) },
      { id: 3, ...ci, event: 'pull_request', created_at: at(2) },
    ],
  };
  world.checks[H] = [green('lint', -20, -18, ofJob(2, 21)), green('lint', 2, 4, ofJob(3, 31))];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /required check "lint" did not run on the head before the merge/);
  assert.doesNotMatch(r.out, /ran only in a workflow_dispatch run/);
});

test('a workflow_dispatch run created after the merge is not blamed for a missing required check', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 2, path: '.github/workflows/ci.yml', event: 'workflow_dispatch', created_at: at(2) },
    ],
  };
  world.checks[H] = [green('lint', 2, 4, ofJob(2, 21))];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /required check "lint" did not run on the head before the merge/);
  assert.doesNotMatch(r.out, /ran only in/);
});

test('(control) a cancelled or red schedule run on the head does not veto a green pull_request CI', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 1, path: '.github/workflows/ci.yml', event: 'pull_request', created_at: at(-40) },
      // cancelled before creating any job, so it has no check run
      {
        id: 3,
        path: '.github/workflows/nightly.yml',
        event: 'schedule',
        created_at: at(-30),
        status: 'completed',
        conclusion: 'cancelled',
        updated_at: at(-29),
      },
      { id: 6, path: '.github/workflows/audit.yml', event: 'schedule', created_at: at(-20) },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, ofJob(1, 11)),
    green('audit', -20, -15, { ...ofJob(6, 61), conclusion: 'failure' }),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /approved: .* #7 \(green on the head before the merge\)/);
});

/** PR #7 whose head also carries, created before the merge, a red run with `event`. */
function unknownEventWorld(event) {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 1, path: '.github/workflows/ci.yml', event: 'pull_request', created_at: at(-40) },
      { id: 8, path: '.github/workflows/odd.yml', event, created_at: at(-20) },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, ofJob(1, 11)),
    green('odd', -20, -15, { ...ofJob(8, 81), conclusion: 'failure' }),
  ];
  return { B, M, world };
}

test('fails closed: a red run without an event on the head exits 2, never approves', async () => {
  const { B, M, world } = unknownEventWorld(undefined);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /run 8 has event \(none\), which the gate does not know; refusing/);
  assert.deepEqual(r.writes, [], 'no verdict, so no revert and no issue');
});

test('fails closed: a merge_group run on the head exits 2 until the gate places that event', async () => {
  const { B, M, world } = unknownEventWorld('merge_group');
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /run 8 has event merge_group, which the gate does not know/);
});

test('fails closed: a workflow run without a creation date exits 2 instead of vanishing', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 1, path: '.github/workflows/ci.yml', event: 'pull_request', created_at: at(-40) },
      { id: 9, path: '.github/workflows/e2e.yml', event: 'pull_request' },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, ofJob(1, 11)),
    green('e2e', -30, -20, { ...ofJob(9, 91), conclusion: 'failure' }),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /no usable date \(undefined\) in workflow run 9/);
  assert.deepEqual(r.writes, []);
});

test('(control) a run with an unknown event created after the merge does not block the verdict', async () => {
  const { B, M, world } = unknownEventWorld('merge_group');
  world.actionsRuns[sha('head')][1].created_at = at(2);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('(control) a red dynamic run (CodeQL) on the head does not veto a green pull_request CI', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 1, path: '.github/workflows/ci.yml', event: 'pull_request', created_at: at(-40) },
      {
        id: 4,
        name: 'CodeQL',
        path: 'dynamic/github-code-scanning/codeql',
        event: 'dynamic',
        created_at: at(-40),
      },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, ofJob(1, 11)),
    green('Analyze (javascript)', -40, -30, { ...ofJob(4, 41), conclusion: 'failure' }),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /approved: .* #7 \(green on the head before the merge\)/);
});

test('a red pull_request_target run on the head still vetoes: that event counts', async () => {
  const { B, H, M, world } = prWorld();
  world.actionsRuns = {
    [H]: [
      { id: 1, path: '.github/workflows/ci.yml', event: 'pull_request', created_at: at(-40) },
      {
        id: 5,
        path: '.github/workflows/label.yml',
        event: 'pull_request_target',
        created_at: at(-40),
      },
    ],
  };
  world.checks[H] = [
    green('lint', -40, -35, ofJob(1, 11)),
    green('label', -40, -38, { ...ofJob(5, 51), conclusion: 'failure' }),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "label" was failure at the merge/);
});

test('(control) an app check without started_at created after the merge does not reject', async () => {
  const { B, H, M, world } = prWorld();
  world.checks[H].push({
    name: 'external app',
    app: { id: 9 },
    status: 'queued',
    started_at: null,
    html_url: 'x',
  });
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('a re-run requested before the merge and picked up after it is rejected: the old green does not count', async () => {
  const { B, H, M, world } = prWorld();
  const ci = { path: '.github/workflows/ci.yml', event: 'pull_request' };
  // attempt 2 requested at -10; the runner only picked up "test" at +3 (the
  // real started_at is the pickup, not the job's creation)
  world.actionsRuns = {
    [H]: [{ id: 1, run_attempt: 2, ...ci, created_at: at(-60), run_started_at: at(-10) }],
  };
  world.actionsJobs = { '1:2': [{ id: 11 }, { id: 21 }] };
  world.checks[H] = [
    green('lint', -60, -50, ofJob(1, 11)),
    green('test', -60, -50, ofJob(1, 12)),
    green('test', 3, 9, ofJob(1, 21)),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /"test" pending at the merge/);
});

/**
 * PR #7 (merged at -5) with Actions CI as GitHub shows it: run created at -30,
 * each check's started_at = the time the runner picked up the job.
 */
function realCi(checks, extraRuns = []) {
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

test('an Actions job queued at the merge, picked up later, is rejected (started_at is the pickup)', async () => {
  const { B, M, world } = realCi([
    green('lint', -30, -20, ofJob(5, 51)),
    green('setup', 2, 4, ofJob(5, 52)),
  ]);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "setup" pending at the merge/);
});

test('a whole run queued at the merge (outside requiredChecks) is rejected and does not hand over to the previous one', async () => {
  const e2e = { path: '.github/workflows/e2e.yml', event: 'pull_request' };
  const { B, M, world } = realCi(
    [
      green('lint', -30, -20, ofJob(5, 51)),
      green('e2e', -60, -40, ofJob(7, 71)),
      green('e2e', 2, 40, ofJob(6, 61)),
    ],
    [
      { id: 7, run_attempt: 1, ...e2e, created_at: at(-60), run_started_at: at(-60) },
      { id: 6, run_attempt: 1, ...e2e, created_at: at(-8), run_started_at: at(-8) },
    ],
  );
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "e2e" pending at the merge/);
});

test('(control) Actions CI all concluded before the merge is approved', async () => {
  const { B, M, world } = realCi([
    green('lint', -28, -20, ofJob(5, 51)),
    green('setup', -27, -25, ofJob(5, 52)),
    green('deploy-preview', -24, -6, { ...ofJob(5, 53), conclusion: 'skipped' }),
  ]);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

const withoutJobs = (extra) => ({
  id: 9,
  run_attempt: 1,
  name: 'YAML lint',
  path: '.github/workflows/yaml.yml',
  event: 'pull_request',
  created_at: at(-20),
  run_started_at: at(-20),
  ...extra,
});

test('a workflow with startup_failure and zero jobs is rejected: no check run, but no valid conclusion', async () => {
  const { B, M, world } = realCi(
    [green('lint', -28, -20, ofJob(5, 51))],
    [withoutJobs({ status: 'completed', conclusion: 'startup_failure', updated_at: at(-19) })],
  );
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /workflow "YAML lint" without a valid conclusion at the merge \(attempt 1: startup_failure\)/,
  );
});

test('a workflow queued without jobs at the merge is rejected', async () => {
  const { B, M, world } = realCi(
    [green('lint', -28, -20, ofJob(5, 51))],
    [withoutJobs({ status: 'queued', conclusion: null, updated_at: at(-20) })],
  );
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /workflow "YAML lint" without a valid conclusion at the merge \(attempt 1: queued\)/,
  );
});

test('(control) a green workflow, concluded before the merge, is approved', async () => {
  const { B, M, world } = realCi(
    [green('lint', -28, -20, ofJob(5, 51))],
    [withoutJobs({ status: 'completed', conclusion: 'success', updated_at: at(-12) })],
  );
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
});

test('a dependent job created after the merge in a run created before it is rejected', async () => {
  // "e2e" depends on "build", which ended at +1: GitHub only creates the e2e
  // check after the merge
  const { B, M, world } = realCi([
    green('lint', -28, -20, ofJob(5, 51)),
    green('build', -27, 1, ofJob(5, 52)),
    green('e2e', 1, 6, ofJob(5, 53)),
  ]);
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "e2e" pending at the merge/);
});

test("owner bypass on a squash: the author is the PR's, but whoever merged (merged_by) is the owner", async () => {
  const { B, H, world } = prWorld();
  const S = sha('squash');
  world.head = S;
  world.commits[S] = {
    parents: [B],
    message: 'fix: hotfix (#7)\n\nGate-Bypass: production is down',
    authorLogin: 'dev',
  };
  world.pulls[0].merge_commit_sha = S;
  world.pulls[0].commits = [S, H];
  world.pulls[0].merged_by = { login: OWNER };
  world.checks[H] = [];
  const r = await gate(world, { before: B, after: S, actor: OWNER });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /owner BYPASS/);
});

test('a force push does not walk the chain and opens no revert PR: it asks for force back', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: B, after: M, forced: true });
  assert.equal(r.code, 1, r.out);
  assert.equal(r.gh.calls.filter((c) => c.startsWith('GET /git/commits/')).length, 1);
  assert.deepEqual(writesOf(r, 'POST /git/commits'), []);
  assert.match(writesOf(r, 'POST /issues')[0].data.body, /force-with-lease/);
  assert.doesNotMatch(r.out, /within 100 commits/);
});

test('a long direct push: the retry wait is per push, and judging stops at the first rejection', async () => {
  const B = sha('base');
  const commits = { [B]: { parents: [sha('o')], tree: 'tree-B' } };
  let parent = B;
  for (let i = 0; i < 40; i++) {
    const x = sha(`d${i}`);
    commits[x] = { parents: [parent] };
    parent = x;
  }
  const r = await gate({ head: parent, commits }, { before: B, after: parent });
  assert.equal(r.code, 1, r.out);
  // 1 query + 2 retries at the top; none for the other 39
  assert.equal(r.gh.calls.filter((c) => c.endsWith('/pulls?per_page=100')).length, 3);
  assert.equal(writesOf(r, 'POST /pulls').length, 1);
});

test('a dispatch with a SHA pasted with a space exits 2 (the health check would not read the range)', async () => {
  const { B, M, world } = prWorld();
  const r = await gate(world, { before: `${B} `, after: M, dispatch: true });
  assert.equal(r.code, 2, r.out);
});

test('check runs on more than one page: the red on page 2 rejects', async () => {
  const { B, H, M, world } = prWorld();
  world.pageSize = 2;
  world.checks[H] = [
    green('lint', -30, -20),
    green('test', -30, -10),
    green('build', -30, -10, { conclusion: 'failure' }),
  ];
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /check "build" was failure at the merge/);
  assert.ok(
    r.gh.calls.some((c) => /\/check-runs\?.*&page=2$/.test(c)),
    'read page 2',
  );
});

test('(control) a world paged one by one: the green merge passes', async () => {
  const { B, M, world } = prWorld();
  world.pageSize = 1;
  const r = await gate(world, { before: B, after: M });
  assert.equal(r.code, 0, r.out);
  assert.ok(
    r.gh.calls.some((c) => c.endsWith('&page=2')),
    'some listing paged',
  );
});

test('glob: **/ matches zero directories (root README.md in **/*.md)', () => {
  const { globToRegExp } = require('./provenance-gate.cjs');
  assert.ok(globToRegExp('**/*.md').test('README.md'));
  assert.ok(globToRegExp('**/*.md').test('docs/a/b.md'));
  assert.ok(!globToRegExp('**/*.md').test('src/a.ts'));
});

test('glob: * does not cross a slash, ** does, a dot is literal', () => {
  const { globToRegExp } = require('./provenance-gate.cjs');
  assert.ok(globToRegExp('**.md').test('a/b/c.md'));
  assert.ok(globToRegExp('docs/*.md').test('docs/a.md'));
  assert.ok(!globToRegExp('docs/*.md').test('docs/a/b.md'));
  assert.ok(!globToRegExp('*.md').test('xmd'));
  assert.ok(!globToRegExp('**.md').test('a.mdx'));
});

// ---- health check ----------------------------------------------------------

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
      lines.push(`ERROR ${err.message}`);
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

/** main: C1 <- C2 <- C3 (head), all from today; the gate created 30 days ago. */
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

test('(control) health is green when every push has a verdict, and closes the old issue', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3)]; // C2 comes in the push C1..C3
  world.issues = [
    {
      number: 9,
      state: 'open',
      labels: ['provenance-gate-health'],
      title: 'Provenance gate: the health check fired',
      html_url: 'u',
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
  assert.equal(writesOf(r, 'PATCH /issues/9').length, 1);
});

test('a commit without a gate run past the deadline fires the health check (a missing gate = alert)', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(3, sha('c2'), C3)]; // C2 was left without a run
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`the gate did not run for ${sha('c2').slice(0, 9)}`));
  const [issue] = writesOf(r, 'POST /issues');
  assert.deepEqual(issue.data.labels, ['provenance-gate-health']);
});

test('a gate run stuck in the queue past the limit fires; a recent one does not', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [
    gateRun(1, C0, C1),
    gateRun(2, C1, C3, { status: 'queued', conclusion: null, created_at: at(-200) }),
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /queued for 200 min/);
  world.runs[1].created_at = at(-20);
  const ok = await health(world);
  assert.equal(ok.code, 0, ok.out);
});

test('the health check does not repeat its comment while the list of problems does not change', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3, { conclusion: 'cancelled' })];
  // issues and comments shared across the health check rounds
  world.issues = [];
  world.comments = {};
  const first = await health(world);
  assert.equal(first.code, 1, first.out);
  assert.equal(writesOf(first, 'POST /issues').length, 1, 'opens the issue');
  const same = await health(world);
  assert.equal(same.code, 1, same.out);
  assert.deepEqual(same.writes, [], 'the issue already says this');
  world.workflow = { state: 'disabled_manually', created_at: at(-60 * 24 * 30) };
  const changed = await health(world);
  assert.equal(writesOf(changed, 'POST /issues/').length, 1, 'a new problem: comments');
  const again = await health(world);
  assert.deepEqual(again.writes, [], "compares with the health check's last comment");
});

test('a disabled gate workflow fires', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3)];
  world.workflow = { state: 'disabled_manually', created_at: at(-60 * 24 * 30) };
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /disabled_manually/);
});

test('a missing gate workflow (404) fires with an issue, does not exit 2', async () => {
  const { world } = healthWorld();
  world.workflow = null;
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /gate\.yml\) is missing/);
  assert.deepEqual(writesOf(r, 'POST /issues')[0].data.labels, ['provenance-gate-health']);
});

test('a head rejected by the gate fires; an old rejection already reverted does not', async () => {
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
      user: { login: BOT },
      title: failTitle(C1),
    },
    {
      number: 4,
      state: 'open',
      labels: ['provenance-gate'],
      user: { login: BOT },
      title: failTitle(C3),
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /head of main .* is rejected/);
  assert.doesNotMatch(r.out, new RegExp(sha('c1').slice(0, 9)));
});

test('a rejection issue opened by a human does not make a run that exited 2 count as recorded', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1, { conclusion: 'failure' }), gateRun(2, C1, C3)];
  world.issues = [
    {
      number: 3,
      state: 'closed',
      labels: ['provenance-gate'],
      user: { login: 'dev' },
      title: failTitle(C1),
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /failed with no recorded rejection/);
});

test('(control) a workflow_dispatch run covers the commit; a run of another event does not', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3, { event: 'workflow_dispatch' })];
  const ok = await health(world);
  assert.equal(ok.code, 0, ok.out);
  world.runs[1].event = 'pull_request';
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /the gate did not run for/);
});

test('a gate run that failed without an issue (error, exit 2) fires even off the head', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1, { conclusion: 'failure' }), gateRun(2, C1, C3)];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /failed with no recorded rejection/);
});

test('(control) a green dispatch covering the run that exited 2 counts it as judged', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [
    gateRun(1, C0, C1, { conclusion: 'failure' }),
    gateRun(2, C1, C3),
    gateRun(3, C0, C3, { event: 'workflow_dispatch' }),
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('(control) a green dispatch with after = the commit of the run that exited 2 counts it as judged', async () => {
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

test('a green dispatch on the same head does not erase the rejected push', async () => {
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
      user: { login: BOT },
      title: failTitle(C3),
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /head of main .* is rejected/);
});

test('(control) a dispatch that covers further back is not shrunk by an inner run', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  // C1 was left without a run (push C0..C1); C1..C2 and C2..C3 have runs; the dispatch on C3 covers from C0.
  world.runs = [
    gateRun(2, C1, C2),
    gateRun(3, C2, C3),
    gateRun(4, C0, C3, { event: 'workflow_dispatch' }),
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('a window with too many commits reports instead of going quiet', async () => {
  const commits = {};
  const shas = Array.from({ length: 302 }, (_, i) => sha(`n${i}`));
  shas.forEach((x, i) => {
    commits[x] = { parents: i + 1 < shas.length ? [shas[i + 1]] : [], date: at(-100 - i) };
  });
  const runs = [gateRun(1, shas[301], shas[0])];
  const r = await health({ head: shas[0], commits, runs });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /more than 300 commits in the window/);
});

test('a force push leaves no open coverage for the commits below', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  const old = sha('rewritten');
  world.commits[old] = { parents: [C1], date: at(-150) };
  // C2 without a run; the force push old..C3 covers nothing below C3.
  world.runs = [gateRun(1, C0, C1), gateRun(3, old, C3, { conclusion: 'failure' })];
  world.issues = [
    {
      number: 2,
      state: 'open',
      labels: ['provenance-gate'],
      user: { login: BOT },
      title: failTitle(C3),
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`the gate did not run for ${C2.slice(0, 9)}`));
});

test('a recent re-run of an old run is not stuck in the queue', async () => {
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

test('(control) startup_failure or a stuck queue re-judged by a green dispatch do not fire', async () => {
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

test('a local commit with a date forged backwards does not end the walk', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  const X = sha('forged');
  // head X (local, dated 20 days ago) -> C3 -> C2 -> ...; C2 was left without a run.
  world.head = X;
  world.commits[X] = { parents: [C3], date: at(-60 * 24 * 20), committerEmail: 'dev@acme.dev' };
  world.runs = [gateRun(1, C0, C1), gateRun(3, C2, C3), gateRun(9, C3, X)];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`the gate did not run for ${C2.slice(0, 9)}`));
});

test('a dispatch that failed without a verdict does not cover the orphaned commit', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  // C2 without a run; the dispatch C1..C3 exited 2 (no issue): it does not cover C2.
  world.runs = [
    gateRun(1, C0, C1),
    gateRun(3, C2, C3),
    gateRun(4, C1, C3, { event: 'workflow_dispatch', conclusion: 'failure' }),
  ];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`the gate did not run for ${C2.slice(0, 9)}`));
});

test('(control) an old local commit in the window (owner bypass) finds its run by SHA', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  const X = sha('old-bypass');
  // C3 -> X (the owner's empty commit, local, 9 days old) -> C2
  world.commits[X] = { parents: [C2], date: at(-60 * 24 * 9), committerEmail: 'lailson@acme.dev' };
  world.commits[C3].parents = [X];
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C2), gateRun(3, X, C3)];
  world.oldRuns = [gateRun(7, C2, X, { created_at: at(-60 * 24 * 9) })];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('a cancelled run (no verdict) fires', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3, { conclusion: 'cancelled' })];
  const r = await health(world);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /ended cancelled/);
});

test('a recent commit still without a run is within the grace period', async () => {
  const { C0, C1, C2, world } = healthWorld();
  world.commits[sha('c3')].date = at(-5);
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C2)];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('(control) creating the branch with an owner bypass (run red by the workflow) is a verdict', async () => {
  const { C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, ZERO_SHA, C1, { conclusion: 'failure' }), gateRun(2, C1, C3)];
  const bypass = {
    number: 6,
    state: 'closed',
    labels: ['provenance-gate-bypass'],
    title: `Provenance gate: owner bypass on main@${C1.slice(0, 9)}`,
    user: { login: BOT },
  };
  world.issues = [bypass];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
  // the same issue opened by a human does not count
  world.issues = [{ ...bypass, user: { login: 'dev' } }];
  const human = await health(world);
  assert.equal(human.code, 1, human.out);
  assert.match(human.out, /failed with no recorded rejection/);
});

// The first version of the gate filed Portuguese titles (LEGACY_ISSUE_TITLES).
const legacyFailTitle = (sha) => `Gate de procedência: main@${sha.slice(0, 9)} reprovado`;

test("(control) health: a rejection issue under the first version's title still counts as recorded", async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1, { conclusion: 'failure' }), gateRun(2, C1, C3)];
  world.issues = [
    {
      number: 3,
      state: 'closed',
      labels: ['provenance-gate'],
      user: { login: BOT },
      title: legacyFailTitle(C1),
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
  // the same legacy title for another commit does not cover this one
  world.issues[0].title = legacyFailTitle(C3);
  const other = await health(world);
  assert.equal(other.code, 1, other.out);
  assert.match(other.out, /failed with no recorded rejection/);
});

test("(control) health: a creation bypass issue under the first version's title is a verdict", async () => {
  const { C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, ZERO_SHA, C1, { conclusion: 'failure' }), gateRun(2, C1, C3)];
  world.issues = [
    {
      number: 6,
      state: 'closed',
      labels: ['provenance-gate-bypass'],
      title: `Gate de procedência: bypass do dono em main@${C1.slice(0, 9)}`,
      user: { login: BOT },
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test("health: an open health issue under the first version's title is closed or commented, never duplicated", async () => {
  const { C0, C1, C3, world } = healthWorld();
  const legacy = {
    number: 9,
    state: 'open',
    labels: ['provenance-gate-health'],
    user: { login: BOT },
    title: 'Gate de procedência: o vigia acusou',
    body: '- o gate não rodou para c2',
    html_url: 'u',
  };
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3, { conclusion: 'cancelled' })];
  world.issues = [{ ...legacy }];
  world.comments = {};
  const sick = await health(world);
  assert.equal(sick.code, 1, sick.out);
  assert.equal(writesOf(sick, 'POST /issues/9/comments').length, 1, 'comments on the legacy issue');
  assert.equal(sick.writes.filter((w) => w.route === 'POST /issues').length, 0, 'no new issue');
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3)];
  const healed = await health(world);
  assert.equal(healed.code, 0, healed.out);
  assert.equal(writesOf(healed, 'PATCH /issues/9').length, 1, 'closes the legacy issue');
});

test('an invalid limit in the env fails loudly (2), does not silence the health check', async () => {
  const { world } = healthWorld();
  const r = await health(world, { HEALTH_GRACE_MIN: '30m' });
  assert.equal(r.code, 2, r.out);
});

test('health: rejection issues only from the floor of the window', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1, { conclusion: 'failure' }), gateRun(2, C1, C3)];
  world.issues = [
    {
      number: 3,
      state: 'closed',
      labels: ['provenance-gate'],
      user: { login: BOT },
      title: failTitle(C1),
      updated_at: at(-90),
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
  const [q] = r.calls.filter((c) => c.startsWith('GET /issues?state=all'));
  const since = /[?&]since=([^&]+)/.exec(q)?.[1];
  assert.ok(since, `no since in the listing: ${q}`);
  // a 7-day window (the gate is 30 days old), minus the runs' day of slack
  assert.equal(Date.parse(decodeURIComponent(since)), NOW - 8 * 86400000);
});

test('(control) health: a run found by SHA, from before the window, still finds its issue', async () => {
  const { C0, C1, C2, C3, world } = healthWorld();
  const X = sha('old-bypass');
  world.commits[X] = { parents: [C2], date: at(-60 * 24 * 9), committerEmail: 'lailson@acme.dev' };
  world.commits[C3].parents = [X];
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C2), gateRun(3, X, C3)];
  world.oldRuns = [gateRun(7, C2, X, { created_at: at(-60 * 24 * 9), conclusion: 'failure' })];
  world.issues = [
    {
      number: 4,
      state: 'closed',
      labels: ['provenance-gate'],
      user: { login: BOT },
      title: failTitle(X),
      updated_at: at(-60 * 24 * 9 + 5),
    },
  ];
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
});

test('(control) a health check paged one by one stays green', async () => {
  const { C0, C1, C3, world } = healthWorld();
  world.runs = [gateRun(1, C0, C1), gateRun(2, C1, C3)];
  world.pageSize = 1;
  const r = await health(world);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.calls.some((c) => c.includes('/runs?branch=main') && c.endsWith('&page=2')));
});
