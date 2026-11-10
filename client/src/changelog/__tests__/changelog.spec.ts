/** The root package's version is what the build stamps into Constants.VERSION. */
import { version as appVersion } from '../../../../package.json';
import { releases } from '../index';

const parse = (version: string) => version.split('.').map(Number);

const isNewer = (a: string, b: string) => {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) {
      return (x[i] ?? 0) > (y[i] ?? 0);
    }
  }
  return false;
};

describe("What's new", () => {
  /** The bump of the app version is where the next entry gets written; this is what
   *  makes a release without one fail instead of shipping a stale list. */
  it('opens with the entry for the running app version', () => {
    expect(releases[0]?.version).toBe(appVersion);
  });

  it('lists releases newest first, each once, each with something to say', () => {
    for (const release of releases) {
      expect(release.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(release.items.length).toBeGreaterThan(0);
      release.items.forEach((item) => expect(item.trim()).not.toBe(''));
    }
    releases.slice(1).forEach((release, i) => {
      expect(isNewer(releases[i].version, release.version)).toBe(true);
    });
  });
});
