#!/usr/bin/env node
// The release gate's version, run and job rules, with no dependencies.
// labschat-image's gate runs it from the tagged checkout; the pre-push tag
// check (scripts/precheck.sh) runs the copy from the tagged commit; the local
// rehearsal (scripts/release-rehearsal.sh) runs it from the tree. One file, so
// neither can approve a tag the gate refuses.
//
//   version <tag> [<dir>]
//                      the three manifests under <dir> (default .) carry one
//                      version — a partial bump is refused on any tag — and a
//                      release tag is v<version> or v<version>-<pre>; a lab
//                      tag (homolog-*) owes no version match.
//   lab-branch <tag>   the names from `commits/<sha>/branches-where-head` on
//                      stdin, one per line; prints the one merge/upstream-<x>
//                      the commit heads, or fails unless there is exactly one
//                      — the gate's rule for a lab tag.
//   runs <sha> <tag> [<lab-branch>]
//                      the `actions/runs?head_sha=<sha>&per_page=100` page on
//                      stdin; prints the labschat-ci push runs the gate would
//                      read, one id per line, or fails: page shorter than
//                      total_count, none found, one still running, cancelled,
//                      not green. A release (v*) reads `main`; a lab tag
//                      (homolog-*) reads exactly the branch `lab-branch` gave.
//   verdict <run-id>   that run's `jobs?per_page=100` page on stdin;
//                      REQUIRED_JOBS and GATED_PATTERN in env. Page not
//                      shorter than total_count, required jobs present, none
//                      skipped, all success. GATE_TAG in env (optional) picks
//                      the skipped-suite advice; it is env, not an argument,
//                      because the pre-push runs the tagged commit's copy of
//                      this file, and an older copy rejects extra arguments.
//
// The gate waits for runs in its own bash loop (a pre-push must not wait) and
// then hands the final page to `runs`, so the selection exists once.

const fs = require('fs');
const path = require('path');

const CI_PATH = '.github/workflows/labschat-ci.yml';

/** `^Tests |^Build ` -> ['Tests ', 'Build ']; anything richer is refused. */
function parsePattern(pattern) {
  const parts = typeof pattern === 'string' ? pattern.split('|') : [];
  if (parts.length === 0 || !parts.every((p) => /^\^[A-Za-z0-9 _:-]+$/.test(p))) {
    throw new Error(
      `GATED_PATTERN must be \`^Literal \` alternatives joined by \`|\` (letters, digits, space, _:-); got ${JSON.stringify(pattern)}`,
    );
  }
  return parts.map((p) => p.slice(1));
}

const gatedBy = (prefixes) => (name) => prefixes.some((p) => name.startsWith(p));

const listOf = (text) =>
  String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

const LAB_BRANCH = /^merge\/upstream-[^/]+$/;

/** `{ branch }` or `{ error }`: the single integration branch a lab tag's commit heads. */
function labBranchOf(names, tag) {
  const heads = names.filter((n) => LAB_BRANCH.test(n));
  if (heads.length !== 1) {
    const which = heads.length ? ` (${heads.join(', ')})` : '';
    return {
      error: `${tag} must name the head of exactly one merge/upstream-* branch; found ${heads.length}${which}.`,
    };
  }
  return { branch: heads[0] };
}

/** The branch a tag's suite must have run on. */
function branchFor(tag, labBranch) {
  if (/^v[0-9]/.test(tag)) {
    return 'main';
  }
  if (tag.startsWith('homolog-')) {
    if (!LAB_BRANCH.test(labBranch ?? '')) {
      throw new Error(
        `lab tag "${tag}" needs the merge/upstream-* branch its commit heads (see lab-branch)`,
      );
    }
    return labBranch;
  }
  throw new Error(`tag "${tag}" is neither a release (v*) nor a lab tag (homolog-*)`);
}

/** `{ ids }` or `{ error }` for one read of the runs page. */
function selectRuns(page, sha, tag, labBranch) {
  const all = page?.workflow_runs;
  if (!Array.isArray(all) || typeof page.total_count !== 'number') {
    return { error: `the runs API answered without workflow_runs/total_count for ${sha}` };
  }
  if (all.length < page.total_count) {
    return {
      error: `the runs API reports ${page.total_count} runs for ${sha} and returned ${all.length}; cannot see every run`,
    };
  }
  const branch = branchFor(tag, labBranch);
  const runs = all.filter(
    (r) => r.path === CI_PATH && r.event === 'push' && r.head_branch === branch,
  );
  if (runs.length === 0) {
    return {
      error: `no labschat-ci push run on ${branch} for ${sha} — the image gate would refuse it`,
    };
  }
  if (runs.some((r) => r.conclusion === null || r.conclusion === undefined)) {
    return { error: `labschat-ci is still running on ${sha}; push the tag after it finishes` };
  }
  if (runs.some((r) => r.conclusion === 'cancelled')) {
    return {
      error: 'labschat-ci was CANCELLED on this commit, not failed. Re-run it, then retry the tag.',
    };
  }
  if (runs.some((r) => r.conclusion !== 'success')) {
    return {
      error:
        'labschat-ci is not green on this commit. A tag may only build code the suite has passed.',
    };
  }
  return { ids: runs.map((r) => r.id) };
}

// Why suites were skipped depends on where the run was. On main (a v* tag),
// labschat-ci lights both path filters while the version is untagged, so a
// skip there comes from the release window. On merge/upstream-* (homolog-*)
// the suite is always in scope and the paths filter is the only cause.
const PATHS_ADVICE =
  "labschat-ci's paths filter skips the suites when the commit does not touch the paths that run them (api/, client/, packages/, root package.json): land a commit that touches one, and tag that.";
const WINDOW_ADVICE =
  'On main the heavy suites run only while the root package.json version has no v<version> tag on origin (or the tag names that very commit). While this refused tag stays on origin, any fix runs light too. Delete the remote tag first; then push the fix, or, if the fix is already on main, use "Re-run all jobs" on its labschat-ci run (with the version untagged it runs full); push the tag only after that run is green. Moving the tag before the re-run fires this gate against the light run. Do not bump just to get a full run.';

function skippedAdvice(tag) {
  if (/^v[0-9]/.test(tag ?? '')) {
    return WINDOW_ADVICE;
  }
  if (String(tag ?? '').startsWith('homolog-')) {
    return PATHS_ADVICE;
  }
  return `${PATHS_ADVICE} For a release tag (v*) on main: ${WINDOW_ADVICE}`;
}

/**
 * Gate rule for one run. Order matters: a skipped matrix (the paths filter, say)
 * comes back as ONE job with the raw `matrix.*` name and no legs, so checking
 * missing first would call a skipped suite "missing".
 */
function verdictOf(jobs, required, prefixes, tag) {
  if (required.length === 0) {
    return { error: 'REQUIRED_JOBS is empty — refusing to gate on nothing.' };
  }
  const gated = gatedBy(prefixes);
  const held = jobs.filter((j) => required.includes(j.name) || gated(j.name));
  const skipped = held.filter((j) => j.conclusion === 'skipped').map((j) => j.name);
  const bad = held
    .filter((j) => j.conclusion !== 'success' && j.conclusion !== 'skipped')
    .map((j) => `${j.name} (${j.conclusion ?? 'unfinished'})`);
  const missing = required.filter((n) => !jobs.some((j) => j.name === n));
  if (skipped.length) {
    return {
      error: `test/build job(s) skipped: ${skipped.join(', ')}. A tag requires the FULL suite on this SHA (skipped=0). ${skippedAdvice(tag)}`,
    };
  }
  if (bad.length) {
    return {
      error: `test/build job(s) not green: ${bad.join(', ')}. A tag requires the FULL suite on this SHA.`,
    };
  }
  if (missing.length) {
    return {
      error: `missing required job(s): ${missing.join(', ')}. A tag requires the FULL suite on this SHA; if labschat-ci renamed them, update REQUIRED_JOBS.`,
    };
  }
  return {
    ok: `${required.length} required job(s) present; ${held.length} test/build job(s) checked, all success, 0 skipped`,
  };
}

/** `{ jobs }` or `{ error }`: a jobs page that may be read whole. */
function jobsOfPage(page, rid) {
  const jobs = page?.jobs;
  if (!Array.isArray(jobs) || typeof page.total_count !== 'number') {
    return { error: `run ${rid}: the jobs response has no jobs/total_count` };
  }
  if (jobs.length < page.total_count) {
    return {
      error: `run ${rid}: the jobs API reports ${page.total_count} jobs and returned ${jobs.length}; cannot see every job`,
    };
  }
  return { jobs };
}

/** `{ ok }` or `{ error }`: the tag names the version the three manifests carry. */
function versionOf(tag, versions) {
  const { root, api, client } = versions;
  for (const [m, v] of [
    ['api', api],
    ['client', client],
  ]) {
    if (v !== root) {
      return { error: `${m}/package.json is ${v} but the root is ${root}; the bump is partial.` };
    }
  }
  if (tag.startsWith('homolog-')) {
    return { ok: `lab tag ${tag} on fork payload ${root}; no version match owed` };
  }
  if (tag === `v${root}` || tag.startsWith(`v${root}-`)) {
    return { ok: `tag ${tag} names the fork payload ${root}` };
  }
  return {
    error: `tag ${tag} is not a fork release tag: expected v${root} (or v${root}-prerelease on this tree). Upstream base tags never name the fork payload.`,
  };
}

const stdinJson = () => JSON.parse(fs.readFileSync(0, 'utf8'));

function main([mode, ...args]) {
  if (mode === 'lab-branch' && args.length === 1) {
    const r = labBranchOf(listOf(fs.readFileSync(0, 'utf8')), args[0]);
    if (r.error) {
      console.error(`::error::${r.error}`);
      return 1;
    }
    console.log(r.branch);
    return 0;
  }
  if (mode === 'runs' && (args.length === 2 || args.length === 3)) {
    const [sha, tag, labBranch] = args;
    const r = selectRuns(stdinJson(), sha, tag, labBranch);
    if (r.error) {
      console.error(`::error::${r.error}`);
      return 1;
    }
    console.log(r.ids.join('\n'));
    return 0;
  }
  if (mode === 'version' && (args.length === 1 || args.length === 2)) {
    const [tag, dir = '.'] = args;
    const read = (m) =>
      JSON.parse(fs.readFileSync(path.join(dir, m, 'package.json'), 'utf8')).version;
    const v = versionOf(tag, { root: read(''), api: read('api'), client: read('client') });
    if (v.error) {
      console.log(`::error::${v.error}`);
      return 1;
    }
    console.log(v.ok);
    return 0;
  }
  if (mode === 'verdict' && args.length === 1) {
    const [rid] = args;
    const page = jobsOfPage(stdinJson(), rid);
    if (page.error) {
      console.log(`::error::${page.error}`);
      return 1;
    }
    const jobs = page.jobs;
    const v = verdictOf(
      jobs,
      listOf(process.env.REQUIRED_JOBS),
      parsePattern(process.env.GATED_PATTERN),
      process.env.GATE_TAG,
    );
    if (v.error) {
      console.log(`::error::run ${rid}: ${v.error}`);
      return 1;
    }
    console.log(`run ${rid}: ${v.ok}`);
    return 0;
  }
  throw new Error(
    'usage: version <tag> [<dir>] | lab-branch <tag> | runs <sha> <tag> [<lab-branch>] | verdict <run-id>',
  );
}

if (require.main === module) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.log(`::error::image-gate-verdict: ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  parsePattern,
  gatedBy,
  listOf,
  versionOf,
  labBranchOf,
  selectRuns,
  jobsOfPage,
  verdictOf,
};
