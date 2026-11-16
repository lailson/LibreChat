const mongoose = require('mongoose');
const { createMethods } = require('@librechat/data-schemas');
const { matchModelName, findMatchingPattern, isDeploymentSkillId } = require('@librechat/api');
const getLogStores = require('~/cache/getLogStores');

/** Set by the share offer service once it loads; until then share grants confer nothing. */
const shareGrantsGate = { isEnabled: async () => false };

const methods = createMethods(mongoose, {
  matchModelName,
  findMatchingPattern,
  isExternalSkillId: isDeploymentSkillId,
  getCache: getLogStores,
  isShareGrantsEnabled: () => shareGrantsGate.isEnabled(),
});

const seedDatabase = async () => {
  await methods.initializeRoles();
  await methods.seedDefaultRoles();
  await methods.ensureDefaultCategories();
  await methods.seedSystemGrants();
};

module.exports = {
  ...methods,
  seedDatabase,
  setShareGrantsCheck: (isEnabled) => {
    shareGrantsGate.isEnabled = isEnabled;
  },
};
