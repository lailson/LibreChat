const fs = require('fs');
const os = require('os');
const path = require('path');

const { run, patchManifest, PLACEHOLDER } = require('../apply-app-title.js');

describe('apply-app-title', () => {
  let dir;
  let manifestPath;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aat-'));
    manifestPath = path.join(dir, 'manifest.webmanifest');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ name: 'LabsChat', short_name: 'LabsChat', icons: [] }),
    );
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  function readManifest() {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  }

  test('patches name and short_name from the title', () => {
    run(manifestPath, 'SENAI Chat');
    expect(readManifest()).toMatchObject({ name: 'SENAI Chat', short_name: 'SENAI Chat' });
  });

  test('patchManifest is idempotent (false when already set)', () => {
    expect(patchManifest(manifestPath, 'X')).toBe(true);
    expect(patchManifest(manifestPath, 'X')).toBe(false);
  });

  test('skips when the title is the placeholder', () => {
    run(manifestPath, PLACEHOLDER);
    expect(readManifest().name).toBe('LabsChat');
  });

  test('skips when the title is unset', () => {
    run(manifestPath, '');
    expect(readManifest().name).toBe('LabsChat');
  });

  test('does not throw when the manifest is missing', () => {
    expect(() => run(path.join(dir, 'nope.webmanifest'), 'X')).not.toThrow();
  });
});
