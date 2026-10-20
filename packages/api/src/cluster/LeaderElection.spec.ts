jest.mock('~/cache/cacheConfig', () => ({ cacheConfig: { USE_REDIS: true } }));
jest.mock('~/cache/redisClients', () => ({
  ioredisClient: { get: jest.fn(), set: jest.fn(), eval: jest.fn() },
}));
jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
/** The real config pulls the whole `~/utils` barrel, which makes each isolated import slow. */
jest.mock('./config', () => ({
  clusterConfig: {
    LEADER_LEASE_DURATION: 25,
    LEADER_RENEW_INTERVAL: 10,
    LEADER_RENEW_ATTEMPTS: 3,
    LEADER_RENEW_RETRY_DELAY: 0.5,
  },
}));
jest.mock('~/cache/redisTelemetry', () => ({
  instrumentIORedisClient: (client: unknown) => client,
  RedisUseCases: { LEADER_ELECTION: 'leader' },
}));

import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { transformFileSync } from '@babel/core';
import * as shutdown from '~/app/shutdown';
import { ioredisClient } from '~/cache/redisClients';
import { LeaderElection } from './LeaderElection';

describe('concurrent leader ownership checks', () => {
  const election = new LeaderElection();
  const redis = ioredisClient as jest.Mocked<NonNullable<typeof ioredisClient>>;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    jest.spyOn(Math, 'random').mockReturnValue(0);
  });

  afterEach(() => {
    election.clearRefreshTimer();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('reports leadership to both startup callers after one wins SET NX', async () => {
    redis.get
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(election.UUID);
    redis.set.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
    const result = Promise.all([election.isLeader(), election.isLeader()]);
    await jest.advanceTimersByTimeAsync(0);
    expect(await result).toEqual([true, true]);
    expect(redis.set).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(1);
  });

  it.each(['another-process', null])(
    'does not claim another or missing lease: %s',
    async (owner) => {
      redis.get.mockResolvedValueOnce(null).mockResolvedValue(owner);
      redis.set.mockResolvedValue(null);
      const result = election.isLeader();
      await jest.advanceTimersByTimeAsync(0);
      expect(await result).toBe(false);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('does not revive ownership without a renewal timer', async () => {
    redis.get.mockResolvedValueOnce(null).mockResolvedValue(election.UUID);
    redis.set.mockResolvedValue(null);
    const result = election.isLeader();
    await jest.advanceTimersByTimeAsync(0);
    expect(await result).toBe(false);
  });
});

describe('shutdown', () => {
  const election = new LeaderElection();
  const redis = ioredisClient as jest.Mocked<NonNullable<typeof ioredisClient>>;

  beforeEach(() => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    redis.get.mockReset().mockResolvedValueOnce(null).mockResolvedValue(election.UUID);
    redis.set.mockReset().mockResolvedValue('OK');
    redis.eval.mockReset();
  });

  afterEach(() => {
    election.clearRefreshTimer();
    jest.restoreAllMocks();
  });

  it('installs no signal listener at import, keeping Node default termination', () => {
    const before = {
      SIGTERM: process.listenerCount('SIGTERM'),
      SIGINT: process.listenerCount('SIGINT'),
    };
    jest.isolateModules(() => {
      jest.requireActual('./LeaderElection');
    });
    expect(process.listenerCount('SIGTERM')).toBe(before.SIGTERM);
    expect(process.listenerCount('SIGINT')).toBe(before.SIGINT);
  });

  /** A fresh module, since the singleton above has already won and registered its task. */
  it('releases the lease from one graceful-shutdown task, registered on the first win', async () => {
    let Fresh!: typeof LeaderElection;
    let freshShutdown!: typeof shutdown;
    let freshRedis!: typeof redis;
    jest.isolateModules(() => {
      Fresh = jest.requireActual('./LeaderElection').LeaderElection;
      freshShutdown = jest.requireActual('~/app/shutdown');
      freshRedis = jest.requireMock('~/cache/redisClients').ioredisClient;
    });
    const freshRegister = jest.spyOn(freshShutdown, 'registerShutdownTask');
    const fresh = new Fresh();
    const listeners = process.listenerCount('SIGTERM');
    freshRedis.get.mockReset().mockResolvedValueOnce(null).mockResolvedValue(fresh.UUID);
    freshRedis.set.mockReset().mockResolvedValue('OK');
    freshRedis.eval.mockReset();
    try {
      expect(await fresh.isLeader()).toBe(true);
      fresh.clearRefreshTimer();
      freshRedis.get.mockResolvedValueOnce(null);
      expect(await fresh.isLeader()).toBe(true);
    } finally {
      fresh.clearRefreshTimer();
      freshShutdown.__resetShutdownStateForTests();
    }

    expect(process.listenerCount('SIGTERM')).toBe(listeners);
    expect(freshRegister).toHaveBeenCalledTimes(1);
    const [name, task, options] = freshRegister.mock.calls[0];
    expect(name).toBe('leader election');
    expect(options).toEqual({ phase: 'pre-drain', priority: 1000 });

    void task();
    await new Promise((resolve) => setImmediate(resolve));
    expect(freshRedis.eval).toHaveBeenCalledWith(
      expect.stringContaining('del'),
      1,
      LeaderElection.LEADER_KEY,
      fresh.UUID,
    );
  });

  it('does not reclaim the released lease while the server drains', async () => {
    redis.get.mockReset().mockResolvedValue(null);
    jest.spyOn(shutdown, 'isShutdownInProgress').mockReturnValue(true);
    expect(await election.isLeader()).toBe(false);
    expect(redis.get).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('gives back a lease won by an election already in flight when shutdown began', async () => {
    jest.spyOn(shutdown, 'isShutdownInProgress').mockReturnValueOnce(false).mockReturnValue(true);
    expect(await election.isLeader()).toBe(false);
    expect(redis.set).toHaveBeenCalled();
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining('del'),
      1,
      LeaderElection.LEADER_KEY,
      election.UUID,
    );
  });
});

/**
 * The real process, not a listener count: a child loads the compiled module with its dependencies
 * stubbed and gets SIGTERM. Only the outcome a `timeout` wrapper sees is asserted — how it died.
 */
describe('termination of a real process', () => {
  let dir: string;
  let compiled: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leader-election-'));
    compiled = path.join(dir, 'LeaderElection.js');
    const result = transformFileSync(path.join(__dirname, 'LeaderElection.ts'), {
      babelrc: false,
      configFile: false,
      presets: [
        ['@babel/preset-env', { targets: { node: 'current' }, modules: 'commonjs' }],
        '@babel/preset-typescript',
      ],
    });
    fs.writeFileSync(compiled, result?.code ?? '');
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const child = `
    const Module = require('module');
    let owner = null;
    const stubs = {
      '@librechat/data-schemas': { logger: { error() {}, warn() {}, info() {} } },
      '~/app/shutdown': { isShutdownInProgress: () => false, registerShutdownTask() {} },
      '~/cache/redisTelemetry': { instrumentIORedisClient: (c) => c, RedisUseCases: {} },
      '~/cache/cacheConfig': { cacheConfig: { USE_REDIS: true } },
      '~/cache/redisClients': {
        ioredisClient: {
          get: async () => owner,
          set: async (key, value) => ((owner = value), 'OK'),
          eval: async () => {},
        },
      },
      './config': {
        clusterConfig: {
          LEADER_LEASE_DURATION: 25,
          LEADER_RENEW_INTERVAL: 10,
          LEADER_RENEW_ATTEMPTS: 3,
          LEADER_RENEW_RETRY_DELAY: 0.5,
        },
      },
    };
    const load = Module._load;
    Module._load = function (request, ...rest) {
      return request in stubs ? stubs[request] : load.call(this, request, ...rest);
    };
    Math.random = () => 0;
    setInterval(() => {}, 1000);
    const { isLeader } = require(process.env.LEADER_ELECTION_MODULE);
    (process.env.ELECT ? isLeader() : Promise.resolve(false)).then((leader) =>
      console.log('ready', leader),
    );
  `;

  const runAndTerminate = (elect: boolean) =>
    new Promise<{ signal: NodeJS.Signals | null; stdout: string }>((resolve, reject) => {
      const proc = spawn(process.execPath, ['-e', child], {
        env: { PATH: process.env.PATH, LEADER_ELECTION_MODULE: compiled, ELECT: elect ? '1' : '' },
      });
      let stdout = '';
      let stderr = '';
      /** The old behavior hangs here; SIGKILL turns that into an assertable outcome. */
      const hung = setTimeout(() => proc.kill('SIGKILL'), 5000);
      proc.stderr.on('data', (chunk) => (stderr += chunk));
      proc.stdout.on('data', (chunk) => {
        stdout += chunk;
        if (stdout.includes('ready') && !proc.killed) proc.kill('SIGTERM');
      });
      proc.on('error', reject);
      proc.on('exit', (code, signal) => {
        clearTimeout(hung);
        if (!stdout.includes('ready')) reject(new Error(`child failed (${code}): ${stderr}`));
        resolve({ signal, stdout });
      });
    });

  it.each([
    ['only imports the module', false],
    ['holds leadership', true],
  ])('dies from SIGTERM when it %s', async (_case, elect) => {
    const { signal, stdout } = await runAndTerminate(elect);
    expect(stdout).toContain(`ready ${elect}`);
    expect(signal).toBe('SIGTERM');
  });
});
