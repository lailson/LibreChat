const express = require('express');
const { createAdminBalanceAdjustmentsHandlers } = require('@librechat/api');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { getAppConfig } = require('~/server/services/Config');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireReadBalances = requireCapability(SystemCapabilities.READ_BALANCES);
const requireManageBalances = requireCapability(SystemCapabilities.MANAGE_BALANCES);

const handlers = createAdminBalanceAdjustmentsHandlers({
  getAppConfig,
  findUser: db.findUser,
  applyAdminBalanceAdjustment: db.applyAdminBalanceAdjustment,
  getAdminBalanceAdjustment: db.getAdminBalanceAdjustment,
  listAppliedAdminBalanceAdjustments: db.listAppliedAdminBalanceAdjustments,
});

/**
 * Fork: exactly-once balance credit/debit for the operations panel. `MANAGE_BALANCES` and not
 * `MANAGE_USERS`, which also deletes users; `MANAGE_BALANCES` implies `READ_BALANCES`.
 */
router.use(requireJwtAuth, requireAdminAccess);

/** Literal sub-paths MUST precede `/:operationId` so they aren't matched as an id. */
router.get('/capabilities', requireReadBalances, handlers.getCapabilities);
router.get('/', requireReadBalances, handlers.listAdjustments);
router.get('/:operationId', requireReadBalances, handlers.getAdjustment);
router.post('/', requireManageBalances, handlers.createAdjustment);

module.exports = router;
