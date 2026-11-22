import type { RolePolicy, RolePolicyChange, RolePolicyOptions } from '@librechat/data-schemas';

export interface RolePolicyCliDeps {
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  loadPolicy: () => Promise<RolePolicy>;
  reconcile: (
    tenantId: string,
    policy: RolePolicy,
    options: RolePolicyOptions,
  ) => Promise<RolePolicyChange[]>;
  log: (line: string) => void;
}

export async function runRolePolicyBackfill(
  args: string[],
  tenantId: string | undefined,
  deps: RolePolicyCliDeps,
): Promise<void> {
  if (!tenantId || !/^[-a-zA-Z0-9_.]{1,128}$/.test(tenantId) || tenantId === '__SYSTEM__') {
    throw new Error('A valid tenant ID is required');
  }
  const flags = new Set(['--execute', '--dry-run', '--apply-inherited']);
  if (
    args.some((arg) => !flags.has(arg)) ||
    (args.includes('--execute') && args.includes('--dry-run'))
  ) {
    throw new Error('Invalid role policy backfill flags');
  }
  const options = {
    dryRun: !args.includes('--execute'),
    applyInherited: args.includes('--apply-inherited'),
  };
  try {
    await deps.connect();
    const policy = await deps.loadPolicy();
    const changes = await deps.reconcile(tenantId, policy, options);
    for (const change of changes) {
      // The repository only returns fixed system role names and schema permission keys.
      deps.log(JSON.stringify(change));
    }
    deps.log(
      JSON.stringify({
        dryRun: options.dryRun,
        differences: changes.length,
        applied: changes.filter((change) => change.applied).length,
        ambiguous: changes.filter((change) => change.ambiguous).length,
      }),
    );
  } finally {
    await deps.disconnect();
  }
}
