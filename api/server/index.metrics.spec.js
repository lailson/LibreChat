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

/* The hook's budget: Jest's 30 s default here, not raised. */
const BOOT_TIMEOUT_MS = 30_000;
/* Room left to fail with a report before Jest times the hook out. */
const BOOT_REPORT_MARGIN_MS = 2_000;
const HEALTH_DEADLINE_MS = 10_000;
const HEALTH_INTERVAL_MS = 30;

describe('Server metrics route', () => {
  jest.setTimeout(BOOT_TIMEOUT_MS);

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
  let listenSpy;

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
    /*
     * index.js listens at module scope and exports only the app, so capture the server to close
     * it. The spy stays until afterAll: index.js registers /health before it calls listen, so a
     * 200 does not mean the server exists yet, and a failed boot can still listen later.
     */
    listenSpy = jest.spyOn(express.application, 'listen');
    app = require('~/server');
    boot.mark('server module loaded');
    await healthCheckPoll(app, boot);
    server = await waitForListen(listenSpy, boot);
    boot.finish();
  }, BOOT_TIMEOUT_MS);

  afterEach(() => {
    process.env.METRICS_SECRET = 'test-secret';
  });

  afterAll(async () => {
    delete process.env.METRICS_SECRET;
    if (!boot.done()) {
      // The hook's own failure already fails every test; this adds where it stopped.
      console.error(`Server metrics boot did not finish: ${boot.report()}`);
    }
    // A boot that failed before listen may still listen once this hook has given up on it.
    // `clearMocks` empties the spy before each test, so this is only that late listen.
    server ??= listenSpy?.mock.results[0]?.value;
    listenSpy?.mockRestore();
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
    startedAt: () => start,
    /** Wall-clock end of the hook's budget, minus room to report before Jest's own timeout. */
    deadline: () => start + BOOT_TIMEOUT_MS - BOOT_REPORT_MARGIN_MS,
    report: () =>
      `${marks.length > 0 ? marks.join(', ') : 'no step finished'} (now +${Date.now() - start} ms)`,
  };
}

/**
 * Polls /health until 200, for at most HEALTH_DEADLINE_MS and never past the hook's budget. A
 * count of retries stretches with every slow request and could outlast the hook, failing as a
 * bare hook timeout; the deadline fails first, with each change of answer and the boot steps.
 * index.js only registers /health late in its boot, so the 404 → 200 change dates that point.
 */
async function healthCheckPoll(app, boot) {
  const deadline = Math.min(Date.now() + HEALTH_DEADLINE_MS, boot.deadline());
  let last = 'no response';
  let lastKind;
  while (Date.now() < deadline) {
    let kind;
    try {
      const response = await request(app)
        .get('/health')
        .timeout(Math.max(1, deadline - Date.now()));
      kind = String(response.status);
      last = `${response.status} ${String(response.text ?? '').slice(0, 120)}`.trim();
    } catch (error) {
      kind = error.code ?? error.message;
      last = kind;
    }
    // Marks only a change of status (or error), so a body that varies cannot flood the report.
    if (kind !== lastKind) {
      boot.mark(`/health ${kind}`);
      lastKind = kind;
    }
    if (kind === '200') {
      return;
    }
    await sleep(HEALTH_INTERVAL_MS);
  }
  throw new Error(
    `App did not become healthy within ${Math.round(deadline - boot.startedAt())} ms of boot (last /health: ${last}); ${boot.report()}`,
  );
}

/** Waits, within the hook's budget, for index.js to call listen after /health answered; returns its server. */
async function waitForListen(listenSpy, boot) {
  while (listenSpy.mock.results.length === 0) {
    if (Date.now() >= boot.deadline()) {
      throw new Error(`App answered /health but never called listen; ${boot.report()}`);
    }
    await sleep(HEALTH_INTERVAL_MS);
  }
  boot.mark('listening');
  return listenSpy.mock.results[0].value;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
