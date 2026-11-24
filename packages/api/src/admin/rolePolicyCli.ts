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

/** Only fixed system roles and schema-shaped permission leaves can be approved. */
const APPROVAL = /^(USER|ADMIN)\.[A-Z][A-Z_]*\.[A-Z][A-Z_]*$/;

function parseFlags(args: string[]): { dryRun: boolean; approved: string[] } {
  const flags = new Set<string>();
  const approved: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--only' || arg.startsWith('--only=')) {
      const value = arg === '--only' ? args[++index] : arg.slice('--only='.length);
      if (!value || !APPROVAL.test(value)) {
        throw new Error('Invalid role policy approval');
      }
      approved.push(value);
      continue;
    }
    if (!['--execute', '--dry-run', '--apply-inherited'].includes(arg)) {
      throw new Error('Invalid role policy backfill flags');
    }
    flags.add(arg);
  }
  if (flags.has('--execute') && flags.has('--dry-run')) {
    throw new Error('Invalid role policy backfill flags');
  }
  // Adoption needs both the confirmation flag and an explicit, non-empty key list.
  if (flags.has('--apply-inherited') !== approved.length > 0) {
    throw new Error('--apply-inherited requires at least one --only ROLE.TYPE.KEY');
  }
  return { dryRun: !flags.has('--execute'), approved: [...new Set(approved)] };
}

/** Approvals that name no listed difference or adoption (already in sync, or overridden). */
function unmatchedApprovals(approved: string[], changes: RolePolicyChange[]): string[] {
  const listed = new Set(changes.map((change) => `${change.role}.${change.key}`));
  return approved.filter((key) => !listed.has(key));
}

/** Approvals naming a key the policy does not govern: a mistyped `--only`. */
function assertKnownApprovals(approved: string[], policy: RolePolicy): void {
  const unknown = approved.filter((approval) => {
    const [role, type, key] = approval.split('.');
    return typeof policy[role as keyof RolePolicy]?.[type]?.[key] !== 'boolean';
  });
  if (!unknown.length) {
    return;
  }
  // Keys passed the APPROVAL pattern, so they are safe to show the operator.
  throw Object.assign(new Error(`Approvals name no policy key: ${unknown.join(', ')}`), {
    code: 'ROLE_POLICY_UNKNOWN_APPROVALS',
  });
}

export async function runRolePolicyBackfill(
  args: string[],
  tenantId: string | undefined,
  deps: RolePolicyCliDeps,
): Promise<void> {
  if (!tenantId || !/^[-a-zA-Z0-9_.]{1,128}$/.test(tenantId) || tenantId === '__SYSTEM__') {
    throw new Error('A valid tenant ID is required');
  }
  const options = parseFlags(args);
  try {
    await deps.connect();
    const policy = await deps.loadPolicy();
    // Reject a typo before any reconciliation, so no other approved key is written either.
    assertKnownApprovals(options.approved, policy);
    const changes = await deps.reconcile(tenantId, policy, options);
    for (const change of changes) {
      // The repository only returns fixed system role names and schema permission keys.
      deps.log(JSON.stringify(change));
    }
    deps.log(
      JSON.stringify({
        dryRun: options.dryRun,
        differences: changes.filter((change) => !change.adoption).length,
        adoptions: changes.filter((change) => change.adoption).length,
        applied: changes.filter((change) => change.applied).length,
        ambiguous: changes.filter((change) => change.ambiguous).length,
        unmatchedApprovals: unmatchedApprovals(options.approved, changes),
      }),
    );
  } finally {
    await deps.disconnect();
  }
}
