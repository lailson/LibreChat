jest.mock('~/cache/cacheConfig', () => ({ cacheConfig: { USE_REDIS: true } }));
jest.mock('~/cache/redisClients', () => ({
  ioredisClient: { get: jest.fn(), set: jest.fn(), eval: jest.fn() },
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

describe('shutdown signal handlers', () => {
  const election = new LeaderElection();
  const redis = ioredisClient as jest.Mocked<NonNullable<typeof ioredisClient>>;
  const signals = ['SIGTERM', 'SIGINT'] as const;
  let saved: Record<(typeof signals)[number], NodeJS.SignalsListener[]>;
  let kill: jest.SpyInstance;

  /** Runs with no foreign listeners, so the counts below are LeaderElection's alone. */
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Math, 'random').mockReturnValue(0);
    kill = jest.spyOn(process, 'kill').mockImplementation(() => true);
    saved = { SIGTERM: process.listeners('SIGTERM'), SIGINT: process.listeners('SIGINT') };
    signals.forEach((signal) => process.removeAllListeners(signal));
  });

  afterEach(() => {
    election.clearRefreshTimer();
    jest.restoreAllMocks();
    for (const signal of signals) {
      process.removeAllListeners(signal);
      saved[signal].forEach((listener) => process.on(signal, listener));
    }
  });

  const becomeLeader = async () => {
    redis.get.mockResolvedValueOnce(null).mockResolvedValue(election.UUID);
    redis.set.mockResolvedValue('OK');
    expect(await election.isLeader()).toBe(true);
  };

  it('installs none at import, keeping Node default termination', () => {
    jest.isolateModules(() => {
      jest.requireActual('./LeaderElection');
    });
    expect(process.listenerCount('SIGTERM')).toBe(0);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });

  it('installs them once leadership is won, without stacking on re-election', async () => {
    await becomeLeader();
    election.clearRefreshTimer();
    await becomeLeader();
    expect(process.listenerCount('SIGTERM')).toBe(1);
    expect(process.listenerCount('SIGINT')).toBe(1);
  });

  it.each(signals)('releases the lease on %s and re-raises it when alone', async (signal) => {
    await becomeLeader();
    process.emit(signal, signal);
    await new Promise((resolve) => setImmediate(resolve));
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining('del'),
      1,
      LeaderElection.LEADER_KEY,
      election.UUID,
    );
    expect(process.listenerCount(signal)).toBe(0);
    expect(kill).toHaveBeenCalledWith(process.pid, signal);
  });

  it('leaves the exit to another listener, such as the server graceful shutdown', async () => {
    const gracefulShutdown = jest.fn();
    process.on('SIGTERM', gracefulShutdown);
    await becomeLeader();
    process.emit('SIGTERM', 'SIGTERM');
    await new Promise((resolve) => setImmediate(resolve));
    expect(redis.eval).toHaveBeenCalled();
    expect(gracefulShutdown).toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  });

  it('removes them when the lease is lost on renewal', async () => {
    jest.useFakeTimers();
    try {
      redis.get.mockResolvedValueOnce(null).mockResolvedValue(election.UUID);
      redis.set.mockResolvedValue('OK');
      const leader = election.isLeader();
      await jest.advanceTimersByTimeAsync(0);
      expect(await leader).toBe(true);
      expect(process.listenerCount('SIGTERM')).toBe(1);
      redis.eval.mockResolvedValue(0);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(process.listenerCount('SIGTERM')).toBe(0);
      expect(process.listenerCount('SIGINT')).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

/**
 * The real process, not a listener count: a child loads the compiled module with its dependencies
 * stubbed and gets SIGTERM. Only the outcome a `timeout` wrapper sees is asserted — how it died.
 */
describe('signal handling in a real process', () => {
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
      '~/cache/redisTelemetry': { instrumentIORedisClient: (c) => c, RedisUseCases: {} },
      '~/cache/cacheConfig': { cacheConfig: { USE_REDIS: true } },
      '~/cache/redisClients': {
        ioredisClient: {
          get: async () => owner,
          set: async (key, value) => ((owner = value), 'OK'),
          eval: async () => ((owner = null), console.log('resigned')),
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

  it('dies from SIGTERM when it only imports the module', async () => {
    const { signal, stdout } = await runAndTerminate(false);
    expect(stdout).toContain('ready false');
    expect(signal).toBe('SIGTERM');
  });

  it('releases the lease, then dies from SIGTERM, when it holds leadership', async () => {
    const { signal, stdout } = await runAndTerminate(true);
    expect(stdout).toContain('ready true');
    expect(stdout).toContain('resigned');
    expect(signal).toBe('SIGTERM');
  });
});
