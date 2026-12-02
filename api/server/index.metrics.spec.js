const fs = require('fs');
const { promisify } = require('util');
const express = require('express');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

// Self-hosted runners compartilham /tmp entre jobs paralelos na mesma
// máquina: raiz única por processo, senão dois jobs de API pisam um no outro
// (EACCES em index.html — visto nos 3 runners org, 13/09).
const mockTmpRoot = require('fs').mkdtempSync(
  require('path').join(require('os').tmpdir(), 'lc-spec-'),
);
const mockTmpPaths = {
  uploads: mockTmpRoot,
  dist: require('path').join(mockTmpRoot, 'dist'),
  fonts: require('path').join(mockTmpRoot, 'fonts'),
  assets: require('path').join(mockTmpRoot, 'assets'),
};

jest.mock('~/server/services/Config', () => ({
  syncStaticTools: jest.fn().mockResolvedValue(undefined),
  loadCustomConfig: jest.fn(() => Promise.resolve({})),
  getAppConfig: jest.fn().mockResolvedValue({
    paths: mockTmpPaths,
    fileStrategy: 'local',
    imageOutputType: 'PNG',
  }),
  mergeAppTools: jest.fn().mockResolvedValue(undefined),
  setCachedTools: jest.fn(),
}));

jest.mock('~/app/clients/tools', () => ({
  createOpenAIImageTools: jest.fn(() => []),
  createYouTubeTools: jest.fn(() => []),
  manifestToolMap: {},
  toolkits: [],
}));

jest.mock('~/config', () => ({
  createMCPServersRegistry: jest.fn(),
  createMCPManager: jest.fn().mockResolvedValue({
    getAppToolFunctions: jest.fn().mockResolvedValue({}),
  }),
}));

jest.mock('~/server/services/Agents/triggers', () => ({
  initializeAgentTriggerService: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('~/server/services/Schedules', () => ({
  initializeScheduleEngine: jest.fn().mockResolvedValue(undefined),
}));

describe('Server metrics route', () => {
  jest.setTimeout(30_000);

  let mongoServer;
  let app;
  let server;

  const originalReadFileSync = fs.readFileSync;

  beforeAll(() => {
    fs.readFileSync = function (filepath, options) {
      if (filepath.includes('index.html')) {
        return '<!DOCTYPE html><html><head><title>LibreChat</title></head><body><div id="root"></div></body></html>';
      }
      return originalReadFileSync(filepath, options);
    };
  });

  afterAll(() => {
    fs.readFileSync = originalReadFileSync;
  });

  /*
   * Where the boot spent its time. Run 46864099330 (attempt 1) timed this hook out at 30 s after
   * the seed had run, with nothing saying which step was slow; a hook timeout leaves the hook
   * running, so afterAll prints how far it got.
   */
  const boot = createBootClock();

  beforeAll(async () => {
    boot.begin();
    const fs = require('fs');
    const path = require('path');

    Object.values(mockTmpPaths).forEach((dir) => {
      if (dir !== mockTmpRoot && !fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    });

    fs.writeFileSync(
      path.join(mockTmpPaths.dist, 'index.html'),
      '<!DOCTYPE html><html><head><title>LibreChat</title></head><body><div id="root"></div></body></html>',
    );

    mongoServer = await MongoMemoryServer.create();
    boot.mark('mongod started');
    process.env.MONGO_URI = mongoServer.getUri();
    process.env.PORT = '0';
    process.env.METRICS_SECRET = 'test-secret';
    /* index.js listens at module scope and exports only the app, so capture the server to close it. */
    const listenSpy = jest.spyOn(express.application, 'listen');
    try {
      app = require('~/server');
      boot.mark('server module loaded');
      await healthCheckPoll(app, boot);
      boot.mark('healthy');
      boot.finish();
    } finally {
      // Captured even when the poll fails, so afterAll can still close it.
      server = listenSpy.mock.results[0]?.value;
      listenSpy.mockRestore();
    }
  });

  afterEach(() => {
    process.env.METRICS_SECRET = 'test-secret';
  });

  afterAll(async () => {
    delete process.env.METRICS_SECRET;
    if (!boot.done()) {
      // The hook's own failure already fails every test; this adds where it stopped.
      console.error(`Server metrics boot did not finish: ${boot.report()}`);
    }
    if (server) {
      await promisify(server.close).call(server);
    }
    await mongoServer?.stop();
    await mongoose.disconnect();
  });

  it('returns 401 at /metrics when METRICS_SECRET is unset', async () => {
    const response = await request(app).get('/metrics');
    expect(response.status).toBe(401);
  });

  it('returns 401 at /metrics when no token provided', async () => {
    process.env.METRICS_SECRET = 'test-secret';

    const response = await request(app).get('/metrics');

    expect(response.status).toBe(401);
  });

  it('returns 401 at /metrics when wrong token provided', async () => {
    process.env.METRICS_SECRET = 'test-secret';

    const response = await request(app).get('/metrics').set('Authorization', 'Bearer wrong-token');

    expect(response.status).toBe(401);
  });

  it('returns 401 at /metrics when the bearer scheme is omitted', async () => {
    process.env.METRICS_SECRET = 'test-secret';

    const response = await request(app).get('/metrics').set('Authorization', 'test-secret');

    expect(response.status).toBe(401);
  });

  it('returns 401 at /metrics for non-bearer auth schemes', async () => {
    process.env.METRICS_SECRET = 'test-secret';

    const response = await request(app).get('/metrics').set('Authorization', 'Basic test-secret');

    expect(response.status).toBe(401);
  });

  it('exposes Prometheus metrics at /metrics with correct bearer token', async () => {
    process.env.METRICS_SECRET = 'test-secret';

    const response = await request(app).get('/metrics').set('Authorization', 'Bearer test-secret');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/text\/plain/);
    expect(response.text).toMatch(/^# HELP /m);
    expect(response.text).toMatch(/^# TYPE /m);
  });

  it('accepts lowercase bearer scheme at /metrics', async () => {
    process.env.METRICS_SECRET = 'test-secret';

    const response = await request(app).get('/metrics').set('Authorization', 'bearer test-secret');

    expect(response.status).toBe(200);
  });
});

/** Elapsed time of each boot step, so a timeout names the slow one. */
function createBootClock() {
  let start = Date.now();
  let finished = false;
  const marks = [];
  return {
    begin: () => {
      start = Date.now();
    },
    mark: (step) => marks.push(`${step} +${Date.now() - start} ms`),
    finish: () => {
      finished = true;
    },
    done: () => finished,
    report: () =>
      `${marks.length > 0 ? marks.join(', ') : 'no step finished'} (now +${Date.now() - start} ms)`,
  };
}

const HEALTH_DEADLINE_MS = 10_000;
const HEALTH_INTERVAL_MS = 30;

/**
 * Polls /health until 200 for at most HEALTH_DEADLINE_MS of wall-clock time. A count of retries
 * stretches with every slow request and could outlast the hook, failing as a bare hook timeout;
 * the deadline fails first, with the last answer and the boot steps.
 */
async function healthCheckPoll(app, boot) {
  const deadline = Date.now() + HEALTH_DEADLINE_MS;
  let last = 'no response';
  let first = true;
  while (Date.now() < deadline) {
    try {
      const response = await request(app)
        .get('/health')
        .timeout(Math.max(1, deadline - Date.now()));
      if (first) {
        boot.mark('first /health answer');
        first = false;
      }
      if (response.status === 200) {
        return;
      }
      last = `${response.status} ${response.text}`;
    } catch (error) {
      last = error.code ?? error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, HEALTH_INTERVAL_MS));
  }
  throw new Error(
    `App did not become healthy within ${HEALTH_DEADLINE_MS} ms (last /health: ${last}); ${boot.report()}`,
  );
}
