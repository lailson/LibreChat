import { parseArgs } from 'node:util';
import type { RetargetList, RetargetSummary, TrailRecord, TrailSink } from './types';
import type { RetargetSession } from './session';
import {
  planRetarget,
  applyRetarget,
  resolveRetarget,
  rollbackRetarget,
  rollbackSourceRecord,
} from './engine';
import { loadRetargetList, openDigestKey, openTrail, readTrail } from './trail';
import { createRetargetGateway, createRetargetReader } from './http';
import { RetargetSafeError } from './types';
import { verifyRetarget } from './verify';
import { normalizeOrigin } from './list';

export const RETARGET_USAGE = `Usage: node config/retarget-agents.js <plan|apply|verify|rollback|resolve> \\
  --list <local list.json> --trail <local trail.jsonl> --base-url <https://stack> \\
  [--confirm <stack>] [--only <id,id>] [--max-failures <n>] [--agent <id>]

  plan      read-only: preconditions and the change each agent would get
  apply     migrate planned, unchanged agents (needs --confirm equal to the list's stack)
  verify    read-only: every listed agent was migrated, opens, is on the target, kept its configuration
  rollback  restore one agent from its latest migration record (needs --agent and --confirm)
  resolve   read-only: record that a failure asking for manual review of one agent was dealt
            with (needs --agent and --confirm); the next apply still needs a fresh plan`;

export type RetargetMode = 'plan' | 'apply' | 'verify' | 'rollback' | 'resolve';

export interface RetargetCliDeps {
  openSession(baseUrl: string, options: { readOnly: boolean }): Promise<RetargetSession>;
  out(line: string): void;
  loadList?: (file: string) => RetargetList;
  openSink?: (file: string) => TrailSink;
  loadTrail?: (file: string) => TrailRecord[];
  openKey?: (trailFile: string) => Buffer;
}

/**
 * Exit codes: 0 every agent ended well; 1 refused before any agent was written (usage, scope,
 * session); 2 some agent did not end well, the run stopped part way, or a write mode could not
 * close its session. Only 0 is a success, and only 1 guarantees nothing was written by this
 * run.
 */
export const RetargetExit = { ok: 0, refused: 1, incomplete: 2 } as const;

interface ParsedCli {
  mode: RetargetMode;
  list: string;
  trail: string;
  baseUrl: string;
  confirm?: string;
  only?: Set<string>;
  maxFailures: number;
  agent?: string;
}

const MODES: ReadonlySet<string> = new Set(['plan', 'apply', 'verify', 'rollback', 'resolve']);

/** Modes that act on the record of one agent and must be confirmed against the list's stack. */
const CONFIRMED: ReadonlySet<RetargetMode> = new Set(['apply', 'rollback', 'resolve']);

export function parseRetargetArgs(
  argv: string[],
): { ok: true; value: ParsedCli } | { ok: false; error: string } {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        list: { type: 'string' },
        trail: { type: 'string' },
        'base-url': { type: 'string' },
        confirm: { type: 'string' },
        only: { type: 'string' },
        'max-failures': { type: 'string' },
        agent: { type: 'string' },
      },
    });
  } catch {
    return { ok: false, error: 'unknown or malformed option' };
  }
  const { values, positionals } = parsed;
  const mode = positionals[0];
  if (positionals.length !== 1 || !MODES.has(mode)) {
    return { ok: false, error: 'missing or unknown mode' };
  }
  if (!values.list || !values.trail || !values['base-url']) {
    return { ok: false, error: '--list, --trail and --base-url are required' };
  }
  const baseUrl = normalizeOrigin(values['base-url']);
  if (baseUrl == null) {
    return { ok: false, error: '--base-url must be an https origin (http only for localhost)' };
  }
  const maxFailures = Number(values['max-failures'] ?? '0');
  if (!Number.isInteger(maxFailures) || maxFailures < 0) {
    return { ok: false, error: '--max-failures must be a non-negative integer' };
  }
  if ((mode === 'rollback' || mode === 'resolve') && !values.agent) {
    return { ok: false, error: `${mode} needs --agent` };
  }
  const only = values.only
    ? new Set(
        values.only
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean),
      )
    : undefined;
  return {
    ok: true,
    value: {
      mode: mode as RetargetMode,
      list: values.list,
      trail: values.trail,
      baseUrl,
      confirm: values.confirm,
      only,
      maxFailures,
      agent: values.agent,
    },
  };
}

function printSummary(summary: RetargetSummary, out: (line: string) => void): void {
  const counts = Object.entries(summary.counts)
    .map(([outcome, count]) => `${outcome}=${count}`)
    .join(' ');
  out(`summary: ${counts || 'nothing done'}${summary.halted ? ' (halted)' : ''}`);
}

/** Scope checks that need no network: a refusal here guarantees nothing was written. */
function scopeError(cli: ParsedCli, list: RetargetList): string | null {
  if (cli.baseUrl !== list.origin) {
    return '--base-url is not the origin this list was approved for';
  }
  if (CONFIRMED.has(cli.mode) && cli.confirm !== list.stack) {
    return `${cli.mode} needs --confirm ${list.stack}`;
  }
  const listed = new Set(list.agents.map((entry) => entry.id));
  if (cli.only && [...cli.only].some((id) => !listed.has(id))) {
    return '--only names ids outside the list';
  }
  if (cli.agent && !listed.has(cli.agent)) return '--agent is not in the list';
  return null;
}

async function runMode(
  cli: ParsedCli,
  list: RetargetList,
  session: RetargetSession,
  trail: TrailRecord[],
  options: { sink: TrailSink; digestKey: Buffer },
  out: (line: string) => void,
): Promise<RetargetSummary | null> {
  if (cli.mode === 'plan') {
    return (await planRetarget(list, createRetargetReader(session.request), options)).summary;
  }
  if (cli.mode === 'verify') {
    return verifyRetarget(list, trail, createRetargetReader(session.request), options);
  }
  if (cli.mode === 'resolve') {
    const reader = createRetargetReader(session.request);
    const record = await resolveRetarget(list, cli.agent as string, reader, { ...options, trail });
    return { counts: { [record.outcome]: 1 }, ok: record.reasons.length === 0, halted: false };
  }
  const gateway = createRetargetGateway(session.request);
  if (cli.mode === 'apply') {
    return applyRetarget(list, gateway, {
      ...options,
      trail,
      maxFailures: cli.maxFailures,
      only: cli.only,
    });
  }
  const record = rollbackSourceRecord(list, trail, cli.agent as string, options);
  if (!record) {
    out('error: no migration record for --agent in the trail');
    return null;
  }
  const result = await rollbackRetarget(list, record, gateway, options);
  return {
    counts: { [result.outcome]: 1 },
    ok: result.outcome === 'rolled_back',
    halted: false,
  };
}

/**
 * Runs one mode end to end. The list binds the run to one stack origin and tenant: a
 * different `--base-url`, a session authenticated in another tenant, or (for writes) a
 * `--confirm` other than the list's stack is refused before anything is read or written.
 */
export async function runRetargetCli(argv: string[], deps: RetargetCliDeps): Promise<number> {
  const parsed = parseRetargetArgs(argv);
  if (!parsed.ok) {
    deps.out(`error: ${parsed.error}`);
    deps.out(RETARGET_USAGE);
    return RetargetExit.refused;
  }
  const cli = parsed.value;
  const list = (deps.loadList ?? loadRetargetList)(cli.list);
  const refusal = scopeError(cli, list);
  if (refusal) {
    deps.out(`error: ${refusal}`);
    return RetargetExit.refused;
  }

  const trail = (deps.loadTrail ?? readTrail)(cli.trail);
  const digestKey = (deps.openKey ?? openDigestKey)(cli.trail);
  const writes = cli.mode === 'apply' || cli.mode === 'rollback';
  const session = await deps.openSession(cli.baseUrl, { readOnly: !writes });
  let code: number = RetargetExit.refused;
  try {
    code = await runSession(cli, list, session, trail, digestKey, deps);
  } finally {
    code = await closeSession(session, code, writes, deps.out);
  }
  return code;
}

/**
 * Closing the browser cannot undo what the run did: a failure here is reported without its
 * (driver) message, and never turns a write run into "refused, nothing written".
 */
async function closeSession(
  session: RetargetSession,
  code: number,
  writes: boolean,
  out: (line: string) => void,
): Promise<number> {
  try {
    await session.close();
    return code;
  } catch {
    out('error: could not close the session; details withheld');
    /** "Refused" was decided before any write; a read-only run wrote nothing either way. */
    if (code === RetargetExit.refused || !writes) return code;
    return RetargetExit.incomplete;
  }
}

async function runSession(
  cli: ParsedCli,
  list: RetargetList,
  session: RetargetSession,
  trail: TrailRecord[],
  digestKey: Buffer,
  deps: RetargetCliDeps,
): Promise<number> {
  const writes = cli.mode === 'apply' || cli.mode === 'rollback';
  if (session.identity.tenantId !== list.tenantId) {
    deps.out('error: the session is not in the tenant this list was approved for');
    return RetargetExit.refused;
  }
  const sink = (deps.openSink ?? openTrail)(cli.trail);
  const echo: TrailSink = async (record) => {
    await sink(record);
    const notes = [...record.reasons, ...record.warnings.map((w) => `warn:${w}`)].join(',');
    deps.out(`${record.id} ${record.outcome}${notes ? ` ${notes}` : ''}`);
  };
  let summary: RetargetSummary | null;
  try {
    summary = await runMode(cli, list, session, trail, { sink: echo, digestKey }, deps.out);
  } catch (error) {
    /** A write mode may have written before failing: never report that as "refused". */
    deps.out(`error: ${describeRetargetFailure(error)}`);
    return writes ? RetargetExit.incomplete : RetargetExit.refused;
  }
  if (summary == null) return RetargetExit.incomplete;
  printSummary(summary, deps.out);
  return summary.ok ? RetargetExit.ok : RetargetExit.incomplete;
}

/** What the entry point may print for a failure: only messages this module wrote. */
export function describeRetargetFailure(error: unknown): string {
  return error instanceof RetargetSafeError
    ? error.message
    : 'unexpected failure; details withheld because they may include session data';
}
