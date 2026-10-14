#!/usr/bin/env node
// The release gate's run and job rules, with no dependencies: labschat-image's
// gate runs this on the runner's own node, without `npm ci`, and the pre-push
// tag check (scripts/precheck.sh) runs the copy from the tagged commit. One
// file, so the hook cannot approve a tag the gate refuses.
//
//   runs <sha> <tag>   the `actions/runs?head_sha=<sha>&per_page=100` page on
//                      stdin; prints the labschat-ci push runs the gate would
//                      read, one id per line, or fails: page shorter than
//                      total_count, none found, one still running, cancelled,
//                      not green. A release (v*) reads `main`; a lab tag
//                      (homolog-*) reads `merge/upstream-<one segment>`.
//   verdict <run-id>   that run's jobs page on stdin; REQUIRED_JOBS and
//                      GATED_PATTERN in env. Required jobs present, none
//                      skipped, all success.
//
// The gate itself still selects runs in its own polling loop (it waits for
// runs to appear and finish, which a pre-push must not); `runs` reproduces its
// filter and final verdict for a single read.

const fs = require('fs');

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

/** The branch a tag's suite must have run on, as a predicate. */
function branchFor(tag) {
  if (/^v[0-9]/.test(tag)) {
    return { label: 'main', ok: (b) => b === 'main' };
  }
  if (tag.startsWith('homolog-')) {
    return { label: 'merge/upstream-*', ok: (b) => /^merge\/upstream-[^/]+$/.test(b ?? '') };
  }
  throw new Error(`tag "${tag}" is neither a release (v*) nor a lab tag (homolog-*)`);
}

/** `{ ids }` or `{ error }` for one read of the runs page. */
function selectRuns(page, sha, tag) {
  const all = page?.workflow_runs;
  if (!Array.isArray(all) || typeof page.total_count !== 'number') {
    return { error: `the runs API answered without workflow_runs/total_count for ${sha}` };
  }
  if (all.length < page.total_count) {
    return {
      error: `the runs API reports ${page.total_count} runs for ${sha} and returned ${all.length}; cannot see every run`,
    };
  }
  const branch = branchFor(tag);
  const runs = all.filter(
    (r) => r.path === CI_PATH && r.event === 'push' && branch.ok(r.head_branch),
  );
  if (runs.length === 0) {
    return {
      error: `no labschat-ci push run on ${branch.label} for ${sha} — the image gate would refuse it`,
    };
  }
  if (runs.some((r) => r.conclusion === null || r.conclusion === undefined)) {
    return { error: `labschat-ci is still running on ${sha}; push the tag after it finishes` };
  }
  if (runs.some((r) => r.conclusion === 'cancelled')) {
    return {
      error: 'labschat-ci was CANCELLED on this commit, not failed. Re-run it, then push the tag.',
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

/**
 * Gate rule for one run. Order matters: a matrix skipped by the paths filter
 * comes back as ONE job with the raw `matrix.*` name and no legs, so checking
 * missing first would call a skipped suite "missing".
 */
function verdictOf(jobs, required, prefixes) {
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
      error: `suite(s) skipped by the paths filter: ${skipped.join(', ')}. The release commit must touch the paths that run them (api/, client/, packages/) — a tag requires the FULL suite on this SHA (skipped=0).`,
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

const stdinJson = () => JSON.parse(fs.readFileSync(0, 'utf8'));

function main([mode, ...args]) {
  if (mode === 'runs' && args.length === 2) {
    const [sha, tag] = args;
    const r = selectRuns(stdinJson(), sha, tag);
    if (r.error) {
      console.error(`::error::${r.error}`);
      return 1;
    }
    console.log(r.ids.join('\n'));
    return 0;
  }
  if (mode === 'verdict' && args.length === 1) {
    const [rid] = args;
    const jobs = stdinJson()?.jobs;
    if (!Array.isArray(jobs)) {
      throw new Error(`run ${rid}: the jobs response has no \`jobs\` list`);
    }
    const v = verdictOf(
      jobs,
      listOf(process.env.REQUIRED_JOBS),
      parsePattern(process.env.GATED_PATTERN),
    );
    if (v.error) {
      console.log(`::error::run ${rid}: ${v.error}`);
      return 1;
    }
    console.log(`run ${rid}: ${v.ok}`);
    return 0;
  }
  throw new Error('usage: runs <sha> <tag> | verdict <run-id>  (JSON on stdin)');
}

if (require.main === module) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.log(`::error::image-gate-verdict: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { parsePattern, gatedBy, listOf, selectRuns, verdictOf };
