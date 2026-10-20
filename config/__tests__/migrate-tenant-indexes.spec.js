/**
 * Mocks connect and the migration on purpose: this jest project runs without a transform and
 * cannot load the api chain (see the skip note in migrate-prompt-permissions.spec.js), so an
 * import-time signal handler is stood in for by listeners registered before require.
 *
 * The script runs on require, so each case loads it in isolation with connect and the migration
 * mocked, and process.exit stubbed. What it pins: signal handlers registered on import (as
 * LeaderElection's resign-only SIGTERM/SIGINT once were) do not keep the process alive, and the
 * script always ends with an explicit exit carrying the right code.
 */
jest.mock('../connect', () => jest.fn().mockResolvedValue(true));
jest.mock('@librechat/data-schemas', () => ({ migrateTenantIndexes: jest.fn() }));

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('migrate-tenant-indexes', () => {
  let saved;
  let exit;

  beforeEach(() => {
    saved = { SIGTERM: process.listeners('SIGTERM'), SIGINT: process.listeners('SIGINT') };
    exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined);
    process.exitCode = undefined;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    exit.mockRestore();
    process.exitCode = undefined;
    for (const signal of ['SIGTERM', 'SIGINT']) {
      process.removeAllListeners(signal);
      saved[signal].forEach((listener) => process.on(signal, listener));
    }
  });

  const run = async (migrate) => {
    jest.isolateModules(() => {
      require('@librechat/data-schemas').migrateTenantIndexes.mockImplementation(migrate);
      // what LeaderElection did at import: a handler that resigns and keeps the process alive
      process.on('SIGTERM', () => {});
      process.on('SIGINT', () => {});
      require('../migrate-tenant-indexes');
    });
    await flush();
  };

  it('restores the default termination: no import-time signal handler survives', async () => {
    await run(async () => ({ errors: [] }));
    expect(process.listenerCount('SIGTERM')).toBe(0);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });

  it('exits 0 after a clean migration, without waiting for open handles', async () => {
    await run(async () => ({ errors: [] }));
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('exits 1 when the migration reports errors', async () => {
    await run(async () => ({ errors: [{ index: 'x' }] }));
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('exits 1 when the migration throws', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await run(async () => {
      throw new Error('boom');
    });
    expect(exit).toHaveBeenCalledWith(1);
  });
});
