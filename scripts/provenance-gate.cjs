#!/usr/bin/env node
/*
 * Provenance gate for the default branch (task board card 322; decision from
 * card 213, option b).
 *
 * On GitHub's free plan a private repo has no branch protection: any member
 * with write access pushes straight to main, and a merge with a red check goes
 * in all the same. This script prevents nothing at push time; it DETECTS and
 * CORRECTS afterwards, within one run. Byte-identical copy in labschat,
 * labschat-dashboard, dashboard and labschat-ansible: what changes per repo
 * lives in .github/provenance-gate.json. Process and owner actions:
 * docs/provenance-gate.md.
 *
 *   node scripts/provenance-gate.cjs gate     # on a push to the default branch
 *   node scripts/provenance-gate.cjs health   # hosted cron: did the gate run?
 *
 * GATE. For each commit on the first-parent chain of the push (after down to
 * before, exclusive), requires a PR merged into the default branch whose
 * merge_commit_sha is in the push, a commit written and signed by GitHub itself
 * (a local merge that is pushed also marks the PR as merged), and the PR HEAD
 * with green checks BEFORE merged_at:
 *   - from each Actions workflow, the newest run CREATED up to the merge counts,
 *     in the attempt that was current at the merge, and ALL its checks must
 *     have finished by the merge with success, neutral or skipped: a job that
 *     was queued, running, or only created later (dependent on another) is
 *     pending and fails. A run created after the merge (a re-run, the gate
 *     itself) does not count. started_at is no use: GitHub rewrites it when a
 *     runner picks up the job. Only runs of pull_request, pull_request_target
 *     and push count; IGNORED_EVENTS (workflow_dispatch, CodeQL's dynamic...)
 *     neither veto nor satisfy, and any other event fails closed. External app
 *     check: the
 *     last execution STARTED up to the merge, finished before it. Statuses, by
 *     context;
 *   - the config's requiredChecks must have run with SUCCESS (skipped proves
 *     nothing): a PR whose CI never fired does not pass as "all green";
 *   - no green check = rejected. Absence is not green;
 *   - exception: a PR whose files all match the config's `exemptPaths` (the
 *     paths-ignore of the repo's CI, e.g. only .md) needs no checks.
 * A force push, creating the branch, and a chain that does not close at before
 * (or exceeds MAX_CHAIN) are rejected without looking at PRs.
 *
 * Fails closed: any API error, unreadable config or odd event exits 2, which is
 * red like 1. Only a positive verdict exits 0.
 *
 * REVERT. Once rejected, the gate opens a PR that restores the tree of `before`
 * on top of `after` (a git data API commit, no checkout): branch
 * gate/revert-<after>, authored by github-actions[bot]. Only while the branch
 * head is still `after` — if main moved on, restoring `before` would undo other
 * people's work, and the revert becomes a request in the issue. A force push
 * gets no PR (before is no longer an ancestor): the issue carries the
 * force-with-lease that puts the history back. No loop: (1) a PR opened with
 * the GITHUB_TOKEN triggers no workflow, so it has no CI; the gate accepts it
 * by the RESTORE RULE — a PR from gate/revert-* (by the bot, or opened by the
 * owner from the branch), its head being the commit the gate wrote (bot author,
 * GitHub committer and signature), merge, squash or rebase, Gate-Restores and
 * Gate-Reverts trailers consistent with its parent, the tree of the commit on
 * main equal to that of before, and before an ancestor of main. (2) A rejected
 * push that contains a gate revert (its PR, or the bot commit on any parent: a
 * local merge of the revert branch leaves it on the 2nd) never produces another
 * revert: it stays red with an issue, and the owner decides.
 *
 * Owner BYPASS: a `Gate-Bypass: <reason>` trailer in the final block of the
 * message of the commit at the top of the push, written (commit author) and
 * pushed (GITHUB_ACTOR) by a login in `owners`. It passes green, but opens a
 * provenance-gate-bypass issue with the reason, author, range and what the gate
 * would have said (only when there is something to ignore). Ignored when it
 * comes from another login or from the content of a PR in the push — title,
 * body or commits, which merge and squash copy into the message. Without the
 * top commit's PR associated, it only counts on a commit the owner created and
 * pushed: one parent, committer other than GitHub. An ignored bypass does not
 * reject by itself: it stays as a warning in the run output and, if the push is
 * rejected for another reason, in the issue.
 *
 * LIMIT. GitHub runs the workflow YAML that is in the pushed commit: whoever
 * has write access and WANTS to get around it rewrites the workflow in the same
 * push. The gate catches the honest mistake (a direct push by accident, a merge
 * on red) and leaves the adversary in plain sight in the diff and in the health
 * check, without stopping them. Running the script from `before` only closes
 * the shortcut of editing the script without touching the workflow.
 *
 * HEALTH. Runs hosted, like the gate, and flags a gate that did not run. Walks
 * the first parents of main since the gate workflow was created (at most
 * HEALTH_LOOKBACK_DAYS) and requires, per commit, a gate run with that head_sha,
 * or being inside the before..after range of one (the workflow's run-name is
 * `gate <before>..<after>`). Alarms on: gate workflow disabled, a commit with no
 * run past HEALTH_GRACE_MIN, a run stuck in the queue past
 * HEALTH_QUEUED_MAX_MIN, a run that did not conclude (cancelled, skipped), a red
 * run without the rejection issue (the gate exited 2, without judging; creating
 * the branch with an owner bypass, which the workflow paints red, counts by the
 * bot's bypass issue), the head of main red in the gate (a SHA's verdict is the
 * push run's; a dispatch does not erase it) and a window with more than
 * HEALTH_MAX_COMMITS. Opens (or comments on) a provenance-gate-health issue and
 * closes it when health is back.
 *
 * The proof is scripts/provenance-gate.selftest.cjs.
 */
const fs = require('fs');
const path = require('path');

/** Per-request deadline: below the job timeout, so the error comes out with the URL. */
const FETCH_TIMEOUT_MS = 30000;
const ZERO_SHA = '0000000000000000000000000000000000000000';
/** Retries of the commit→PR association when it comes back empty. */
const PULLS_RETRIES = 2;
/** Commits per push. More than that is not a PR merge, and the gate does not page blindly. */
const MAX_CHAIN = 100;
/** First-parent commits the health check walks; past that, it reports instead of going quiet. */
const HEALTH_MAX_COMMITS = 300;
/** Pages per listing: 1,000 items. Past that, fail loudly instead of truncating. */
const MAX_PAGES = 10;
const OK_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);
/**
 * The only events whose runs speak for the PR head: its own CI, and `push` for
 * a PR from a branch the CI also runs on push (labschat's merge/upstream-*),
 * which workflowKey keeps apart from the pull_request run. A push counts only
 * from the PR's own branch (see checksAtMerge): a tag push (labschat-image on
 * `v*`) or another branch on the same SHA is not the PR's CI.
 */
const COUNTED_EVENTS = new Set(['pull_request', 'pull_request_target', 'push']);
/**
 * Events that can put a run on the PR head without being its CI: a person or a
 * tool dispatching it, CodeQL or Copilot (`dynamic`), a review or a comment,
 * another run or check finishing, a deployment, the branch being created.
 * They neither veto nor satisfy: a red run would veto a PR whose CI is green, a
 * green one would stand in for CI the PR never had. `schedule` is defensive:
 * GitHub's cron only runs on the default branch. Any event in neither set —
 * missing, or new, like merge_group — fails closed (exit 2) until it is placed.
 */
const IGNORED_EVENTS = new Set([
  'workflow_dispatch',
  'repository_dispatch',
  'schedule',
  'dynamic',
  'pull_request_review',
  'pull_request_review_comment',
  'issue_comment',
  'workflow_run',
  'check_run',
  'check_suite',
  'status',
  'deployment',
  'deployment_status',
  'create',
]);
const REVERT_PREFIX = 'gate/revert-';
const BOT_LOGIN = 'github-actions[bot]';
/** Committer of the commits GitHub writes (merge from the UI/API, git data API). */
const GITHUB_COMMITTER = 'noreply@github.com';
const BOT_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';
const LABEL_FAIL = 'provenance-gate';
const LABEL_BYPASS = 'provenance-gate-bypass';
const LABEL_HEALTH = 'provenance-gate-health';
const DEFAULTS = { HEALTH_LOOKBACK_DAYS: 7, HEALTH_GRACE_MIN: 30, HEALTH_QUEUED_MAX_MIN: 180 };

/** API response error, with status and message for the caller to decide on. */
class ApiError extends Error {
  constructor(method, url, status, detail) {
    super(`GitHub ${status} on ${method} ${url}: ${detail}`);
    this.status = status;
    this.detail = detail;
  }
}

/** A listing with more than MAX_PAGES pages; whoever can decide without the rest catches it. */
class PageLimitError extends Error {
  constructor(pathAndQuery) {
    super(`more than ${MAX_PAGES} pages in ${pathAndQuery}`);
  }
}

/** Minimal REST API client, bound to one repo. `fetchImpl` is the proof's seam. */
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
      throw new Error(`GitHub did not respond to ${method} ${url}: ${err.message}`);
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        if (res.ok) throw new Error(`GitHub ${res.status} without JSON on ${method} ${url}`);
      }
    }
    if (!res.ok) {
      throw new ApiError(method, url, res.status, data?.message || text.slice(0, 200));
    }
    return { data, link: res.headers.get('link') || '' };
  }

  /**
   * The pages one by one, for callers that decide before the end; `key` is null
   * when the body is the list itself. Going past MAX_PAGES throws PageLimitError.
   */
  async function* pagesOf(pathAndQuery, key = null) {
    let url = `${base}${pathAndQuery}`;
    for (let page = 0; url; page++) {
      if (page >= MAX_PAGES) throw new PageLimitError(pathAndQuery);
      const { data, link } = await call('GET', url);
      const chunk = key ? data?.[key] : data;
      if (!Array.isArray(chunk)) throw new Error(`response without a list on GET ${url}`);
      yield chunk;
      url = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1];
    }
  }

  /**
   * Every page. With `pages`, stops there without an error (the caller fills in
   * whatever is missing).
   */
  async function list(pathAndQuery, key = null, pages = null) {
    const items = [];
    let read = 0;
    for await (const chunk of pagesOf(pathAndQuery, key)) {
      items.push(...chunk);
      if (pages !== null && ++read >= pages) break;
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
    /** Every commit of h that b lacks, from any parent (in the shape of /commits). */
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
    /** `since`: only those updated since then (the API filters by updated_at). */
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

/** The repo's config, validated: a missing field or one of the wrong type throws. */
function loadConfig(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const isStrList = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string' && s);
  if (!isStrList(raw.owners) || raw.owners.length === 0) {
    throw new Error(`${file}: owners must be a non-empty list of logins`);
  }
  if (!isStrList(raw.requiredChecks)) {
    throw new Error(`${file}: requiredChecks must be a list of check names`);
  }
  if (typeof raw.gateWorkflow !== 'string' || !raw.gateWorkflow.endsWith('.yml')) {
    throw new Error(`${file}: gateWorkflow must be the gate's .yml file`);
  }
  const exemptPaths = raw.exemptPaths ?? [];
  if (!isStrList(exemptPaths)) {
    throw new Error(`${file}: exemptPaths, if present, must be a list of globs`);
  }
  return {
    owners: raw.owners,
    requiredChecks: raw.requiredChecks,
    gateWorkflow: raw.gateWorkflow,
    exemptPaths: exemptPaths.map(globToRegExp),
  };
}

/**
 * A glob in the style of the Actions `paths` filter, the subset the configs
 * use: `**` matches anything (slashes included), `*` does not cross a slash,
 * `?` is one character. Everything else is literal.
 */
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*' && glob[i + 2] === '/') {
      // `**/` matches zero or more directories: `**/*.md` takes the root README.md
      re += '(?:.*/)?';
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
 * Does the PR only touch exempt paths (the paths-ignore of the repo's CI)? A
 * rename counts by both names: moving code from src/ to docs/ is not just docs.
 * Stops at the first page with a non-exempt file; a PR with more than MAX_PAGES
 * pages of files is not exempt (it is judged by its checks), instead of failing
 * the push.
 */
async function onlyExempt(api, pr, patterns) {
  if (patterns.length === 0) return false;
  const isExempt = (f) => typeof f === 'string' && patterns.some((re) => re.test(f));
  let sawFile = false;
  try {
    for await (const files of api.pullFilePages(pr.number)) {
      for (const f of files) {
        if (!isExempt(f.filename) || (f.previous_filename && !isExempt(f.previous_filename))) {
          return false;
        }
        sawFile = true;
      }
    }
  } catch (err) {
    if (err instanceof PageLimitError) return false;
    throw err;
  }
  return sawFile;
}

/** Milliseconds of `iso`; missing or unreadable throws. */
function timeOf(iso, where) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) throw new Error(`no usable date (${iso}) in ${where}`);
  return t;
}

/** Value of the `name` trailer (last occurrence), or null. */
function trailerOf(message, name) {
  const re = new RegExp(`^${name}:[ \\t]*(\\S.*?)[ \\t]*$`, 'gm');
  let value = null;
  for (const m of String(message || '').matchAll(re)) value = m[1];
  return value;
}

/**
 * The `name` trailer only in the final block of the message (the last
 * paragraph), the way git reads trailers. A stray line in the middle — the PR
 * title a merge commit copies, a paragraph of the body — does not count.
 */
function trailerBlockOf(message, name) {
  const paragraphs = String(message || '')
    .trim()
    .split(/\n[ \t]*\n/);
  return trailerOf(paragraphs[paragraphs.length - 1], name);
}

const short = (sha) => String(sha).slice(0, 9);

/** The titles of the issues the gate files: a rejection, an owner bypass, the health alarm. */
const ISSUE_TITLES = {
  fail: (branch, sha) => `Provenance gate: ${branch}@${short(sha)} rejected`,
  bypass: (branch, sha) => `Provenance gate: owner bypass on ${branch}@${short(sha)}`,
  health: () => 'Provenance gate: the health check fired',
};
/**
 * LEGACY: the Portuguese titles of the gate's first version. The merge that
 * installs this version is judged by that version's script (from `before`), and
 * its cron may have left a health issue open. Delete this table, and its use in
 * isGateIssue, once no such issue is open or inside HEALTH_LOOKBACK_DAYS.
 */
const LEGACY_ISSUE_TITLES = {
  fail: (branch, sha) => `Gate de procedência: ${branch}@${short(sha)} reprovado`,
  bypass: (branch, sha) => `Gate de procedência: bypass do dono em ${branch}@${short(sha)}`,
  health: () => 'Gate de procedência: o vigia acusou',
};
/** Is `title` the gate's `kind` issue for branch@sha, under the current or the legacy title? */
const isGateIssue = (kind, title, branch, sha) =>
  title === ISSUE_TITLES[kind](branch, sha) || title === LEGACY_ISSUE_TITLES[kind](branch, sha);

/**
 * First-parent chain from `after` down to `before` (exclusive).
 * { commits, closed }: closed=false if it did not reach before (root or MAX_CHAIN).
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

/** One workflow per file and event: push and pull_request of the same .yml are two. */
const workflowKey = (wr) => `${wr.path || ''}@${wr.event || ''}`;

/**
 * Were the head's checks green at the merge? Returns the problems (empty = green).
 *
 * From Actions, per workflow and event, the newest run created up to the merge
 * counts, with all its checks: two workflows with a job of the same name are
 * different checks (the green of one does not hide the red of the other), while
 * a re-run or a new run of the same workflow replaces the previous one. The
 * workflow comes from the run id in the check's details_url, mapped through the
 * Actions runs on that SHA, with the event (push and pull_request of the same
 * workflow are different checks). Only runs of COUNTED_EVENTS count. A run
 * with more than one attempt only counts the jobs of the attempt that was
 * current at the merge. External app check: the last execution started up to
 * the merge, per app and name.
 */
async function checksAtMerge(api, headSha, mergedAt, requiredChecks, headRef) {
  const merged = timeOf(mergedAt, `merged_at of head ${short(headSha)}`);
  const problems = [];
  const greenNames = new Set();
  const successNames = new Set();
  const seenNames = new Set();

  const [checks, actionsRuns, statusList] = await Promise.all([
    api.checkRuns(headSha),
    api.actionsRunsFor(headSha),
    api.statuses(headSha),
  ]);
  const workflowOf = new Map(actionsRuns.map((wr) => [String(wr.id), wr]));
  // A newer run of the same workflow/event replaces the whole prior check set.
  // Keeping old matrix names lets a cancelled job from a previous run veto a
  // newer green run when that run expands to a different set of job names.
  // Runs are ordered and excluded by creation (the first attempt): a re-run
  // after the merge moves run_started_at, and must not hand the verdict back
  // to an older run of the same workflow.
  // A run without a creation date cannot be placed before or after the merge:
  // throw (exit 2), as for any other unusable date, rather than drop it.
  const createdOf = (wr) => timeOf(wr.created_at || wr.run_started_at, `workflow run ${wr.id}`);
  // A push run counts only from the PR's own branch; head_branch is the tag
  // name on a tag push.
  const counts = (wr) =>
    COUNTED_EVENTS.has(wr.event) && (wr.event !== 'push' || wr.head_branch === headRef);
  const eventOf = (wr) =>
    wr.event === 'push' ? `push (${wr.head_branch ?? '?'})` : wr.event || '?';
  const latestWorkflowRun = new Map();
  for (const wr of actionsRuns) {
    const start = createdOf(wr);
    if (start > merged) continue;
    if (!COUNTED_EVENTS.has(wr.event) && !IGNORED_EVENTS.has(wr.event)) {
      throw new Error(
        `run ${wr.id} has event ${wr.event ?? '(none)'}, which the gate does not know; refusing ` +
          '(place it in COUNTED_EVENTS or IGNORED_EVENTS)',
      );
    }
    // Their checks drop out below too, noted only to explain a missing required check.
    if (!counts(wr)) continue;
    const key = workflowKey(wr);
    const current = latestWorkflowRun.get(key);
    if (!current || start >= current.start) latestWorkflowRun.set(key, { wr, start });
  }
  // The attempt that was current at the merge: the last one started up to it.
  // A run whose attempts all started later was still queued at the merge, and
  // its first attempt is judged (its checks had no conclusion yet, so they
  // count as pending below). An attempt without run_started_at is not skipped:
  // fail closed. Returns the attempt number and the run as it was in it.
  const attemptAtMerge = async (wr) => {
    let n = Number(wr.run_attempt || 1);
    let state = wr;
    while (n > 1 && state.run_started_at && timeOf(state.run_started_at, `run ${wr.id}`) > merged) {
      n--;
      state = await api.actionsRunAttempt(wr.id, n);
    }
    return { n, state };
  };
  // A partial rerun reuses successful jobs from prior attempts. Its attempt
  // jobs endpoint lists the job IDs of that attempt, including reused jobs, and
  // omits replaced failed jobs; check runs list every attempt's jobs.
  const judged = await Promise.all(
    [...latestWorkflowRun.values()].map(async ({ wr }) => ({
      wr,
      ...(await attemptAtMerge(wr)),
    })),
  );
  const attemptJobs = new Map(
    await Promise.all(
      judged
        .filter(({ wr }) => Number(wr.run_attempt || 1) > 1)
        .map(async ({ wr, n }) => {
          const jobs = await api.actionsJobsForAttempt(wr.id, n);
          return [String(wr.id), { n, ids: new Set(jobs.map((job) => String(job.id))) }];
        }),
    ),
  );
  // The run itself must also have concluded by the merge: a workflow that fails
  // before creating jobs (startup_failure, invalid YAML) or sits queued with no
  // jobs leaves no check run at all, and would pass silently. The runs API gives
  // no end time; the attempt's updated_at is the closest thing.
  for (const { wr, n, state } of judged) {
    const end = state.updated_at ? Date.parse(state.updated_at) : NaN;
    if (state.status !== 'completed' || !OK_CONCLUSIONS.has(state.conclusion) || !(end <= merged)) {
      const how = state.status === 'completed' ? state.conclusion : state.status;
      problems.push(
        `workflow "${wr.name || wr.path}" without a valid conclusion at the merge ` +
          `(attempt ${n}: ${how ?? '?'}${end > merged ? ', finished later' : ''})`,
      );
    }
  }
  // An Actions check is placed by its run, not by started_at: GitHub rewrites
  // started_at to the time a runner PICKS UP the job (measured: job created
  // 13:36:10, started_at 13:47:09), so a job queued at the merge looks "started
  // later" and would drop out of the count. From the judged run (the newest
  // created up to the merge, in the attempt current then) ALL checks count,
  // including the job only created after the merge because it depends on
  // another: no conclusion at the merge means pending. A run created after the
  // merge does not count. A check with no Actions run (external app) goes by
  // started_at, the last execution started up to the merge.
  const toJudge = [];
  const latestExternal = new Map();
  // To explain a missing required check: the names some counted run had (at any
  // time, even dropped later as too late or superseded), and the events of the
  // runs that did not count, created by the merge, that had the name.
  const countedNames = new Set();
  const uncounted = new Map();
  for (const run of checks) {
    const runId = /\/actions\/runs\/(\d+)/.exec(run.details_url || '')?.[1];
    const wr = runId ? workflowOf.get(runId) : null;
    if (wr) {
      // Ignored, a push from elsewhere, or unknown and created after the merge
      // (an unknown one created by the merge already threw above).
      if (!counts(wr)) {
        if (createdOf(wr) <= merged) {
          uncounted.set(run.name, (uncounted.get(run.name) || new Set()).add(eventOf(wr)));
        }
        continue;
      }
      countedNames.add(run.name);
      const latest = latestWorkflowRun.get(workflowKey(wr));
      if (!latest || String(latest.wr.id) !== String(wr.id)) continue;
      const attempt = attemptJobs.get(runId);
      if (attempt) {
        const jobId = /\/job\/(\d+)/.exec(run.details_url || '')?.[1];
        if (!jobId) {
          problems.push(`check "${run.name}" without a job id to confirm attempt ${attempt.n}`);
          continue;
        }
        if (!attempt.ids.has(jobId)) continue;
      }
      toJudge.push(run);
      continue;
    }
    const start = run.started_at ? timeOf(run.started_at, run.html_url) : Infinity;
    if (start > merged) continue;
    const key = `${run.app?.id ?? '?'}:${runId ? `run ${runId}` : ''}:${run.name}`;
    const current = latestExternal.get(key);
    if (!current || start >= current.start) latestExternal.set(key, { run, start });
  }
  for (const { run } of latestExternal.values()) toJudge.push(run);
  for (const run of toJudge) {
    seenNames.add(run.name);
    const end = run.completed_at ? Date.parse(run.completed_at) : NaN;
    if (run.status !== 'completed' || !(end <= merged)) {
      problems.push(`check "${run.name}" pending at the merge (had not finished yet)`);
    } else if (!OK_CONCLUSIONS.has(run.conclusion)) {
      problems.push(`check "${run.name}" was ${run.conclusion} at the merge`);
    } else {
      greenNames.add(run.name);
      if (run.conclusion === 'success') successNames.add(run.name);
    }
  }

  // The API returns statuses newest first.
  const seenContexts = new Set();
  for (const st of statusList) {
    if (timeOf(st.created_at, `status ${st.context}`) > merged || seenContexts.has(st.context)) {
      continue;
    }
    seenContexts.add(st.context);
    seenNames.add(st.context);
    if (st.state === 'success') {
      greenNames.add(st.context);
      successNames.add(st.context);
    } else problems.push(`status "${st.context}" was ${st.state} at the merge`);
  }

  // A required check that went red is already above. Here: what did not even
  // run before the merge, and what was only skipped — skipped proves nothing
  // (TheCapybaraLabs/labschat#135 merged with lint red and every other job
  // skipped by an `if:`).
  for (const name of requiredChecks) {
    const only = countedNames.has(name) ? null : uncounted.get(name);
    if (!seenNames.has(name) && only) {
      problems.push(
        `required check "${name}" ran only in a ${[...only].join('/')} run, which does not ` +
          'count, and neither does a run after the merge. Merge the revert PR if the gate ' +
          'opened one, otherwise revert by hand; then redo the change in a PR whose ' +
          'pull_request CI finishes before the merge. Or the owner records a bypass',
      );
    } else if (!seenNames.has(name)) {
      problems.push(`required check "${name}" did not run on the head before the merge`);
    } else if (greenNames.has(name) && !successNames.has(name)) {
      problems.push(`required check "${name}" was skipped (skipped/neutral), it did not pass`);
    }
  }
  if (successNames.size === 0) problems.push('no check with success on the head before the merge');
  return problems;
}

/** Commit the gate wrote through the git data API: bot author, GitHub committer and signature. */
const isGateRevertCommit = (c) =>
  c.author?.email === BOT_EMAIL &&
  c.committer?.email === GITHUB_COMMITTER &&
  c.verification?.verified === true &&
  Boolean(trailerBlockOf(c.message, 'Gate-Restores'));

const NO_LOOP =
  'the push contains a revert by the gate itself: no automatic revert (avoids a loop); the owner decides';

/**
 * Does the PR come from a gate revert branch? Any author: when GitHub Actions
 * may not open PRs, the gate only leaves the branch, and whoever opens the PR
 * from the issue link is the owner. The head is what vouches (see judgePr).
 */
const isGateRevertPr = (pr) => Boolean(pr.head?.ref?.startsWith(REVERT_PREFIX));

/**
 * Restore rule: does `head` (the commit the gate wrote) undo the push its
 * trailers name, and does the commit on main carry the tree of an ancestor?
 * Holds for merge, squash and rebase: all three put the head's tree on main.
 */
async function restoreProblems(api, head, commit) {
  const restores = trailerBlockOf(head.message, 'Gate-Restores');
  const [, from, to] =
    /^([0-9a-f]{40})\.\.([0-9a-f]{40})$/.exec(trailerBlockOf(head.message, 'Gate-Reverts') || '') ||
    [];
  if (!restores || restores !== from || to !== head.parents?.[0]?.sha || from === to) {
    return [
      'Gate-Restores/Gate-Reverts trailers do not describe the revert of the push it was written on',
    ];
  }
  const target = await api.gitCommit(restores);
  if (target.tree.sha !== commit.tree.sha) {
    return [`tree differs from ${short(restores)} (did main move before the revert merged?)`];
  }
  const rel = await api.compareStatus(restores, commit.sha);
  if (rel !== 'ahead')
    return [`${short(restores)} is not an ancestor of the commit (compare: ${rel})`];
  return [];
}

/** Verdict on one commit of the chain: { sha, kind, pr, problems }. */
async function judgeCommit(api, commit, pushShas, ctx) {
  // The commit→PR association is eventually consistent: right after the merge
  // it can come back empty for a few seconds, or with the PR still lacking
  // merged_at and merge_commit_sha, and a legitimate merge would become a
  // "direct push" with a revert. No usable PR (empty or all filtered out) is
  // retried before concluding. Per commit: judgePush stops at the first
  // rejection, so a long direct push only waits at the top; a rebase-merge with
  // the association late on several commits gets the wait on each.
  const usable = async () =>
    (await api.pullsForCommit(commit.sha)).filter(
      (p) => p.merged_at && p.base?.ref === ctx.branch && pushShas.has(p.merge_commit_sha),
    );
  let pulls = await usable();
  for (let left = PULLS_RETRIES; pulls.length === 0 && left > 0; left--) {
    await new Promise((ok) => setTimeout(ok, ctx.retryMs ?? 10000));
    pulls = await usable();
  }
  const pr = pulls.find((p) => p.merge_commit_sha === commit.sha) || pulls[0];
  if (!pr) {
    return {
      sha: commit.sha,
      kind: 'direct',
      pr: null,
      problems: ['no merged PR (direct push)'],
    };
  }
  // GitHub signs what it writes itself at merge (merge, squash, rebase and the
  // API revert commit). A merge done locally and pushed also marks the PR as
  // merged, with the pushed commit as merge_commit_sha — and can carry code no
  // check ever saw.
  if (commit.committer?.email !== GITHUB_COMMITTER || commit.verification?.verified !== true) {
    return {
      sha: commit.sha,
      kind: 'local',
      pr,
      problems: ['commit was not written by GitHub when merging the PR (local merge pushed?)'],
    };
  }
  const cached = ctx.byPr?.get(pr.number);
  if (cached) return { ...cached, sha: commit.sha };
  const r = await judgePr(api, pr, commit, ctx);
  ctx.byPr?.set(pr.number, r);
  return r;
}

/** Verdict on the PR (once per PR: a rebase-merge puts N commits of the same PR in the push). */
async function judgePr(api, pr, commit, ctx) {
  // The head must be the commit the gate itself wrote: anyone with write access
  // can push to a gate/revert-* branch a commit with the tree of the rejected
  // push. Without it, the PR is judged like any other (and the rejection says why).
  const head = isGateRevertPr(pr) ? await api.gitCommit(pr.head.sha) : null;
  const notGateRevert = head && !isGateRevertCommit(head);
  if (head && !notGateRevert) {
    const restore = await restoreProblems(api, head, commit);
    if (restore.length === 0) return { sha: commit.sha, kind: 'revert', pr, problems: [] };
    // The rule does not hold: judged by its checks. The bot's PR has no
    // pull_request CI unless a person closes and reopens it (which triggers
    // pull_request) before the merge; a dispatched run does not count.
    const checks = await checksAtMerge(
      api,
      pr.head.sha,
      pr.merged_at,
      ctx.requiredChecks,
      pr.head.ref,
    );
    return {
      sha: commit.sha,
      kind: 'revert',
      pr,
      problems: checks.length ? restore.concat(checks) : [],
    };
  }
  // CI that does not fire for docs (paths-ignore) leaves no check to demand.
  if (await onlyExempt(api, pr, ctx.exemptPaths)) {
    return { sha: commit.sha, kind: 'exempt', pr, problems: [] };
  }
  const problems = await checksAtMerge(
    api,
    pr.head.sha,
    pr.merged_at,
    ctx.requiredChecks,
    pr.head.ref,
  );
  if (notGateRevert && problems.length) {
    problems.unshift(
      `PR on ${pr.head.ref} without the revert commit written by the gate: judged as an ordinary PR`,
    );
  }
  return { sha: commit.sha, kind: 'pr', pr, problems };
}

/** Judges the whole push. { violations, results, chain } — empty violations = approved. */
async function judgePush(api, event, ctx) {
  const violations = [];
  if (event.forced) violations.push('force push to the default branch');
  if (event.before === ZERO_SHA) violations.push('creation of the default branch by push');
  // Already rejected (forced, creation): only the top matters (bypass, bot
  // revert), and walking 100 commits that never reach before just burns time.
  const max = violations.length ? 1 : MAX_CHAIN;
  const { commits, closed } = await firstParentChain(api, event.before, event.after, max);
  if (!closed && max === MAX_CHAIN && event.before !== ZERO_SHA) {
    // Also the rebase-merge of a PR with more than MAX_CHAIN commits: reading
    // more would cost two calls per commit against the token's 1,000/h ceiling.
    violations.push(
      `the first-parent chain does not reach ${short(event.before)} within ${MAX_CHAIN} commits ` +
        `(rebase-merge of a PR with more than ${MAX_CHAIN} commits? use squash or a merge commit)`,
    );
  }
  if (commits.length === 0) violations.push('push with no commit to judge (before equals after)');
  const pushShas = new Set(commits.map((c) => c.sha));
  const results = [];
  if (violations.length === 0) {
    const byPr = new Map();
    // Stops at the first rejected commit: it already rejects the whole push,
    // and judging the ones below only burns time and API calls.
    for (const c of commits) {
      const r = await judgeCommit(api, c, pushShas, { ...ctx, byPr });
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

/** Opens the revert PR. { url } or { branch, compare, error } or { error }. */
async function openRevert(api, event, ctx) {
  if (event.before === ZERO_SHA) return { error: 'no previous state to restore' };
  // A force push rewrote history: `before` is no longer an ancestor, and the
  // revert PR would never pass the restore rule. Going back takes force again.
  if (event.forced) {
    return {
      error:
        `force push: restore the history with \`git push --force-with-lease=${ctx.branch}:${event.after} ` +
        `origin ${event.before}:${ctx.branch}\` (an owner act, with bypass)`,
    };
  }
  const head = await api.branchHead(ctx.branch);
  if (head !== event.after) {
    return { error: `${ctx.branch} moved since the push (head ${short(head)}): revert by hand` };
  }
  // The gate's revert can sit off the first-parent chain: a local
  // `git merge --no-ff origin/gate/revert-*` leaves the bot commit as the 2nd
  // parent. Any commit of the push, from any parent, counts; an error here
  // lands in the caller's catch, with no revert.
  const pushed = await api.pushCommits(event.before, event.after);
  if (pushed.some((c) => isGateRevertCommit({ ...c.commit, sha: c.sha }))) {
    return { error: NO_LOOP };
  }
  const previous = await api.gitCommit(event.before);
  const ref = `${REVERT_PREFIX}${event.after.slice(0, 12)}`;
  const message =
    `revert: restore ${ctx.branch} to ${short(event.before)} (provenance gate)\n\n` +
    `The push ${short(event.before)}..${short(event.after)} by @${ctx.actor} failed the gate:\n` +
    ctx.violations.map((v) => `- ${v}`).join('\n') +
    `\n\nRun: ${ctx.runUrl}\n\nGate-Restores: ${event.before}\nGate-Reverts: ${event.before}..${event.after}\n`;
  let commit;
  try {
    commit = await api.createCommit({ message, tree: previous.tree.sha, parents: [event.after] });
    try {
      await api.createRef(ref, commit.sha);
    } catch (err) {
      // Only the 422 of an existing branch (a re-run); a workflow without permission is also 422.
      if (!(err instanceof ApiError && err.status === 422 && /already exists/i.test(err.detail)))
        throw err;
      await api.updateRef(ref, commit.sha);
    }
  } catch (err) {
    if (err instanceof ApiError && /workflow/i.test(err.detail)) {
      return {
        error:
          'the push touches .github/workflows and the GITHUB_TOKEN cannot write that: revert by hand',
      };
    }
    throw err;
  }
  const compare = `${ctx.serverUrl}/${ctx.repo}/compare/${ctx.branch}...${ref}?expand=1`;
  const body =
    `Restores \`${ctx.branch}\` to the tree of ${event.before}, undoing the push ` +
    `${short(event.before)}..${short(event.after)} by @${ctx.actor}, which failed the provenance gate:\n\n` +
    ctx.violations.map((v) => `- ${v}`).join('\n') +
    `\n\nGate run: ${ctx.runUrl}\n\n` +
    'This PR has no CI: a PR opened with the `GITHUB_TOKEN` triggers no workflow. The gate accepts ' +
    'it by the restore rule (tree equal to that of an ancestor of the branch), as long as the branch ' +
    'does not move before the merge. If the push was legitimate, close this PR and record the ' +
    'bypass (docs/provenance-gate.md).';
  try {
    const pr = await api.createPull({
      title: `[gate] Revert the push ${short(event.after)} on ${ctx.branch}`,
      head: ref,
      base: ctx.branch,
      body,
    });
    return { url: pr.html_url };
  } catch (err) {
    if (err instanceof ApiError && err.status === 422) {
      const [open] = await api.openPullsFrom(ctx.repo.split('/')[0], ref);
      if (open) return { url: open.html_url };
    }
    if (err instanceof ApiError && err.status === 403) {
      return {
        branch: ref,
        compare,
        error:
          'GitHub Actions may not open PRs in this repo (Settings → Actions → General → ' +
          '"Allow GitHub Actions to create and approve pull requests"); the revert branch is ready',
      };
    }
    throw err;
  }
}

/**
 * Opens the issue `title` with `label`, or comments on the open one whose title
 * `matches` (current or legacy, see isGateIssue). Returns the URL. `alreadyOpen`
 * (undefined = look it up) spares the listing to a caller that already did it.
 */
async function fileIssue(api, label, color, title, matches, body, alreadyOpen) {
  await api.ensureLabel(label, color);
  const open =
    alreadyOpen !== undefined
      ? alreadyOpen
      : (await api.openIssues(label)).find((i) => matches(i.title) && !i.pull_request);
  if (open) {
    await api.commentIssue(open.number, body);
    return open.html_url;
  }
  return (await api.createIssue({ title, body, labels: [label] })).html_url;
}

const bullets = (items) => (items.length ? items.map((v) => `- ${v}`).join('\n') : '- nothing');

/**
 * Did the Gate-Bypass come from text the PR author controls? A merge commit
 * copies the title, and a squash copies the body and the commit messages:
 * whoever only opens the PR must not get the bypass because the owner clicked
 * merge. Returns "PR #N" or null.
 */
async function bypassFromPr(api, results) {
  // Only a line that STARTS with the trailer becomes a trailer in the message;
  // a quote in the middle of a sentence (the gate's doc, this PR) does not count.
  const has = (text) => /^Gate-Bypass:/m.test(String(text || ''));
  const seen = new Set();
  for (const { pr } of results) {
    if (!pr || seen.has(pr.number)) continue;
    seen.add(pr.number);
    if (has(pr.title) || has(pr.body)) return `PR #${pr.number}`;
    for (const c of await api.pullCommits(pr.number)) {
      if (has(c.commit?.message)) return `PR #${pr.number}`;
    }
  }
  return null;
}

/** The gate. Returns the exit code; `out` receives each line of the report. */
async function runGate({ api, event, actor, config, repo, serverUrl, runUrl, out, retryMs }) {
  const branch = event.repository?.default_branch;
  if (!branch) throw new Error('event without repository.default_branch');
  if (event.ref !== `refs/heads/${branch}`) {
    // On a dispatch the script is the one at the head of the dispatched ref:
    // off the default branch it would judge the default with another branch's script.
    if (event.manual)
      throw new Error(`dispatch on ${event.ref}: run it on the default branch (${branch})`);
    out(`push to ${event.ref}, not to the default branch (${branch}): nothing to judge`);
    return 0;
  }
  if (event.deleted || event.after === ZERO_SHA) {
    out(
      `the default branch ${branch} was DELETED by @${actor}: restore it by hand from ${event.before}`,
    );
    return 1;
  }
  // An event without both SHAs builds an empty chain, and an empty chain has nothing to reject.
  for (const field of ['before', 'after']) {
    if (!/^[0-9a-f]{40}$/.test(String(event[field]))) {
      throw new Error(`event without a usable ${field} (${event[field]})`);
    }
  }
  if (event.manual) {
    // The typed range must be a stretch of the branch's history: `before` on
    // the first-parent chain of the head, and `after` between the two. Any
    // other commit (a merge's 2nd parent, another branch) would judge what did
    // not go in.
    const { commits, closed } = await firstParentChain(
      api,
      event.before,
      event.head,
      HEALTH_MAX_COMMITS,
    );
    if (!closed) {
      throw new Error(
        `inputs.before ${short(event.before)} is not on the first-parent chain of ${branch} ` +
          `up to the head ${short(event.head)} (${HEALTH_MAX_COMMITS} commits)`,
      );
    }
    if (event.after !== event.head && !commits.some((c) => c.sha === event.after)) {
      throw new Error(
        `inputs.after ${short(event.after)} is not between before and the head on the first-parent chain`,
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
  const range = `${short(event.before)}..${short(event.after)}`;
  const { violations, results, chain } = await judgePush(api, event, ctx);

  const top = chain[0];
  const reason = top ? trailerBlockOf(top.message, 'Gate-Bypass') : null;
  // The bypass belongs to the owner who WROTE the top commit, not just to who
  // pushes or dispatches: an owner's dispatch over someone else's commit with
  // the trailer does not count.
  let refusal = null;
  if (reason && event.manual) {
    // On a dispatch the commit "author" is only the email whoever wrote it put
    // there, unverified: the owner re-judging someone else's commit would become a bypass.
    refusal = 'bypass does not apply to workflow_dispatch; push a commit with the trailer';
  } else if (reason && !config.owners.includes(actor)) {
    refusal = `@${actor} is not in owners`;
  } else if (
    reason &&
    !results.some((r) => r.sha === top.sha && r.pr) &&
    (top.parents?.length > 1 || top.committer?.email === GITHUB_COMMITTER)
  ) {
    // Without the top's PR judged (empty association, force push, creation),
    // bypassFromPr has no PR content to check. A PR merge (more than one
    // parent) or a commit written by GitHub (a UI merge, which copies the PR
    // title into the message) can carry the trailer from whoever only opened
    // the PR: here the bypass only counts on a commit the owner created and pushed.
    refusal =
      `commit ${short(top.sha)} is a PR merge or was written by GitHub, with no associated PR ` +
      'to check where the trailer came from';
  } else if (reason) {
    // Merge commit from the UI: the author is whoever merged. Squash and
    // rebase: the author is the PR's, and whoever wrote the message is whoever
    // merged (merged_by), if GitHub wrote the commit.
    let author = await api.commitAuthorLogin(top.sha);
    const ofPr = results.find((r) => r.sha === top.sha && r.pr && r.kind !== 'local');
    if (!config.owners.includes(author) && ofPr) {
      author = (await api.getPull(ofPr.pr.number)).merged_by?.login ?? author;
    }
    if (!config.owners.includes(author)) {
      refusal = `commit ${short(top.sha)} is by @${author ?? '?'}, not by an owner`;
    } else {
      const pr = await bypassFromPr(api, results);
      if (pr) refusal = `it came from the content of ${pr}`;
    }
  }
  // A valid bypass on a push that would pass without it has nothing to ignore:
  // no bypass issue (the post-incident would be about nothing), it goes on as
  // an approval.
  if (reason && !refusal && violations.length === 0) {
    out(`owner Gate-Bypass has no effect: the push passes without it (${reason})`);
  } else if (reason && !refusal) {
    const url = await fileIssue(
      api,
      LABEL_BYPASS,
      'd93f0b',
      ISSUE_TITLES.bypass(branch, event.after),
      (t) => isGateIssue('bypass', t, branch, event.after),
      `@${actor} used the emergency bypass on the push ${range}.\n\n` +
        `**Reason:** ${reason}\n\n**What the gate would have said:**\n${bullets(violations)}\n\n` +
        `Run: ${runUrl}\n\nClose this issue once the post-incident note is recorded.`,
    );
    out(`owner BYPASS (@${actor}): ${reason}`);
    out(`the gate would have said:\n${bullets(violations)}`);
    out(`audit: ${url}`);
    return 0;
  }
  // Refused, the trailer is worth nothing: it neither approves nor rejects a
  // push that would pass. The warning stays in the run and, if the push is
  // rejected, in the issue.
  const warning = refusal ? `Gate-Bypass trailer ignored: ${refusal}` : null;
  if (warning) out(`warning: ${warning}`);

  if (violations.length === 0) {
    const howItPassed = {
      revert: 'gate revert, tree restored',
      exempt: 'only CI-exempt paths',
      pr: 'green on the head before the merge',
    };
    const prs = new Set(results.map((r) => `#${r.pr.number} (${howItPassed[r.kind]})`));
    out(`approved: ${range} came from ${[...prs].join(', ')}`);
    return 0;
  }

  out(`REJECTED: ${range} pushed by @${actor}\n${bullets(violations)}`);
  // A gate revert in the push: through its PR, or the bot commit pushed
  // directly (cherry-pick). Reverting it again would restore the push it undid.
  const fromGate = results.some((r) => r.kind === 'revert') || chain.some(isGateRevertCommit);
  let revert;
  if (fromGate) {
    revert = { error: NO_LOOP };
  } else if (event.manual) {
    revert = {
      error:
        'judged by workflow_dispatch: no automatic revert, the range may hold legitimate merges ' +
        'after the orphaned push; revert only that push by hand',
    };
  } else {
    try {
      revert = await openRevert(api, event, { ...ctx, violations });
    } catch (err) {
      revert = { error: `failed to open the revert: ${err.message}` };
    }
  }
  const revertLine = revert.url
    ? `Revert PR: ${revert.url}`
    : `No revert PR: ${revert.error}${revert.compare ? `\nOpen it from the link: ${revert.compare}` : ''}`;
  out(revertLine);
  try {
    const url = await fileIssue(
      api,
      LABEL_FAIL,
      'b60205',
      ISSUE_TITLES.fail(branch, event.after),
      (t) => isGateIssue('fail', t, branch, event.after),
      `The push ${range} by @${actor} to \`${branch}\` did not come from a merged PR with green checks:\n\n` +
        `${bullets(violations)}\n\n${warning ? `Warning: ${warning}.\n\n` : ''}${revertLine}\n\nRun: ${runUrl}\n\n` +
        'Legitimate emergency push: the owner records the bypass (a `Gate-Bypass: <reason>` trailer on ' +
        'a commit at the top) and closes the revert. See docs/provenance-gate.md.',
    );
    out(`issue: ${url}`);
  } catch (err) {
    out(`could not open the issue: ${err.message}`);
  }
  return 1;
}

/** Positive integer from env[name], or the default; invalid throws (NaN would mute the check). */
function intOf(env, name) {
  const raw = String(env[name] ?? '').trim();
  if (raw === '') return DEFAULTS[name];
  if (!/^\d+$/.test(raw) || Number(raw) === 0) {
    throw new Error(`${name}="${env[name]}" is not a positive integer (e.g. ${DEFAULTS[name]})`);
  }
  return Number(raw);
}

/** The gate's health problems (empty = healthy). */
async function healthProblems({ api, config, branch, now, limits }) {
  const problems = [];
  let wf;
  try {
    wf = await api.workflow(config.gateWorkflow);
  } catch (err) {
    // Workflow deleted (or renamed without the config): that is the alarm, not an error.
    if (!(err instanceof ApiError && err.status === 404)) throw err;
    return [
      `the gate workflow (${config.gateWorkflow}) is missing from the repo: the gate does not run`,
    ];
  }
  if (wf.state !== 'active') problems.push(`the workflow ${config.gateWorkflow} is ${wf.state}`);
  const installed = timeOf(wf.created_at, 'gate workflow');
  const floor = Math.max(now - limits.lookbackDays * 86400000, installed);
  const since = new Date(floor - 86400000).toISOString().slice(0, 10);

  // The head BEFORE the runs: a push that lands between the two reads must not
  // show up as a head without a run (its run was born after the listing).
  const head = await api.branchHead(branch);
  const { chain, truncatedAt } = await firstParentWindow(api, branch, head, floor, installed);

  // Per SHA: the verdict is that of the most recent PUSH run (a later dispatch
  // on the same head does not erase a rejected push); a dispatch only judges a
  // SHA with no push. Every run, of any event, counts for range coverage.
  const verdict = new Map();
  const starts = new Map();
  // Floor for the rejection issues: the issue is born during the run, so it is
  // no older than the oldest run the health check will look at (those from
  // `created>=` and those found by SHA, from before the window).
  let issuesFloor = floor - 86400000;
  const record = (run) => {
    if (run.event !== 'push' && run.event !== 'workflow_dispatch') return;
    issuesFloor = Math.min(issuesFloor, timeOf(run.created_at, run.html_url));
    // The range comes from the run-name; its `after` is the judged SHA (a
    // dispatch with an explicit `after` runs on the head, but judges another commit).
    const [, before, after = run.head_sha] =
      /^gate ([0-9a-f]{40})\.\.([0-9a-f]{40})$/.exec(run.display_title || '') || [];
    const current = verdict.get(after);
    const better =
      !current ||
      (run.event === 'push' && current.event !== 'push') ||
      (run.event === current.event && run.id > current.id);
    if (better) verdict.set(after, run);
    const judged = run.event === 'workflow_dispatch' && run.conclusion === 'success';
    starts.set(after, [...(starts.get(after) || []), { before, judged, run }]);
  };
  for (const run of await api.workflowRuns(config.gateWorkflow, branch, since)) record(run);
  // A local commit dated before the window (an owner bypass, an old direct
  // push) is still walked, but its run fell outside `created>=`: look it up by SHA.
  for (const c of chain) {
    if (c.date < floor && !verdict.has(c.sha)) {
      for (const run of await api.gateRunsFor(config.gateWorkflow, c.sha)) record(run);
    }
  }
  // A green dispatch with `after` = the SHA: it re-judged the commit.
  const greenDispatch = new Set(
    [...starts].filter(([, l]) => l.some((x) => x.judged)).map(([after]) => after),
  );
  // A "handled" rejection is one that left an issue: a run that exited 2 (API
  // down, a failed download) is also a failure, but with no verdict or revert.
  let failTitles = null;
  const rejectionRecorded = async (sha) => {
    // Only the issue the gate itself opened: with the right title, anyone with
    // issue access would silence the alarm of a run that exited 2.
    failTitles ??= (await api.allIssues(LABEL_FAIL, new Date(issuesFloor).toISOString()))
      .filter((i) => i.user?.login === BOT_LOGIN)
      .map((i) => i.title);
    return failTitles.some((t) => isGateIssue('fail', t, branch, sha));
  };
  // Creating the branch with an owner bypass: the script approved and opened
  // the bypass issue, but the workflow paints the run red, because the script
  // was the push's own and does not decide the colour. Only on that run, and
  // only with the issue opened by the bot, does the failure count as green.
  let bypassTitles = null;
  const creationBypass = async (run, sha) => {
    if (run.status !== 'completed' || run.conclusion !== 'failure') return false;
    if (!String(run.display_title || '').startsWith(`gate ${ZERO_SHA}..`)) return false;
    bypassTitles ??= (await api.allIssues(LABEL_BYPASS, new Date(issuesFloor).toISOString()))
      .filter((i) => i.user?.login === BOT_LOGIN)
      .map((i) => i.title);
    return bypassTitles.some((t) => isGateIssue('bypass', t, branch, sha));
  };

  const onChain = new Set(chain.map((c) => c.sha));

  // A `before` only opens coverage if it is on the first-parent chain (or
  // before the window, when it covers to the end of it). The `before` of a
  // force push is the rewritten head, which the walk never reaches: leaving it
  // pending would cover every commit below it to the end of the window.
  const dateOf = new Map();
  const beforeWindow = async (sha) => {
    if (!dateOf.has(sha)) {
      dateOf.set(sha, timeOf((await api.gitCommit(sha)).committer?.date, `commit ${short(sha)}`));
    }
    return dateOf.get(sha) < floor;
  };
  // And only a run WITH a verdict covers the range: green, rejected with an
  // issue, or still running (a stuck queue raises its own alarm). A run that
  // exited 2, was cancelled or hit startup_failure did not judge the commits
  // below, and silencing them would be the very silence the health check
  // exists to break.
  const hasVerdict = async (run, after) =>
    run.status !== 'completed' ||
    run.conclusion === 'success' ||
    (run.conclusion === 'failure' && (await rejectionRecorded(after)));
  const valid = new Map();
  for (const [after, items] of starts) {
    const ok = [];
    for (const item of items) {
      if (!item.before || item.before === ZERO_SHA) continue;
      if (!(await hasVerdict(item.run, after))) continue;
      if (onChain.has(item.before) || (await beforeWindow(item.before))) ok.push(item);
    }
    valid.set(after, ok);
  }

  // Open ranges: each pending `before` not yet reached on the walk down. A set,
  // not a single value: an inner run with a short range must not shrink the
  // coverage of a dispatch that reaches further back.
  const pending = new Map(); // before -> does some GREEN dispatch cover down to it?
  for (const c of chain) {
    const sha = c.sha;
    pending.delete(sha);
    const covered = pending.size > 0;
    // A run that exited 2 without judging and whose re-run does not help (e.g.
    // that commit's YAML lacking the permission): a green dispatch covering
    // the commit judged it.
    const rejudged = greenDispatch.has(sha) || [...pending.values()].some(Boolean);
    const run = verdict.get(sha);
    const green =
      run?.status === 'completed' &&
      (run.conclusion === 'success' || (await creationBypass(run, sha)));
    if (run && !green) {
      // A rejection with an issue is a verdict: it leaves the alarm off the
      // head, and no dispatch erases it. Everything else (exited 2, cancelled,
      // startup_failure, stuck in the queue) is a missing verdict, which a
      // green dispatch supplies.
      const recorded =
        run.status === 'completed' &&
        run.conclusion === 'failure' &&
        (await rejectionRecorded(sha));
      // Age of the ATTEMPT: a re-run of an old run has not been queued for days.
      const started = run.run_started_at || run.created_at;
      const ageMin = (now - timeOf(started, run.html_url)) / 60000;
      if (recorded) {
        if (sha === head) {
          problems.push(
            `the head of ${branch} (${short(sha)}) is rejected by the gate: ${run.html_url}`,
          );
        }
      } else if (rejudged) {
        // judged again by a green dispatch
      } else if (run.status !== 'completed') {
        if (ageMin > limits.queuedMaxMin) {
          problems.push(
            `gate run on ${short(sha)} has been ${run.status} for ${Math.floor(ageMin)} min: ${run.html_url}`,
          );
        }
      } else if (run.conclusion === 'failure') {
        problems.push(
          `gate run on ${short(sha)} failed with no recorded rejection (gate error?): ${run.html_url}`,
        );
      } else {
        problems.push(
          `gate run on ${short(sha)} ended ${run.conclusion}, with no verdict: ${run.html_url}`,
        );
      }
    } else if (!run && !covered && (now - c.date) / 60000 > limits.graceMin) {
      problems.push(`the gate did not run for ${short(sha)} (${c.title})`);
    }
    for (const { before, judged } of valid.get(sha) || []) {
      pending.set(before, pending.get(before) || judged);
    }
  }
  if (truncatedAt) {
    problems.push(
      `more than ${HEALTH_MAX_COMMITS} commits in the window: the health check stopped at ` +
        `${short(truncatedAt)} without auditing the rest`,
    );
  }
  return problems;
}

/**
 * First parents of `head` inside the window (the head always goes in). The
 * `/commits?since=` listing brings the date and parents of up to 300 commits in
 * 3 calls; whatever it does not bring (a parent outside `since`, a later page)
 * is fetched one by one.
 * { chain: [{ sha, date, title }], truncatedAt: sha where it stopped, or null }.
 */
async function firstParentWindow(api, branch, head, floor, installed) {
  const since = new Date(floor - 86400000).toISOString();
  const bySha = new Map();
  for (const c of await api.commitsSince(branch, since, 3)) bySha.set(c.sha, c);
  const chain = [];
  let sha = head;
  while (sha) {
    if (chain.length >= HEALTH_MAX_COMMITS) return { chain, truncatedAt: sha };
    const listed = bySha.get(sha);
    const c = listed
      ? {
          parents: listed.parents,
          committer: listed.commit?.committer,
          message: listed.commit?.message,
        }
      : await api.gitCommit(sha);
    const date = timeOf(c.committer?.date, `commit ${short(sha)}`);
    // A local commit's date is whatever its author wants (GIT_COMMITTER_DATE,
    // rebase). Only stops on a date GitHub wrote (a UI/API merge) or one before
    // the gate was installed: a commit pushed with an old date does not end the
    // walk and hide the ones below.
    const byGitHub = c.committer?.email === GITHUB_COMMITTER;
    if (chain.length > 0 && date < floor && (byGitHub || date < installed)) break;
    chain.push({
      sha,
      date,
      title: String(c.message || '')
        .split('\n')[0]
        .slice(0, 70),
    });
    sha = c.parents?.[0]?.sha;
  }
  return { chain, truncatedAt: null };
}

/** The health check. Returns the exit code. */
async function runHealth({ api, config, branch, now, limits, out }) {
  const problems = await healthProblems({ api, config, branch, now, limits });
  const open = (await api.openIssues(LABEL_HEALTH)).find(
    (i) => isGateIssue('health', i.title) && !i.pull_request,
  );
  if (problems.length === 0) {
    out(
      `gate healthy: every push to ${branch} in the last ${limits.lookbackDays} days has a verdict`,
    );
    if (open) {
      await api.commentIssue(open.number, 'The health check is green again; closing.');
      await api.closeIssue(open.number);
      out(`issue ${open.html_url} closed`);
    }
    return 0;
  }
  out(`Provenance gate ALARM:\n${bullets(problems)}`);
  // Every 6 h the same alarm would become the same comment: only comment when
  // the list changed since the health check's last text (its comment, or the issue).
  if (open) {
    const ours = (await api.issueComments(open.number)).filter((c) => c.user?.login === BOT_LOGIN);
    const last = ours.length ? ours[ours.length - 1].body : open.body;
    if (String(last ?? '').split('\n\n')[0] === bullets(problems)) {
      out(`issue ${open.html_url} already lists these problems: no new comment`);
      return 1;
    }
  }
  const url = await fileIssue(
    api,
    LABEL_HEALTH,
    'fbca04',
    ISSUE_TITLES.health(),
    (t) => isGateIssue('health', t),
    `${bullets(problems)}\n\nWithout the gate, a direct push to \`${branch}\` goes through silently. ` +
      'Run stuck in the queue (the gate runs on ubuntu-latest): githubstatus.com and the Actions ' +
      'minutes quota. Workflow disabled: re-enable it under Actions. Commit without a run: run the ' +
      'gate by workflow_dispatch on the default branch, with `before` = the commit before the push ' +
      'that was left without a verdict.',
    open ?? null,
  );
  out(`issue: ${url}`);
  return 1;
}

/**
 * The event to judge. Push: the payload. workflow_dispatch (judging a push that
 * was left without a run): the range `inputs.before`..`inputs.after` (empty =
 * the head of the dispatched branch, which must be the default; runGate checks
 * the chain), with no forced flag — a chain that does not close at before is
 * rejected just the same. No automatic revert: the range may carry legitimate
 * merges after the orphaned push, and restoring `before` would undo them.
 */
function gateEvent(env) {
  const payload = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch') return payload;
  // No trim: the run-name interpolates the raw input, and the health check
  // reads the range from it with a strict 40 hex. A stray space would judge
  // correctly and cover nothing.
  const before = String(payload.inputs?.before ?? '');
  const after = String(payload.inputs?.after ?? '') || env.GITHUB_SHA;
  if (!/^[0-9a-f]{40}$/.test(String(env.GITHUB_SHA))) {
    throw new Error(`GITHUB_SHA="${env.GITHUB_SHA}" is not a full SHA`);
  }
  for (const [name, v] of [
    ['before', before],
    ['after', after],
  ]) {
    if (!/^[0-9a-f]{40}$/.test(v))
      throw new Error(`inputs.${name}="${v}" is not a full 40-hex SHA`);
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
  if (!token || !repo) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required');
  // The config comes from the same tree as the script: the gate runs the one from `before`
  // (see the workflow).
  const configFile =
    env.PROVENANCE_GATE_CONFIG || path.resolve(__dirname, '../.github/provenance-gate.json');
  const config = loadConfig(configFile);
  const api = createApi({ token, repo, apiUrl: env.GITHUB_API_URL || undefined, fetchImpl });
  const serverUrl = env.GITHUB_SERVER_URL || 'https://github.com';

  if (mode === 'gate') {
    const event = gateEvent(env);
    const runUrl = `${serverUrl}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;
    // Wait between attempts of the commit→PR association; the proof sets it to zero.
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
  throw new Error(`unknown mode "${mode}": use gate or health`);
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`the gate could not judge (failing closed): ${err.message}`);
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
