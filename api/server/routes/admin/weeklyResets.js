const express = require('express');
const { createAdminWeeklyResetsHandlers } = require('@librechat/api');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { getAppConfig } = require('~/server/services/Config');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireReadBalances = requireCapability(SystemCapabilities.READ_BALANCES);
const requireManageBalances = requireCapability(SystemCapabilities.MANAGE_BALANCES);

const handlers = createAdminWeeklyResetsHandlers({
  getAppConfig,
  resetWindow: db.resetWindow,
  getWeeklyReset: db.getWeeklyReset,
  recordAuditEntry: db.recordAuditEntry,
});

/** Fork: weekly usage reset for the operations panel, gated like balance adjustments. */
router.use(requireJwtAuth, requireAdminAccess);

/** Literal sub-paths MUST precede the parameterized ones. */
router.get('/capabilities', requireReadBalances, handlers.getCapabilities);
router.get('/:userId/:operationId', requireReadBalances, handlers.getReset);
router.post('/', requireManageBalances, handlers.createReset);

module.exports = router;
