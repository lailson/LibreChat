const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');
const { deleteAllUserSessions } = require('~/models');
const getLogStores = require('./getLogStores');
const logViolation = require('./logViolation');

// Mock deleteAllUserSessions since we're testing counter/ban logic, not session deletion
jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  deleteAllUserSessions: jest.fn().mockResolvedValue(true),
}));

/**
 * The counter behind logViolation must behave identically whether the same
 * violations arrive sequentially or as one concurrent burst: N calls with
 * score S leave the counter at N*S, and the ban fires exactly when a call
 * crosses a BAN_INTERVAL multiple (the sequential thresholds). The old
 * get → +score → set lost increments under a burst and deferred the ban.
 */
describe('logViolation', () => {
  let mongoServer;
  let req, res;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const mongoUri = mongoServer.getUri();
    await mongoose.connect(mongoUri);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(() => {
    req = {
      ip: '127.0.0.1',
      cookies: {
        refreshToken: 'someToken',
      },
    };
    res = {
      clearCookie: jest.fn(),
    };
    process.env.BAN_VIOLATIONS = 'true';
    process.env.BAN_DURATION = '7200000'; // 2 hours in ms
    process.env.BAN_INTERVAL = '20';
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const makeErrorMessage = () => ({
    type: ViolationTypes.MESSAGE_LIMIT,
    spec: '`logViolation` counter atomicity',
  });

  it('returns early when the request has no user', async () => {
    await logViolation(req, res, ViolationTypes.MESSAGE_LIMIT, makeErrorMessage(), 1);
    expect(deleteAllUserSessions).not.toHaveBeenCalled();
  });

  it('a burst of 4 concurrent calls with score 5 counts 20 and bans exactly once', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    req.user = { id: userId };
    const violationLogs = getLogStores(ViolationTypes.MESSAGE_LIMIT);
    await violationLogs.delete(userId);

    const messages = Array.from({ length: 4 }, () => makeErrorMessage());
    await Promise.all(
      messages.map((errorMessage) =>
        logViolation(req, res, ViolationTypes.MESSAGE_LIMIT, errorMessage, 5),
      ),
    );

    // 4 concurrent increments of 5 must land 20 — not the 5 a lost-update burst used to leave.
    expect(await violationLogs.get(userId)).toBe(20);

    // Same thresholds as the sequential case: only the call whose count crossed
    // the interval multiple bans (15 -> 20 with BAN_INTERVAL=20).
    const banned = messages.filter((errorMessage) => errorMessage.ban === true);
    expect(banned).toHaveLength(1);
    expect(banned[0].prev_count).toBe(15);
    expect(banned[0].violation_count).toBe(20);
    expect(deleteAllUserSessions).toHaveBeenCalledTimes(1);

    const sortedCounts = messages
      .map((errorMessage) => errorMessage.violation_count)
      .sort((a, b) => a - b);
    expect(sortedCounts).toEqual([5, 10, 15, 20]);

    // The general log's get → push → set is unchanged by this fix and can drop
    // siblings under a burst (as it always could); assert only that whatever
    // landed is well-formed and has the user_id stripped.
    const general = getLogStores(ViolationTypes.GENERAL);
    const entries = (await general.get(userId)) ?? [];
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries.every((entry) => entry.user_id === undefined)).toBe(true);
    expect(entries.every((entry) => entry.prev_count !== undefined)).toBe(true);
    await general.delete(userId);
    await violationLogs.delete(userId);
  });

  it('a burst under the interval threshold counts every score and bans nobody', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    req.user = { id: userId };
    const violationLogs = getLogStores(ViolationTypes.MESSAGE_LIMIT);
    await violationLogs.delete(userId);

    const messages = Array.from({ length: 3 }, () => makeErrorMessage());
    await Promise.all(
      messages.map((errorMessage) =>
        logViolation(req, res, ViolationTypes.MESSAGE_LIMIT, errorMessage, 5),
      ),
    );

    expect(await violationLogs.get(userId)).toBe(15);
    expect(messages.some((errorMessage) => errorMessage.ban === true)).toBe(false);
    expect(deleteAllUserSessions).not.toHaveBeenCalled();
    await violationLogs.delete(userId);
    await getLogStores(ViolationTypes.GENERAL).delete(userId);
  });

  it('21 sequential score-1 violations ban exactly once, at 20', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    req.user = { id: userId };
    const violationLogs = getLogStores(ViolationTypes.MESSAGE_LIMIT);
    await violationLogs.delete(userId);

    let banned = 0;
    let bannedAt;
    for (let i = 0; i < 21; i++) {
      const errorMessage = makeErrorMessage();
      await logViolation(req, res, ViolationTypes.MESSAGE_LIMIT, errorMessage, 1);
      if (errorMessage.ban === true) {
        banned++;
        bannedAt = errorMessage.violation_count;
      }
    }

    expect(await violationLogs.get(userId)).toBe(21);
    expect(banned).toBe(1);
    expect(bannedAt).toBe(20);
    await violationLogs.delete(userId);
    await getLogStores(ViolationTypes.GENERAL).delete(userId);
  });

  it('does not ban when BAN_VIOLATIONS is off but still counts', async () => {
    // banViolation reads BAN_VIOLATIONS once at module load, so toggling it
    // requires a fresh module graph (its own spec cannot cross a threshold
    // for the same reason).
    process.env.BAN_VIOLATIONS = 'false';
    jest.resetModules();
    const logViolationFresh = require('./logViolation');
    const getLogStoresFresh = require('./getLogStores');
    const { deleteAllUserSessions: deleteAllUserSessionsFresh } = require('~/models');

    const userId = new mongoose.Types.ObjectId().toString();
    req.user = { id: userId };
    const violationLogs = getLogStoresFresh(ViolationTypes.MESSAGE_LIMIT);
    await violationLogs.delete(userId);

    const messages = Array.from({ length: 4 }, () => makeErrorMessage());
    await Promise.all(
      messages.map((errorMessage) =>
        logViolationFresh(req, res, ViolationTypes.MESSAGE_LIMIT, errorMessage, 5),
      ),
    );

    expect(await violationLogs.get(userId)).toBe(20);
    expect(messages.some((errorMessage) => errorMessage.ban === true)).toBe(false);
    expect(deleteAllUserSessionsFresh).not.toHaveBeenCalled();
    await violationLogs.delete(userId);
    await getLogStoresFresh(ViolationTypes.GENERAL).delete(userId);
    delete process.env.BAN_VIOLATIONS;
    jest.resetModules();
  });
});
