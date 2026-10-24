const express = require('express');
const { createBalanceAuditHandlers } = require('@librechat/api');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireManageBalances = requireCapability(SystemCapabilities.MANAGE_BALANCES);

const handlers = createBalanceAuditHandlers({
  listAppliedAdminBalanceAdjustments: db.listAppliedAdminBalanceAdjustments,
  findAuditEntryByKey: db.findAuditEntryByKey,
  recordAuditEntry: db.recordAuditEntry,
});

/** Fork: writes audit entries, so it takes `MANAGE_BALANCES` rather than `READ_BALANCES`. */
router.use(requireJwtAuth, requireAdminAccess);
router.post('/reconcile', requireManageBalances, handlers.reconcile);

module.exports = router;
