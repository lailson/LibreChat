const path = require('path');
const mongoose = require('mongoose');
const { createModels, planManualDecision } = require('@librechat/data-schemas');
const { AdminBalanceOperation, Balance } = createModels(mongoose);
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { silentExit } = require('./helpers');
const connect = require('./connect');

/**
 * Closes a stuck admin balance operation by hand (docs/admin-balance-operation-design.md,
 * "Closing a stuck operation by hand"). The decision write is built by `planManualDecision`, the
 * same filters the code uses ($ne, the marker cap, the safe-type domain), never typed by hand.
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
  const op = await AdminBalanceOperation.findById(operationId).lean();
  if (!op) {
    console.red(`No operation ${operationId}`);
    silentExit(1);
  }
  if (op.state !== 'pending') {
    console.green(`Operation ${operationId} is already ${op.state}; nothing to close.`);
    silentExit(0);
  }
  console.purple(`Last error: ${op.pendingLastError ?? '(none)'}`);

  const balance = await Balance.findOne({ _id: op.balanceId })
    .select('+adminOps +reservedCredits')
    .lean();
  const plan = planManualDecision(op, balance, operator);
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

  console.purple(
    `Decision: ${plan.decision.kind}${plan.decision.code ? ` (${plan.decision.code})` : ''}`,
  );
  console.purple(`Filter: ${JSON.stringify(plan.filter)}`);
  console.purple(`Update: ${JSON.stringify(plan.update)}`);
  if (!apply) {
    console.yellow('Dry run: re-run with --apply to write it.');
    silentExit(0);
  }
  const result = await Balance.updateOne(plan.filter, plan.update);
  if (result.modifiedCount !== 1) {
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
