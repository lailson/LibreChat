const path = require('path');
const mongoose = require('mongoose');
const { createModels, createMethods } = require('@librechat/data-schemas');
createModels(mongoose);
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { silentExit } = require('./helpers');
const connect = require('./connect');

/**
 * Closes a stuck admin balance operation by hand (docs/admin-balance-operation-design.md,
 * "Closing a stuck operation by hand"). `closeStuckAdminBalanceOperation` looks the operation up
 * as system, then reads, plans and writes inside the operation's tenant, so it works under
 * TENANT_ISOLATION_STRICT. It prints `pendingLastError`, the real failure: fix that first when
 * it is infrastructure. On a debit, expired reservations do not count, like the automatic
 * convergence: `--apply` prunes them before deciding, the dry run plans as if they were pruned.
 * The decision write is built by `planManualDecision`, the same filters the code uses, never
 * typed by hand.
 *
 *   node config/close-stuck-balance-operation.js <operationId> <operator>           # dry run
 *   node config/close-stuck-balance-operation.js <operationId> <operator> --apply   # write
 *
 * After a write the sweeper finalizes the operation (T2), with its ledger row and audit entry.
 */
(async () => {
  const [operationId, operator] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
  const apply = process.argv.includes('--apply');
  if (!operationId || !operator) {
    console.red('Usage: close-stuck-balance-operation.js <operationId> <operator> [--apply]');
    silentExit(1);
  }

  await connect();
  const { closeStuckAdminBalanceOperation } = createMethods(mongoose);
  const result = await closeStuckAdminBalanceOperation({ operationId, operator, apply });

  if (result.action === 'not-found') {
    console.red(`No operation ${operationId}`);
    silentExit(1);
  }
  if (result.action === 'already-final') {
    console.green(`Operation ${operationId} is already ${result.state}; nothing to close.`);
    silentExit(0);
  }

  const { operation, plan, written } = result;
  console.purple(
    `Created ${new Date(operation.createdAt).toISOString()}; failed sweeps: ${operation.pendingFailures ?? 0}; stuck since: ${operation.stuckSince ? new Date(operation.stuckSince).toISOString() : 'n/a'}`,
  );
  console.purple(`Last error: ${operation.pendingLastError ?? 'none recorded'}`);
  if (plan.action !== 'write') {
    const advice = {
      'none-balance-deleted': 'the balance was deleted: the next sweep closes it as void.',
      'none-already-decided':
        'the marker exists: fix the cause in pendingLastError and wait one sweep.',
      'none-marker-limit': 'the balance holds the maximum of markers: the next sweep rejects it.',
    };
    console.yellow(`Nothing to write: ${advice[plan.action]}`);
    silentExit(0);
  }

  const { kind, code, reserved, available } = plan.decision;
  console.purple(`Decision: ${kind}${code ? ` (${code})` : ''}`);
  console.purple(`Reserved: ${reserved ?? 'n/a'}; available: ${available ?? 'n/a'}`);
  console.purple(`Filter: ${JSON.stringify(plan.filter)}`);
  console.purple(`Update: ${JSON.stringify(plan.update)}`);
  if (!apply) {
    console.yellow('Dry run: re-run with --apply to write it.');
    silentExit(0);
  }
  if (!written) {
    console.red('The balance moved or a marker appeared: nothing written. Run it again.');
    silentExit(1);
  }
  console.green('Decision written. The next sweep finalizes the operation.');
  silentExit(0);
})();

process.on('uncaughtException', (err) => {
  console.error('There was an uncaught error:');
  console.error(err);
  process.exit(1);
});
