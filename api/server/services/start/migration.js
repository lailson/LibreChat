const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');
const {
  logAgentMigrationWarning,
  logPromptMigrationWarning,
  checkAgentPermissionsMigration,
  checkPromptPermissionsMigration,
} = require('@librechat/api');
const { getProjectByName, dedupeGlobalProject } = require('~/models/Project');
const { Agent, PromptGroup, Project } = require('~/db/models');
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
    await Project.syncIndexes();
  } catch (error) {
    logger.error('Failed to ensure global project integrity:', error);
  }
}

/**
 * Check if permissions migrations are needed for shared resources
 * This runs at the end to ensure all systems are initialized
 */
async function checkMigrations() {
  await ensureGlobalProjectIntegrity();
  try {
    const agentMigrationResult = await checkAgentPermissionsMigration({
      mongoose,
      methods: {
        findRoleByIdentifier,
        getProjectByName,
      },
      AgentModel: Agent,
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
        getProjectByName,
      },
      PromptGroupModel: PromptGroup,
    });
    logPromptMigrationWarning(promptMigrationResult);
  } catch (error) {
    logger.error('Failed to check prompt permissions migration:', error);
  }
}

module.exports = {
  checkMigrations,
};
