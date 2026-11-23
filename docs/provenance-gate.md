# Provenance gate for the default branch

Kanban card 322, from the decision in kanban card 213 (2026-10-27, option b):
the org stays on the free plan and "merge only with green checks" is enforced by
CI. **On the free plan nothing blocks a direct push when it happens** — a
private repo has neither branch protection nor rulesets. The gate detects and
corrects afterwards, within one run.

Same design, byte-identical files, in `labschat`, `labschat-dashboard`,
`dashboard` and `labschat-ansible`:

| File | Role |
|---|---|
| `scripts/provenance-gate.cjs` | gate and health check (plain Node, GitHub API only) |
| `scripts/provenance-gate.selftest.cjs` | the proof: a fake GitHub in memory |
| `.github/workflows/[labschat-]provenance-gate.yml` | gate, on a push to the default branch, self-hosted runner (label `labschat`) |
| `.github/workflows/[labschat-]provenance-gate-health.yml` | health check (self-hosted cron) and the proof on PRs |
| `.github/provenance-gate.json` | **what changes per repo**: owners, required checks, exempt paths, workflow name |

In the `labschat` fork the workflows carry the `labschat-` prefix, which its
neutered-workflow guard requires; in the other repos they do not. The content is
the same.

## The process

1. Every change to the default branch goes in through a **PR**.
2. Merge **only with green checks on the PR head**. Wait for CI to finish
   before clicking merge: a check still running or queued at the moment of the
   merge is rejected, even if it turns green later — including one from a run
   that is not in `requiredChecks`.
3. A direct push, a merge with a red or pending check, and a force push are an
   **incident**: the gate rejects, opens the revert PR and the
   `provenance-gate` issue.
4. Owner emergency: a recorded bypass (below), never silence.

## What the gate requires

For each commit on the first-parent chain of the push (`after` down to
`before`):

- a PR **merged** into the default branch whose `merge_commit_sha` is in the
  push (merge commit, squash and rebase all pass);
- the commit **written by GitHub** (committer `noreply@github.com`, valid
  signature). A merge done locally and pushed also marks the PR as merged, and
  can carry code no check ever saw; pushing the PR head straight to the branch,
  likewise;
- on the PR **head**, from each Actions workflow (per event), the newest run
  **created** up to the merge counts, in the attempt that was current at the
  merge (the last one started up to it), and **all its checks** finished **by
  the merge** with `success`, `neutral` or `skipped`. A job that was queued,
  running, or only created after the merge because it depends on another job is
  **pending** and fails. The check's `started_at` is no use for this: GitHub
  rewrites it to the time a runner picks up the job (measured: job created
  13:36:10, `started_at` 13:47:09), and a job queued at the merge would look
  "started later". Two workflows with a job of the same name are different
  checks; a new run or a re-run of the same workflow replaces the previous one.
  A run created after the merge (a re-run, the gate itself) does not count, and
  a re-run after the merge does not change the verdict: it neither rescues a run
  that was red, nor hands the decision back to an older run, nor rejects one
  that was green;
- **only runs of `pull_request`, `pull_request_target` and `push` count**.
  `push` is there for a PR from a branch the CI also runs on push (labschat's
  `merge/upstream-*`); its run is a separate check from the `pull_request` one,
  and it counts only when it is a push of the PR's own branch — a tag push on
  the same SHA (labschat-image on `v*`) or another branch's push does not.
  A known list of other events neither vetoes nor satisfies (`IGNORED_EVENTS`
  in the script): a workflow dispatched by hand on the PR branch, CodeQL or
  Copilot (`dynamic`), a review or a comment, `workflow_run`, a deployment. A red
  or cancelled manual run does not veto a PR whose `pull_request` CI is green,
  and a green one does not stand in for CI that never ran on the PR — its
  checks do not satisfy `requiredChecks`, and the rejection says the check "ran
  only in a workflow_dispatch run". Re-running CI does not help then: the gate
  speaks after the merge, and a run created after it does not count. Merge the
  revert PR if the gate opened one (it does not after a gate revert, a branch
  that moved on, a push to `.github/workflows/` or a dispatch), otherwise revert
  by hand; then redo the change in a PR whose `pull_request` CI finishes before
  the merge. Or the owner records a bypass.
  (`schedule` is in the list too, defensively: GitHub's cron only runs on the
  default branch.) A run created by the merge with an event in neither list —
  missing, or new, like `merge_group` — makes the gate exit 2 (it fails closed
  without judging, and the health check flags it) until the event is placed in
  one of the two lists;
- the **judged run itself** of each workflow concluded by the merge (the
  attempt's `updated_at`, which the API gives instead of an end time) with
  `success`, `neutral` or `skipped`. A workflow that fails before creating jobs
  (`startup_failure`, invalid YAML) or sits queued with no jobs leaves no check
  run at all, and without this rule would pass silently;
- an external app check (no Actions run), per app and name: the last execution
  **started up to the merge** finished before it, with the same conclusions. A
  commit status, per context: the last one created up to the merge;
- the config's `requiredChecks` ran with **`success`** — `skipped` proves
  nothing. A PR whose CI never fired does not pass because a trivial check went
  green;
- at least one check with `success`. Absence is not green, and all-skipped is
  not either.

Exception: if the repo's CI does not fire for some paths (`paths-ignore`), the
config lists the same globs in `exemptPaths`, and a PR whose files **all** match
them (a rename counts by both names) needs no checks (for example `**.md`, when
the CI ignores docs-only PRs). A repo without the field never reads the PR
files; with it, the reading stops at the first page with a non-exempt file, and
a PR with more than 1,000 files is not exempt — it is judged by its checks.

A force push, creating the branch and a chain that does not close at `before`
are rejected outright. An API error, an unreadable config, a run with an event
the gate does not know or a run without a creation date exits 2 — red like a
rejection. **The gate fails closed.**

On a push, the script and the config run from `before` (the already judged
state), not from the commit under judgement, so changing only the script in a
direct push does not approve it. That is why a change to the gate only applies
from the push after its merge. On a `workflow_dispatch` there is no push under
judgement, and running the script of a typed `before` would let whoever
dispatches pick the script: there the script at the **head of the default
branch** at dispatch time applies. The push's own script only judges when
`before` predates the installation (the gate workflow did not exist there);
workflow present and script missing at `before` is a deleted gate, and fails
closed. No gate job runs `actions/checkout`: script and config come through the
contents API into `$RUNNER_TEMP` (see the incident below). **The workflow itself
has no such protection** — see the limits.

## When it rejects

- **A red run** on the default branch commit; GitHub sends the failure email to
  whoever pushed.
- **A revert PR** `gate/revert-<sha>`, opened by `github-actions[bot]` (or only
  the branch, with a link for the owner to open the PR, if Actions may not open
  PRs): it restores the tree of `before` in a new commit on top of `after` (no
  history rewrite). Only while the branch is still at `after`; if it moved on,
  the revert becomes a request in the issue, because restoring `before` would
  undo other people's work. **A force push gets no revert PR**: history was
  rewritten, `before` is no longer an ancestor, and the issue carries the
  `git push --force-with-lease` that puts it back (an owner act, with bypass).
- **An issue** `provenance-gate` with the reasons, the author, the run and the
  revert link.

Opened by the bot, the revert PR **has no CI** — a PR opened with the
`GITHUB_TOKEN` triggers no workflow. With "Allow GitHub Actions to create and
approve pull requests" off, the gate only leaves the branch, and the **owner
opens the PR** from the issue link: opened by a person, it **has CI**, and can
be merged before CI finishes. Either way the gate accepts it by the restore
rule, whoever authored the PR: a PR from a `gate/revert-*` branch; the PR head
being **the commit the gate wrote** (bot author, GitHub committer and signature
— a PR whose head is a human commit pushed to the branch is judged as an
ordinary PR, by its checks); merge, squash or rebase, which put the head's tree
on the default branch; trailers `Gate-Restores: <before>` and
`Gate-Reverts: <before>..<after>` with `<after>` = the commit's parent; the tree
of the commit on the default branch equal to that of `<before>`, and `<before>`
an ancestor of it. If the branch moved between opening and merging the revert,
the tree differs and the revert PR is judged by its checks like any other. The
bot's PR has none: before merging it, close and reopen it (a person reopening
it triggers its `pull_request` CI) and wait for CI to finish, or the owner
merges it with a bypass. A workflow dispatched on the PR does not count.

**No loop:** a rejected push that contains a gate revert (its PR, or the bot
commit pushed directly or brought in by a local `git merge` of the
`gate/revert-*` branch, on any parent) never produces another revert — it stays
red with an issue, and the owner decides. A `Gate-Restores:` line written by
hand in a human commit does not switch off the revert.

When the `GITHUB_TOKEN` is not enough, the gate leaves the request in the issue:

- **the repo does not let Actions open PRs** — the revert branch is ready and
  the issue carries the link to open the PR in one click. Turning the option on
  is an owner act (below);
- **GitHub refuses to write a change under `.github/workflows/`** without the
  `workflows` permission. In the rehearsal of 2026-10-27 the git data API
  **accepted** the revert of a push that touched a workflow; the branch stays as
  a defence, and the request is to revert by hand.

## Owner emergency bypass

The commit at the **top** of the push carries the trailer:

```
Gate-Bypass: production down, login hotfix
```

in the **final block** of the message (the way git reads trailers); whoever
pushes (`GITHUB_ACTOR`) is in `owners` in the config, and so is whoever **wrote
the message**: the commit author, or, on a squash/rebase written by GitHub
(where the author is the PR's), whoever merged (`merged_by`). An owner's
dispatch over someone else's commit with the trailer does not count. The gate
passes green and opens the `provenance-gate-bypass` issue with the reason, the
range and **what the gate would have said**. On a push that would pass without
it (nothing to ignore), the trailer opens no issue: the run only notes it had no
effect. Close the issue once the post-incident note is recorded. For a merge of
a PR with a red check, the trailer goes in the merge message (GitHub lets you
edit it when merging).

A trailer from someone not in `owners` is ignored, and **does not reject by
itself**: a green PR with the trailer passes like any other, with a warning in
the run output; if the push is rejected for another reason, the warning also
goes in the issue. **The bypass does not apply to `workflow_dispatch`**: there
the commit "author" is only the email whoever wrote it declared, unverified. For
a bypass, push a commit with the trailer. The same goes for a trailer that comes
from the **content of a PR in the push** — a line starting with `Gate-Bypass:`
in the title, the body or a commit message, which the merge commit and the
squash copy (a quote mid-sentence does not count): whoever only opens the PR
does not get the bypass because the owner clicked merge. Write the trailer when
editing the merge message, not in the PR. When the top commit's PR does not
even show up in the judgement (empty commit→PR association, force push, branch
creation), there is no PR content to check, and the bypass only counts on a
commit the owner created and pushed: a single parent and a committer other than
GitHub. A UI merge with the trailer in the title, in that case, does not count.

To undo a revert already opened for a legitimate push: close the revert PR and
push an empty commit with the trailer (`git commit --allow-empty`), which leaves
the record.

## The health check: "the gate did not run"

`provenance-gate-health` runs every 6 h on the self-hosted runners, like the gate. It
exists because a gate that does not run (`[skip ci]`, a run GitHub did not
create, a disabled workflow, a stuck queue) raises nothing by itself. Script and
config always come from the head of the default branch, even on a
`workflow_dispatch` on another branch (which runs that branch's YAML, but not
its script). It walks the first parents of the default branch since the gate
workflow was created (up to 7 days) and alarms when:

- a commit has no gate run and does not fall in the `before..after` range of
  one (the gate's run-name is `gate <before>..<after>`), after a 30 min grace
  period;
- the gate run has been queued for more than 180 min (self-hosted queue stuck,
  Actions minutes quota exhausted);
- the run ended without a verdict (cancelled, skipped), or failed without
  leaving that commit's `provenance-gate` issue opened by `github-actions[bot]`
  (an issue with the same title opened by a person does not count) — the gate
  exited 2: API down, a failed download; red, but with no judgement or revert.
  The exception is creating the default branch with an owner bypass: the
  workflow paints the run red (the script was the push's own, which does not
  decide the colour), and the `provenance-gate-bypass` issue opened by
  `github-actions[bot]` counts as the verdict;
- the head of the branch is rejected by the gate (on the same commit, the
  verdict is the **push** run's: a later green dispatch does not erase it);
- the gate workflow is disabled or missing (deleted, or renamed without
  changing the config's `gateWorkflow`);
- the window holds more than 300 first-parent commits (it stops and says where).

The dispatch only runs **on the default branch**: on another ref it exits 2
before fetching anything (that ref's head would bring its own script). `before`
must be a full SHA **on the first-parent chain** of the default branch head (up
to 300 commits), and `after`, if given, between the two on the same chain: any
ancestor — a merge's 2nd parent, a PR head — would judge commits that did not
go in through that push. A range outside that exits 2, with no issue or verdict.

A commit without a run (GitHub sometimes does not create the push run): dispatch
the gate by `workflow_dispatch` on the default branch, with `before` = the
commit before the push and `after` = the top of the push (empty = branch head).
It judges `before..after` and opens the issue as on a push, but **does not
revert on its own**: the branch has moved on, and restoring `before` would undo
what came after. The run covers the range for the health check.

A run without a verdict (exited 2 on an error, cancelled, `startup_failure`,
stuck in the queue): first **Re-run** it. If the re-run repeats the error (it
uses that commit's YAML), a dispatch with the same `before..after`, if
**green**, counts the commit as judged. A dispatch does not erase a recorded
rejection: on the same commit the push run counts.

The alarm is the red run (GitHub's email) and the `provenance-gate-health`
issue, which the health check comments on while it lasts — only when the list
of problems changed since its last text — and closes when health is back.
Limits by env: `HEALTH_LOOKBACK_DAYS`, `HEALTH_GRACE_MIN`,
`HEALTH_QUEUED_MAX_MIN`.

## Honest limits

- **Against someone who wants to get around it, the gate is not enough.** On a
  push, GitHub runs the workflow YAML **that is in the pushed commit**: whoever
  has write access can rewrite the gate step (or delete it) in the same push and
  the run goes green. The gate catches the honest mistake — a direct push by
  accident, a merge with a red or pending check — and leaves the attempt visible
  in the diff; actually blocking it is what the paid plan delivers (branch
  protection, the decision in kanban card 213).
- **`[skip ci]` silences the gate.** GitHub does not run push workflows when the
  top commit's message has `[skip ci]`, `[ci skip]`, `[no ci]`,
  `[skip actions]` or `[actions skip]`, and the gate cannot opt out. The health
  check flags the commit without a run within ~6.5 h; the remedy is the
  dispatch. Do not use these markers on the default branch (nor in the title of
  a PR merged with a merge commit, which goes into the message).
- **A PR opened by a workflow with the `GITHUB_TOKEN` has no CI, so its merge is
  reverted.** GitHub does not trigger workflows for it, the PR head never gets a
  green check, and only the gate's own revert PR is accepted without one. Any
  other workflow that opens PRs meant to be merged must open them with a PAT (or
  a GitHub App token) and fail if it does not have one, never fall back to the
  `GITHUB_TOKEN`.
- **A commit status counts whoever wrote it.** Statuses carry no event, so the
  event filter above only applies to Actions check runs: a status written on
  the PR head by a manually dispatched workflow (or by any token with
  `statuses: write`) counts like any other — red vetoes, green satisfies a
  required check of that context.
- **It does not block**: between the bad push and the revert's merge, the branch
  is broken, and builds or deploys triggered in that window inherit the state.
  Each repo's release gate (a tag only with green CI on the commit) remains the
  barrier for what reaches clients.
- **A rebase-merge of a PR with more than 100 commits is rejected.** Rebase puts
  one commit on the branch per commit of the PR, and the gate reads at most 100
  (`MAX_CHAIN`) before concluding the chain does not close at `before`. Reading
  more would cost two API calls per commit, against the `GITHUB_TOKEN` ceiling
  of 1,000 per hour. Hence the owner act below: rebase merging off, squash and
  merge commit only, which put a single commit per PR. Where it is still on, a
  large PR goes by squash or merge commit.
- **Renaming a required check takes two PRs** (or the owner bypass). The config
  comes from `before`, on purpose — it is what stops a push from rewriting the
  rules that judge it — so the PR that renames the job in CI is judged by the
  old `requiredChecks` and rejected with "did not run". And `requiredChecks`
  requires **every** name (there is no "one or the other"): putting the new name
  next to the old one would make the next PR, which no longer runs the old one,
  fail. The order is: first a PR that **removes** the old name from
  `requiredChecks` (the job still runs with it, and the PR passes); then the one
  that renames the job and **adds** the new name. Between the two the check is
  off the list: red still rejects, only not running is not enforced. Removing a
  required check from CI follows the same order: config first, workflow after.
- **A direct push that tampers with the health check silences it until the
  revert is merged.** The health check runs the script at the head of the
  default branch, so a push that touches `healthProblems` (or the config) takes
  effect for it at once. The gate of that same push runs the script from
  `before`, rejects and opens the revert; until the revert is merged, the
  warning is the red run and the `provenance-gate` issue, not the health check.
- **A push that deletes both workflows silences the gate and the health check
  together.** It stays in the audit log and the diff, but nothing fires. A
  health check in another repo would need a PAT.
- GitHub disables the cron of a repo with no commit for 60 days; an idle repo
  also has no push to judge.
- The health check only ends its walk on a date written by GitHub (a UI/API
  merge) or one before the gate's installation: a local commit with a forged
  date does not hide the ones below, but one forged to before the installation
  still ends the walk.
- A member with write access can write a workflow that opens a PR as
  `github-actions[bot]` on a `gate/revert-*` branch; the restore rule still
  requires the tree to be that of an ancestor of the default branch.

## Incident of 2026-10-27: sparse workspace on the runner

The first version of the gate (TheCapybaraLabs/labschat#170) ran the gate's
proof on the self-hosted runner with a sparse `actions/checkout` in the repo's
**default** workspace. `core.sparseCheckout` and `.git/info/sparse-checkout`
(only the gate files) stayed in the `labschat-ci-1` workspace, and the next
checkout of any workflow of the repo came out with no files
(TheCapybaraLabs/labschat#164, TheCapybaraLabs/labschat#166,
TheCapybaraLabs/labschat#167 and TheCapybaraLabs/labschat#169 red). The three
workspaces (`labschat`, `labschat-dashboard`, `dashboard`) were in that state. A
temporary job deleted the three workspaces (the runner has no sudo, and the
files belong to the `runner` user), and the next checkout cloned from scratch.
Since then, no gate job checks out on the self-hosted runner, and the proof runs
hosted.

The gate itself also left the self-hosted runner during the review of
TheCapybaraLabs/labschat#170: it only calls the API, about 1 min, and on
`labschat-ci-1` it queued behind the ~50 min labschat suite — time during which
the branch has no verdict. And a job with a write token should not be able to
land on a machine outside the trusted pool: the runner group also held
`thereza-wsl`, a personal machine. Hosted, each fresh run costs ~1 min of
Actions minutes per push to the default branch.

## Owner acts

In every repo that runs the gate:

- **Settings → General → Pull Requests → "Allow rebase merging"** off (see the
  limits: a rebase of a PR with more than 100 commits is rejected). As of
  2026-11-13 it is off in `labschat`, `dashboard` and `labschat-dashboard`, and
  still on in `labschat-ansible`.
- **Settings → Actions → General → Workflow permissions → "Allow GitHub Actions
  to create and approve pull requests"** on (in the org and in the repo).
  Without it the gate still rejects and prepares the revert branch, but does not
  open the PR.
- Acceptance rehearsal (done on 2026-10-27 in the personal repo
  `lailson/provenance-gate-ensaio`, with a hosted `runs-on`; see
  TheCapybaraLabs/labschat#170): in a rehearsal repo with these files, push
  straight to the default branch and see a red run, a revert PR and an issue;
  merge the revert PR and see the gate green; merge a green PR and see the gate
  green with no write at all; disable the gate workflow and run the health check
  by `workflow_dispatch`.

## Changing the gate

The script is the same in all four repos: change it in one, prove it
(`node --test scripts/provenance-gate.selftest.cjs`), and copy it byte for byte
to the others. Each repo only differs in `.github/provenance-gate.json` and, in
the fork, in the workflows' file prefix. The canonical formatting of the `.cjs`
files is `labschat`'s oxfmt (`npx oxfmt@0.52.0`); in repos whose formatter
would rewrite the gate files (Prettier), they are listed in `.prettierignore`
so they stay identical. Confirm with `sha1sum` of the five files in every repo.
