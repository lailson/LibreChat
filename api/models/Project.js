const mongoose = require('mongoose');
const { buildIndexWithRetry } = require('@librechat/data-schemas');

const GLOBAL_PROJECT_NAME = 'instance';

const getProjectsCollection = () => mongoose.connection.db.collection('projects');

/**
 * Merge duplicate global "instance" projects into the oldest one, deleting the rest.
 * Unions promptGroupIds/agentIds onto the survivor so a unique index on `name` can
 * build on databases that accumulated duplicates before the upsert was guarded.
 *
 * Operates on the raw `projects` collection (upstream removed the Mongoose model but
 * its migrations still read `db.collection('projects')` directly).
 *
 * @returns {Promise<void>}
 */
const dedupeGlobalProject = async function () {
  const projects = getProjectsCollection();
  const duplicates = await projects
    .find({ name: GLOBAL_PROJECT_NAME })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();

  if (duplicates.length <= 1) {
    return;
  }

  const [survivor, ...rest] = duplicates;
  const promptGroupIds = rest.flatMap((project) => project.promptGroupIds ?? []);
  const agentIds = rest.flatMap((project) => project.agentIds ?? []);

  await projects.updateOne(
    { _id: survivor._id },
    {
      $addToSet: {
        promptGroupIds: { $each: promptGroupIds },
        agentIds: { $each: agentIds },
      },
    },
  );

  await projects.deleteMany({ _id: { $in: rest.map((project) => project._id) } });
};

/**
 * Ensure the unique index on `name` exists, serializing global-project creation
 * across concurrent callers sharing one database. Cannot build while duplicates
 * remain, so run dedupeGlobalProject first.
 *
 * @returns {Promise<string>} Name of the index created.
 */
const syncGlobalProjectIndex = async function () {
  return buildIndexWithRetry(
    () => getProjectsCollection().createIndex({ name: 1 }, { unique: true }),
    'createIndex(projects.name unique)',
  );
};

module.exports = {
  dedupeGlobalProject,
  syncGlobalProjectIndex,
};
