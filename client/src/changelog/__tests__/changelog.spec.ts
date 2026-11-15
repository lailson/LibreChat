/** The root package's version is what the build stamps into Constants.VERSION. */
import { version as appVersion } from '../../../../package.json';
import { releases } from '../index';

/** Matched without accents and case, on whole words or their stems. A word list can be
 *  worded around, so this backs up the rule in ../index.ts and review; it does not replace them. */
const FINANCIAL = [
  /\bpreco/,
  /\bcobra/,
  /\btarifa/,
  /\bsaldo/,
  /\bcredito/,
  /\bcust(o|os|a|as|am|e|em|ou|eio|ar\w*|ando)\b/,
  /\bfatura/,
  /\bpagamento/,
  /\bpag(o|os|a|as|am|ou|ue|uem|ar\w*|ando)\b/,
  /\bgasto/,
  /\bdinheiro/,
  /\breembols/,
  /\bgratis\b/,
  /\bgratui(t|dad)/,
  /\bcotas?\b/,
  /\d\s*reais\b/,
  /\bcentavo/,
  /\bmensalidade/,
  /\borcamento/,
  /\bboleto/,
  /\bpric(e|es|ing)\b/,
  /\bcosts?\b/,
  /\bbilling\b/,
  /\bbilled\b/,
  /\bcharg(e|ed|es|ing)\b/,
  /\bcredits?\b/,
  /\bdescontos?\b/,
  /\bdolar/,
  /\beuros?\b/,
  /€/,
  /\bus\$/,
  /\br\$/,
  /\$\s*\d/,
  /\bbrl\b/,
  /\busd\b/,
  /\bquota\b/,
  /insufficient_quota/,
  /\b402\b/,
];

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

const allItems = () =>
  releases.flatMap((release) =>
    [...release.novidades, ...release.correcoes].map((item) => ({
      version: release.version,
      item,
    })),
  );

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

  /** A release may end up with nothing to tell users (say, only a price change); it keeps
   *  its entry, and the dialog skips it. An item belongs to one kind, never both, and a key
   *  outside the two kinds (an old `items`) would be neither shown nor checked. */
  it('lists releases newest first, no item blank or under both kinds', () => {
    for (const release of releases) {
      expect(release.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(Object.keys(release).sort()).toEqual(['correcoes', 'novidades', 'version']);
      expect(release.novidades.filter((item) => release.correcoes.includes(item))).toEqual([]);
    }
    allItems().forEach(({ item }) => expect(item.trim()).not.toBe(''));
    releases.slice(1).forEach((release, i) => {
      expect(isNewer(releases[i].version, release.version)).toBe(true);
    });
  });

  /** The notes reach every user of every tenant; prices and billing go in the release PR
   *  and the internal docs instead. */
  it('says nothing about money', () => {
    const financial = allItems().filter(({ item }) => {
      const text = normalize(item);
      return FINANCIAL.some((term) => term.test(text));
    });
    expect(financial).toEqual([]);
  });
});
