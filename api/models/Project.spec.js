const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('../../config/connect', () => jest.fn().mockResolvedValue(true));

const { dedupeGlobalProject, syncGlobalProjectIndex } = require('~/models/Project');

const GLOBAL_PROJECT_NAME = 'instance';

let mongoServer;
let projects;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());

  projects = mongoose.connection.db.collection('projects');
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
  jest.clearAllMocks();
});

beforeEach(async () => {
  await projects.deleteMany({});
});

describe('dedupeGlobalProject', () => {
  it('collapses duplicates into the oldest survivor, unions ids, and lets the unique index build', async () => {
    const groupA = new ObjectId();
    const groupB = new ObjectId();
    const survivorId = new ObjectId();

    await projects.insertMany([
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

    const remaining = await projects.find({ name: GLOBAL_PROJECT_NAME }).toArray();
    expect(remaining).toHaveLength(1);

    const survivor = remaining[0];
    expect(String(survivor._id)).toBe(String(survivorId));
    expect(survivor.promptGroupIds.map(String).sort()).toEqual([groupA, groupB].map(String).sort());
    expect(survivor.agentIds.sort()).toEqual(['agent-1', 'agent-2', 'agent-3']);
  });

  it('leaves a single global project untouched', async () => {
    const singleId = new ObjectId();
    await projects.insertOne({ _id: singleId, name: GLOBAL_PROJECT_NAME, agentIds: ['agent-1'] });

    await dedupeGlobalProject();

    const remaining = await projects.find({ name: GLOBAL_PROJECT_NAME }).toArray();
    expect(remaining).toHaveLength(1);
    expect(String(remaining[0]._id)).toBe(String(singleId));
  });
});

describe('syncGlobalProjectIndex', () => {
  it('builds a unique index on name after dedupe', async () => {
    await dedupeGlobalProject();
    await expect(syncGlobalProjectIndex()).resolves.toBeDefined();
  });

  it('rejects duplicate global projects once the unique index exists', async () => {
    await syncGlobalProjectIndex();
    await projects.insertOne({ name: GLOBAL_PROJECT_NAME });

    await expect(projects.insertOne({ name: GLOBAL_PROJECT_NAME })).rejects.toMatchObject({
      code: 11000,
    });
  });
});
