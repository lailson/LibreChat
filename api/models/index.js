const mongoose = require('mongoose');
const { createMethods } = require('@librechat/data-schemas');
const { matchModelName, findMatchingPattern, isDeploymentSkillId } = require('@librechat/api');
const getLogStores = require('~/cache/getLogStores');

/** Set by the share offer service once it loads; until then share grants confer nothing. */
const shareGrantsGate = { isEnabled: async () => false };

/**
 * Set at startup (`setWeeklyResetResolvers`): the config service requires these models, so it
 * cannot be required here. Until then a weekly reset answers WEEKLY_DISABLED.
 */
const weeklyResetGate = {
  resolvePolicy: async () => undefined,
  resolveInitialBalance: async () => undefined,
};

const methods = createMethods(mongoose, {
  weekly: {
    resolvePolicy: (user) => weeklyResetGate.resolvePolicy(user),
    resolveInitialBalance: (user) => weeklyResetGate.resolveInitialBalance(user),
  },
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
  setWeeklyResetResolvers: ({ resolvePolicy, resolveInitialBalance }) => {
    weeklyResetGate.resolvePolicy = resolvePolicy;
    weeklyResetGate.resolveInitialBalance = resolveInitialBalance;
  },
};
