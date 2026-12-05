const express = require('express');
const { createAdminWeeklyUsageHandlers } = require('@librechat/api');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { getAppConfig } = require('~/server/services/Config');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();

const handlers = createAdminWeeklyUsageHandlers({
  getAppConfig,
  getUserById: db.getUserById,
  findBalanceByUser: db.findBalanceByUser,
  findBalanceGroupNames: db.findBalanceGroupNames,
});

/** Fork: read-only weekly usage of one user for the operations panel. */
router.use(
  requireJwtAuth,
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  requireCapability(SystemCapabilities.READ_BALANCES),
);
router.get('/:userId', handlers.getUsage);

module.exports = router;
