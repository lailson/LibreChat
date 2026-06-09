const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
const { logger } = require('@librechat/data-schemas');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { Constants } = require('librechat-data-provider');

jest.mock('../../config/connect', () => jest.fn().mockResolvedValue(true));

const dbModels = require('~/db/models');

logger.silent = true;

const { GLOBAL_PROJECT_NAME } = Constants;

let mongoServer;
let Project;
let getProjectByName, dedupeGlobalProject;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());

  Project = dbModels.Project;
  ({ getProjectByName, dedupeGlobalProject } = require('~/models/Project'));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
  jest.clearAllMocks();
});

beforeEach(async () => {
  await Project.deleteMany({});
});

describe('getProjectByName', () => {
  it('yields one instance doc under concurrent upserts and never throws E11000', async () => {
    await Project.syncIndexes();

    const results = await Promise.all(
      Array.from({ length: 8 }, () => getProjectByName(GLOBAL_PROJECT_NAME)),
    );

    const ids = new Set(results.map((project) => String(project._id)));
    expect(ids.size).toBe(1);
    expect(await Project.countDocuments({ name: GLOBAL_PROJECT_NAME })).toBe(1);
  });
});

describe('dedupeGlobalProject', () => {
  it('collapses duplicates into the oldest survivor, unions ids, and lets the unique index build', async () => {
    await Project.collection.dropIndexes();

    const groupA = new ObjectId();
    const groupB = new ObjectId();
    const survivorId = new ObjectId();

    await Project.collection.insertMany([
      {
        _id: survivorId,
        name: GLOBAL_PROJECT_NAME,
        promptGroupIds: [groupA],
        agentIds: ['agent-1'],
        createdAt: new Date('2024-01-01T00:00:00Z'),
      },
      {
        _id: new ObjectId(),
        name: GLOBAL_PROJECT_NAME,
        promptGroupIds: [groupB],
        agentIds: ['agent-2'],
        createdAt: new Date('2024-02-01T00:00:00Z'),
      },
      {
        _id: new ObjectId(),
        name: GLOBAL_PROJECT_NAME,
        promptGroupIds: [],
        agentIds: ['agent-1', 'agent-3'],
        createdAt: new Date('2024-03-01T00:00:00Z'),
      },
    ]);

    await dedupeGlobalProject();

    const remaining = await Project.find({ name: GLOBAL_PROJECT_NAME }).lean();
    expect(remaining).toHaveLength(1);

    const survivor = remaining[0];
    expect(String(survivor._id)).toBe(String(survivorId));
    expect(survivor.promptGroupIds.map(String).sort()).toEqual([groupA, groupB].map(String).sort());
    expect(survivor.agentIds.sort()).toEqual(['agent-1', 'agent-2', 'agent-3']);

    await expect(Project.syncIndexes()).resolves.toBeDefined();
  });
});
