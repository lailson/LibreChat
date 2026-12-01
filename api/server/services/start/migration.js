const mongoose = require('mongoose');
const { logger, runAsSystem } = require('@librechat/data-schemas');
const {
  logAgentMigrationWarning,
  logPromptMigrationWarning,
  checkAgentPermissionsMigration,
  checkPromptPermissionsMigration,
} = require('@librechat/api');
const { dedupeGlobalProject, syncGlobalProjectIndex } = require('~/models/Project');
const { findRoleByIdentifier } = require('~/models');

/**
 * Collapse any pre-existing duplicate global "instance" projects and (re)build the
 * unique index on `name`. The unique index is what serializes instance creation
 * across concurrent callers / app fronts sharing one database; it cannot build while
 * duplicates remain, so dedupe first.
 */
async function ensureGlobalProjectIntegrity() {
  try {
    await dedupeGlobalProject();
    await syncGlobalProjectIndex();
  } catch (error) {
    logger.error('Failed to ensure global project integrity:', error);
  }
}

/**
 * Check if permissions migrations are needed for shared resources
 * This runs at the end to ensure all systems are initialized.
 * The checks are read-only and count every tenant, so they run as system.
 */
async function checkMigrations() {
  await ensureGlobalProjectIntegrity();
  await runAsSystem(checkPermissionsMigrations);
}

async function checkPermissionsMigrations() {
  try {
    const agentMigrationResult = await checkAgentPermissionsMigration({
      mongoose,
      methods: {
        findRoleByIdentifier,
      },
      AgentModel: mongoose.models.Agent,
    });
    logAgentMigrationWarning(agentMigrationResult);
  } catch (error) {
    logger.error('Failed to check agent permissions migration:', error);
  }
  try {
    const promptMigrationResult = await checkPromptPermissionsMigration({
      mongoose,
      methods: {
        findRoleByIdentifier,
      },
      PromptGroupModel: mongoose.models.PromptGroup,
    });
    logPromptMigrationWarning(promptMigrationResult);
  } catch (error) {
    logger.error('Failed to check prompt permissions migration:', error);
  }
}

module.exports = {
  checkMigrations,
};
