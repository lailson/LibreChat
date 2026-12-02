import { parseArgs } from 'node:util';
import type { RetargetList, RetargetSummary, TrailRecord, TrailSink } from './types';
import type { HttpRequest } from './http';
import { applyRetarget, planRetarget, verifyRetarget, rollbackRetarget } from './engine';
import { createRetargetGateway, createRetargetReader } from './http';
import { loadRetargetList, openTrail, readTrail } from './trail';

export const RETARGET_USAGE = `Usage: node config/retarget-agents.js <plan|apply|verify|rollback> \\
  --list <local list.json> --trail <local trail.jsonl> --base-url <https://stack> \\
  [--confirm <stack>] [--only <id,id>] [--max-failures <n>] [--agent <id>]

  plan      read-only: preconditions and the change each agent would get
  apply     migrate (needs --confirm equal to the list's stack)
  verify    read-only: migrated agents open, are on the target, kept their configuration
  rollback  restore one agent from its trail record (needs --agent and --confirm)`;

export type RetargetMode = 'plan' | 'apply' | 'verify' | 'rollback';

/** A session against the stack. `readOnly` sessions must refuse anything but GET. */
export interface RetargetSession {
  request: HttpRequest;
  close(): Promise<void>;
}

export interface RetargetCliDeps {
  openSession(baseUrl: string, options: { readOnly: boolean }): Promise<RetargetSession>;
  out(line: string): void;
  loadList?: (file: string) => RetargetList;
  openSink?: (file: string) => TrailSink;
  loadTrail?: (file: string) => TrailRecord[];
}

/** Exit codes: 0 every agent ended well; 1 usage or setup error; 2 some agent did not. */
export const RetargetExit = { ok: 0, usage: 1, incomplete: 2 } as const;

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

const MODES: ReadonlySet<string> = new Set(['plan', 'apply', 'verify', 'rollback']);

function isAllowedBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    return url.protocol === 'https:' || (url.protocol === 'http:' && local);
  } catch {
    return false;
  }
}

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
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
  const { values, positionals } = parsed;
  const mode = positionals[0];
  if (positionals.length !== 1 || !MODES.has(mode))
    return { ok: false, error: 'missing or unknown mode' };
  if (!values.list || !values.trail || !values['base-url']) {
    return { ok: false, error: '--list, --trail and --base-url are required' };
  }
  if (!isAllowedBaseUrl(values['base-url'])) {
    return { ok: false, error: '--base-url must be https (http only for localhost)' };
  }
  const maxFailures = Number(values['max-failures'] ?? '0');
  if (!Number.isInteger(maxFailures) || maxFailures < 0) {
    return { ok: false, error: '--max-failures must be a non-negative integer' };
  }
  if (mode === 'rollback' && !values.agent) return { ok: false, error: 'rollback needs --agent' };
  return {
    ok: true,
    value: {
      mode: mode as RetargetMode,
      list: values.list,
      trail: values.trail,
      baseUrl: values['base-url'].replace(/\/+$/, ''),
      confirm: values.confirm,
      only: values.only
        ? new Set(
            values.only
              .split(',')
              .map((id) => id.trim())
              .filter(Boolean),
          )
        : undefined,
      maxFailures,
      agent: values.agent,
    },
  };
}

function printSummary(summary: RetargetSummary, out: (line: string) => void): void {
  const counts = Object.entries(summary.counts)
    .map(([outcome, count]) => `${outcome}=${count}`)
    .join(' ');
  out(`summary: ${counts || 'nothing to do'}${summary.halted ? ' (halted)' : ''}`);
}

function latestMigration(records: TrailRecord[], id: string): TrailRecord | undefined {
  const migrations = records.filter(
    (record) => record.id === id && record.mode === 'apply' && record.outcome === 'migrated',
  );
  return migrations[migrations.length - 1];
}

/**
 * Runs one mode end to end. Writes need `--confirm <stack>` to match the list, so a list
 * meant for one stack cannot be applied against another by a mistyped URL alone.
 */
export async function runRetargetCli(argv: string[], deps: RetargetCliDeps): Promise<number> {
  const parsed = parseRetargetArgs(argv);
  if (!parsed.ok) {
    deps.out(`error: ${parsed.error}`);
    deps.out(RETARGET_USAGE);
    return RetargetExit.usage;
  }
  const cli = parsed.value;
  const list = (deps.loadList ?? loadRetargetList)(cli.list);
  const writes = cli.mode === 'apply' || cli.mode === 'rollback';
  if (writes && cli.confirm !== list.stack) {
    deps.out(`error: ${cli.mode} needs --confirm ${list.stack}`);
    return RetargetExit.usage;
  }
  if (cli.only) {
    const listed = new Set(list.agents.map((entry) => entry.id));
    const unknown = [...cli.only].filter((id) => !listed.has(id));
    if (unknown.length > 0) {
      deps.out(`error: --only names ids outside the list: ${unknown.join(',')}`);
      return RetargetExit.usage;
    }
  }
  if (cli.agent && !list.agents.some((entry) => entry.id === cli.agent)) {
    deps.out('error: --agent is not in the list');
    return RetargetExit.usage;
  }

  const priorTrail =
    cli.mode === 'verify' || cli.mode === 'rollback'
      ? (deps.loadTrail ?? readTrail)(cli.trail)
      : [];
  const sink = (deps.openSink ?? openTrail)(cli.trail);
  const echo: TrailSink = async (record) => {
    await sink(record);
    const notes = [...record.reasons, ...record.warnings.map((w) => `warn:${w}`)].join(',');
    deps.out(`${record.id} ${record.outcome}${notes ? ` ${notes}` : ''}`);
  };
  const options = { sink: echo, maxFailures: cli.maxFailures, only: cli.only };

  const session = await deps.openSession(cli.baseUrl, { readOnly: !writes });
  try {
    let summary: RetargetSummary;
    if (cli.mode === 'plan') {
      summary = (await planRetarget(list, createRetargetReader(session.request), options)).summary;
    } else if (cli.mode === 'verify') {
      summary = await verifyRetarget(
        list.stack,
        priorTrail,
        createRetargetReader(session.request),
        options,
      );
    } else if (cli.mode === 'apply') {
      summary = await applyRetarget(list, createRetargetGateway(session.request), options);
    } else {
      const record = latestMigration(priorTrail, cli.agent as string);
      if (!record) {
        deps.out('error: no migrated record for --agent in the trail');
        return RetargetExit.incomplete;
      }
      const result = await rollbackRetarget(
        list.stack,
        record,
        createRetargetGateway(session.request),
        options,
      );
      summary = {
        counts: { [result.outcome]: 1 },
        ok: result.outcome === 'rolled_back',
        halted: false,
      };
    }
    printSummary(summary, deps.out);
    return summary.ok ? RetargetExit.ok : RetargetExit.incomplete;
  } finally {
    await session.close();
  }
}
