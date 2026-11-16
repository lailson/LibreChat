const { logger } = require('@librechat/data-schemas');
const { createShareOfferHandlers, createShareOffersDeploymentCheck } = require('@librechat/api');
const { getEffectivePermissions } = require('~/server/services/PermissionService');
const { getAppConfig } = require('~/server/services/Config');
const db = require('~/models');

module.exports = {
  ...createShareOfferHandlers({
    offers: db,
    findUser: db.findUser,
    findRoleById: db.findRoleById,
    findRoleByIdentifier: db.findRoleByIdentifier,
    getAgent: db.getAgent,
    getPromptGroup: db.getPromptGroup,
    getEffectivePermissions,
    recordAuditEntry: (input, options) => db.recordAuditEntry(input, options),
    logger,
  }),
  isShareOffersDeployed: createShareOffersDeploymentCheck(getAppConfig),
};
