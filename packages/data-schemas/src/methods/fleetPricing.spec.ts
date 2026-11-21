/**
 * Ported from api/models/fleetPricing.spec.js at v0.2.10 (commit c200487b8).
 * Same nine blocks, same fixture. On 0.8.4 the methods were plain exports of
 * tx.js. Here they come from createTxMethods, wired with the two helpers this
 * package inlines for its tests rather than importing @librechat/api — see
 * test-helpers.ts for why, and tokens.fleet.spec.ts in packages/api for the
 * same resolution run under the production helpers.
 *
 * Three assertions are NEW relative to the fork, each from review of the port:
 * the base completion rate below a premium threshold (the fork pinned only the
 * prompt there), the flat cache read below it (the fork built `below` in that
 * block and never used it), and a
 * guard that `changesOn` parses — `Date.now() >= NaN` is false forever, which
 * would switch a dated-rate alarm off without a sound.
 *
 * The parity suite next door proves the TABLE equals the fork's. This file
 * proves what the fork proved about the FLEET: every served model resolves to
 * its own key, keeps a cache twin or is exempt by name, tiers above its
 * threshold, and every dated rate is billed on both sides of its step.
 *
 * Not hypothetical, and the list grew on 2026-09-09:
 *
 *   - PR #26 removed nine keys and their assertions together, and CI passed;
 *   - on 2026-08-16 and 2026-08-26 `moonshotai/kimi-k2.7-code` billed 2.00/5.00
 *     instead of its own rate, because it matched the `moonshot` key;
 *   - `z-ai/glm-5.2` carried `z-ai/glm-5.1`'s price for six days, 3.45x, and
 *     the fixture carried the same number so the test agreed with itself.
 */
import fs from 'fs';
import path from 'path';
import { EModelEndpoint } from 'librechat-data-provider';
import {
  FLEET_MODELS,
  FULL_INPUT_CACHE_WRITE,
  PRICING_GAPS,
  PREMIUM_TIERS,
  DATED_RATES,
  NO_CACHE_RATE,
  FLEET_LEAD_DAYS,
  fleetRateAt,
} from './__fixtures__/fleetPricing.fixture';
import {
  createTxMethods,
  tokenValues,
  cacheTokenValues,
  datedTokenValues,
  premiumTokenValues,
  premiumCacheTokenValues,
} from './tx';
import { matchModelName, findMatchingPattern } from './test-helpers';
import { haCasos, exigeCasos } from './__fixtures__/eachOrNone';

/** The fork's release version, which the release gate matches to the tag. */
const TREE_VERSION: string = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'package.json'), 'utf8'),
).version;

/** `X.Y.Z` with an optional prerelease, which sorts below its release. */
const versionParts = (v: string): [number, number, number, number] | null => {
  const m = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? 0 : 1] : null;
};
const compareVersions = (a: number[], b: number[]) => a.reduce((acc, x, i) => acc || x - b[i], 0);

const { getValueKey, getMultiplier, getCacheMultiplier } = createTxMethods(
  {} as typeof import('mongoose'),
  { matchModelName, findMatchingPattern },
);

/** The methods with the clock pinned, for the two sides of a dated step. */
const txAt = (at: number) =>
  createTxMethods({} as typeof import('mongoose'), {
    matchModelName,
    findMatchingPattern,
    now: () => at,
  });

/**
 * One instant for the whole file: what each fleet model must bill then, and the
 * methods pinned to it. Two clock reads could straddle a dated step mid-run.
 */
const SUITE_AT = Date.now();
const FLEET_NOW = FLEET_MODELS.map((m) => fleetRateAt(m, SUITE_AT));
const txNow = txAt(SUITE_AT);

describe('fleet price coverage', () => {
  describe('every served model has an entry of its own', () => {
    test.each(FLEET_NOW)(
      '$model resolves to its own key',
      ({ model, endpoint, prompt, completion }) => {
        // The key must be the model itself. A longer-or-different key means the
        // entry was deleted and a neighbour took over — the PR #26 failure.
        expect(tokenValues[model]).toBeDefined();
        for (const args of [{ model, endpoint }, { model }]) {
          expect(getValueKey(model, args.endpoint)).toBe(model);
          expect(txNow.getMultiplier({ ...args, tokenType: 'prompt' })).toBe(prompt);
          expect(txNow.getMultiplier({ ...args, tokenType: 'completion' })).toBe(completion);
        }
      },
    );
  });

  describe('a priced model also has a cache rate', () => {
    // The trap that a price key sets, and the reason this block exists:
    // getCacheMultiplier does NOT fall back to the neighbour a model used to
    // inherit. On a miss it returns null and Transaction.js bills the full
    // input rate, so adding a key to tokenValues and forgetting cacheTokenValues
    // makes cached prompt tokens jump — 0.05 to 0.5 for gemini-3-flash-preview,
    // 0.079605 to 0.95526 for deepseek/deepseek-v4-pro. Caught in review, not in
    // production; this keeps it that way.
    const exempt = new Set(NO_CACHE_RATE.map((m) => m.model));
    const cached = FLEET_NOW.filter((m) => !exempt.has(m.model));

    // exigeCasos: empty here would mean every fleet model is cache-exempt,
    // which is not a goal state — it is the cache assertions disappearing.
    if (exigeCasos(cached, 'at least one model that must carry a cache twin')) {
      test.each(cached)('$model has a cache twin', ({ model, endpoint, prompt, cache }) => {
        expect(cacheTokenValues[model]).toBeDefined();

        // Both call shapes. Transaction.js passes no endpoint, so asserting only
        // the endpoint form would test a path production never takes; they agree
        // today, and this is what says so if a future endpoint name collides with
        // a tokenValues key.
        for (const args of [{ model, endpoint }, { model }]) {
          const read = txNow.getCacheMultiplier({ ...args, cacheType: 'read' });
          expect(read).not.toBeNull();
          // A read at or above the input rate means the fallback fired.
          expect(read).toBeLessThan(prompt);

          // Presence is not correctness: without pinning the number, every rate
          // here could be an order of magnitude out and this file would stay
          // green. `cache` is set for the rates this fixture sourced from a
          // provider; the rest are inherited from upstream and not ours to pin.
          if (cache) {
            expect(read).toBe(cache.read);
            // `write` is optional: leaving it out of cacheTokenValues is how a
            // model keeps the tier-aware fallback, which for gemini-2.5-pro is
            // the correct rate on both sides of its 200k step.
            if (cache.write !== undefined) {
              expect(txNow.getCacheMultiplier({ ...args, cacheType: 'write' })).toBe(cache.write);
            }
          }
        }
      });
    }
  });

  test('no cache twin is half-written', () => {
    // A twin with `read` and no `write` is not a smaller version of a twin: on
    // the write side getCacheMultiplier misses, returns null, and Transaction.js
    // bills the full input rate. That is either a bug or a deliberate use of the
    // tier-aware fallback, and the two look identical in the table — so the
    // deliberate ones have to say so in PREMIUM_TIERS.cacheFallsBackOnPurpose.
    //
    // The fixture pins values only for rates this branch sourced from a
    // provider; this check is about shape, so it covers every fleet model.
    const onPurpose = new Set(
      [...PREMIUM_TIERS.filter((t) => t.cacheFallsBackOnPurpose), ...FULL_INPUT_CACHE_WRITE].map(
        (t) => t.model,
      ),
    );
    const exempt = new Set(NO_CACHE_RATE.map((m) => m.model));

    const halfWritten = FLEET_MODELS.filter(({ model }) => {
      if (exempt.has(model) || onPurpose.has(model)) {
        return false;
      }
      const twin = cacheTokenValues[model];
      return twin && (twin.write === undefined || twin.read === undefined);
    }).map((m) => m.model);

    expect(halfWritten).toEqual([]);
  });

  test.each(FULL_INPUT_CACHE_WRITE)('$model keeps full-input cache write billing', ({ model }) => {
    const rate = FLEET_NOW.find((m) => m.model === model);
    expect(rate).toBeDefined();
    expect(cacheTokenValues[model]?.read).toBe(rate?.cache?.read);
    expect(cacheTokenValues[model]?.write).toBeUndefined();
    for (const args of [{ model }, { model, endpoint: rate?.endpoint }]) {
      expect(txNow.getCacheMultiplier({ ...args, cacheType: 'write' })).toBeNull();
      expect(txNow.getMultiplier({ ...args, tokenType: 'prompt' })).toBe(rate?.prompt);
    }
  });

  describe('cache exemptions are exemptions, not omissions', () => {
    // An exempt model that gains a cache rate should leave the list, and a name
    // that no longer matches a fleet model is a stale exemption hiding a gap.
    if (haCasos(NO_CACHE_RATE, 'no model claims a cache exemption')) {
      test.each(NO_CACHE_RATE)('$model is exempt and stays unpriced', ({ model }) => {
        expect(FLEET_MODELS.map((m) => m.model)).toContain(model);
        expect(cacheTokenValues[model]).toBeUndefined();
      });
    }
  });

  describe('an endpoint name is not a price key', () => {
    // getValueKey treats an endpoint that is ALSO a tokenValues key as the key
    // itself and skips pattern matching, so such a model bills the endpoint's
    // rate or, with no rate of its own, the 6.00 defaultRate.
    //
    // Reach: the endpoints this fixture names PLUS every canonical one, since a
    // collision there bills wrong for any tenant, not only ours. What neither
    // covers is a custom endpoint the inventory names and this fixture does not
    // — that lives in labschat-ansible and nothing here reads it.
    const endpoints = [
      ...new Set([
        ...[...FLEET_MODELS, ...PRICING_GAPS].map((m) => m.endpoint),
        ...Object.values(EModelEndpoint),
      ]),
    ];

    it('does not collide today', () => {
      expect(endpoints.filter((e) => tokenValues[e] !== undefined)).toEqual([]);
    });

    // The gate is case-sensitive and the table holds `deepseek` and `grok`, so
    // two of the fleet's endpoints clear it by one capital letter: writing
    // `deepseek` in the inventory makes every DeepSeek model bill 6.00. Pinned
    // rather than merely true, so a THIRD endpoint joining that set is a red
    // test and not a discovery in an invoice.
    it('clears the table by capitalisation alone, for exactly these', () => {
      const quaseColisao = endpoints.filter((e) => tokenValues[e.toLowerCase()] !== undefined);
      expect(quaseColisao.sort()).toEqual(['Deepseek', 'Grok']);
    });
  });

  describe('known pricing gaps stay exactly as documented', () => {
    // A ratchet, not a permission. Pricing one of these correctly fails here,
    // which is the signal to move it up into FLEET_MODELS with a real number.
    //
    // Empty today, which is this ratchet's goal state. See eachOrNone for why
    // an empty list would otherwise take the whole file down.
    if (haCasos(PRICING_GAPS, 'there are no documented inheritance gaps left')) {
      test.each(PRICING_GAPS)(
        '$model still inherits $inherits',
        ({ model, endpoint, inherits, billed }) => {
          expect(tokenValues[model]).toBeUndefined();
          expect(getValueKey(model, endpoint) ?? null).toBe(inherits);

          expect(getMultiplier({ model, endpoint, tokenType: 'prompt' })).toBe(billed.prompt);
          expect(getMultiplier({ model, endpoint, tokenType: 'completion' })).toBe(
            billed.completion,
          );
        },
      );
    }
  });

  describe('tiered pricing still applies above the threshold', () => {
    // A ratchet: a provider dropping tiered pricing empties this legitimately.
    if (haCasos(PREMIUM_TIERS, 'no model bills a premium tier')) {
      test.each(PREMIUM_TIERS)(
        '$model bills the premium rate past $threshold input tokens',
        ({ model, endpoint, threshold, prompt, completion }) => {
          const below = { model, endpoint, inputTokenCount: threshold - 1 };
          const above = { model, endpoint, inputTokenCount: threshold + 1 };

          const base = FLEET_MODELS.find((m) => m.model === model);
          // Anchored, or a model leaving FLEET_MODELS turns this into a bare
          // TypeError on `base.prompt` instead of saying what went wrong.
          expect(base).toBeDefined();
          expect(getMultiplier({ ...below, tokenType: 'prompt' })).toBe(base!.prompt);
          expect(getMultiplier({ ...below, tokenType: 'completion' })).toBe(base!.completion);
          expect(getMultiplier({ ...above, tokenType: 'prompt' })).toBe(prompt);
          expect(getMultiplier({ ...above, tokenType: 'completion' })).toBe(completion);
        },
      );
    }

    // exigeCasos, not haCasos: this list going empty does not mean the
    // documented undercharge was fixed, it means nobody is asserting it any
    // more. Guarding it as a ratchet turned a red test green in silence.
    const semTier = PREMIUM_TIERS.filter((t) => t.cacheDoesNotTier);
    if (exigeCasos(semTier, 'a tier whose cache read is knowingly flat')) {
      test.each(semTier)(
        '$model bills the base cache read above the threshold, knowingly',
        ({ model, endpoint, threshold, cacheDoesNotTier }) => {
          // Pins the gap rather than pretending it is not there. If
          // getCacheMultiplier ever learns about tiers, this fails and the
          // exception comes out with it.
          const below = { model, endpoint, inputTokenCount: threshold - 1 };
          const above = { model, endpoint, inputTokenCount: threshold + 1 };

          // Flat by construction — the same number on both sides of the step —
          // and undercharging past it.
          expect(getCacheMultiplier({ ...below, cacheType: 'read' })).toBe(cacheDoesNotTier!.read);
          expect(getCacheMultiplier({ ...above, cacheType: 'read' })).toBe(cacheDoesNotTier!.read);
          expect(cacheDoesNotTier!.read).toBeLessThan(cacheDoesNotTier!.providerChargesAbove);
        },
      );
    }
  });

  describe('dated rates are billed by the image, on both sides of the step', () => {
    // A step the image has not shipped by the date bills the old figure until a
    // converge. datedTokenValues ships it ahead of time; this proves the table
    // carries the fixture's step and that both sides of it bill what they should.
    if (haCasos(DATED_RATES, 'no dated rate is pending')) {
      test.each(DATED_RATES)(
        '$model bills its base rate before $changesOn and the step from it',
        ({ model, changesOn, then, alsoCache }) => {
          // Both halves are compared together, so a legitimate prompt-only or
          // cache-only step passes; what fails is a step that changes nothing.
          const current = FLEET_MODELS.find((m) => m.model === model);
          expect(current).toBeDefined();
          expect(current!.cache).toBeDefined();
          expect({ prompt: then.prompt, cache: alsoCache }).not.toEqual({
            prompt: current!.prompt,
            cache: current!.cache,
          });

          // `Date.parse` of a typo is NaN, and every comparison against NaN is
          // false: the step would never apply, silently.
          const stepsAt = Date.parse(changesOn);
          expect(stepsAt).not.toBeNaN();

          // The image's copy of the step, found by instant rather than string, so
          // an equivalent offset is not a mismatch.
          const shipped = (datedTokenValues[model] ?? []).find(
            (step) => Date.parse(step.from) === stepsAt,
          );
          expect(shipped).toEqual(expect.objectContaining({ ...then, ...alsoCache }));

          // "Before" is whatever was in force a millisecond earlier: the base,
          // or the previous step when a model carries more than one.
          const { endpoint, prompt, completion, cache } = fleetRateAt(current!, stepsAt - 1);
          const sides = [
            { at: stepsAt - 1, rate: { prompt, completion }, cacheRate: cache! },
            { at: stepsAt, rate: then, cacheRate: alsoCache },
          ];
          for (const { at, rate, cacheRate } of sides) {
            const tx = txAt(at);
            // Transaction.js passes no endpoint; both call shapes must agree.
            for (const args of [{ model, endpoint }, { model }]) {
              expect(tx.getMultiplier({ ...args, tokenType: 'prompt' })).toBe(rate.prompt);
              expect(tx.getMultiplier({ ...args, tokenType: 'completion' })).toBe(rate.completion);
              expect(tx.getCacheMultiplier({ ...args, cacheType: 'read' })).toBe(cacheRate.read);
              expect(tx.getCacheMultiplier({ ...args, cacheType: 'write' })).toBe(cacheRate.write);
            }
          }
        },
      );
    }

    // A step replaces the base rate only; a premium tier still wins over it, so
    // a dated model with a tier would keep the old figure above the threshold.
    // And provider-costs.yaml carries one `dated_step` per row. Both limits are
    // design, not accident: lifting either is a change to tx.ts and the yaml.
    test('a dated model has no premium tier and one step at most', () => {
      const models = DATED_RATES.map((d) => d.model);
      expect(models.filter((m) => premiumTokenValues[m] || premiumCacheTokenValues[m])).toEqual([]);
      expect(models.filter((m, i) => models.indexOf(m) !== i)).toEqual([]);
    });

    test('every dated step in the image is pinned in DATED_RATES', () => {
      const pinned = new Set(DATED_RATES.map((d) => `${d.model}@${Date.parse(d.changesOn)}`));
      const unpinned = Object.entries(datedTokenValues).flatMap(([model, steps]) =>
        steps.map((step) => `${model}@${Date.parse(step.from)}`).filter((k) => !pinned.has(k)),
      );
      expect(unpinned).toEqual([]);
    });

    // The image bills the step from its date; the fleet only does if every tenant
    // runs an image that carries it, and a fleet one release behind bills the old
    // rate with this suite green. What this suite can see is the tree: red from
    // FLEET_LEAD_DAYS before the date while the tree is older than `shipsIn`, so
    // the release's version bump is the commit that turns it green. It must not
    // wait on the promotion: the release gate needs this suite green on the
    // release commit, and the promotion needs the release. The fleet half lives in
    // scripts/pricing-watch.cjs (`dated_step.fleet_since`), which gates nothing.
    // Keep the step after the date: the base is what the repricing scripts read
    // for usage from before it, so folding `then` into the base would reprice
    // that history at the new rate.
    if (haCasos(DATED_RATES, 'no dated rate awaits a release')) {
      test.each(DATED_RATES)('the tree carries the $model step in time ($shipsIn)', (d) => {
        const stepsAt = Date.parse(d.changesOn);
        const shipsIn = versionParts(d.shipsIn);
        expect(shipsIn).not.toBeNull();
        const tree = versionParts(TREE_VERSION);
        expect(tree).not.toBeNull();
        expect({
          model: d.model,
          stepsOn: d.changesOn,
          treeVersion: TREE_VERSION,
          cutRelease: d.shipsIn,
          due:
            Date.now() >= stepsAt - FLEET_LEAD_DAYS * 86400000 &&
            compareVersions(tree!, shipsIn!) < 0,
        }).toEqual(expect.objectContaining({ due: false }));
      });
    }

    // Same reasoning as `semTier` above. `no cache twin is half-written` also
    // notices this list emptying, so it is belt and braces — but the belt
    // should say what broke rather than leave the sibling test to imply it.
    const comFallback = PREMIUM_TIERS.filter((t) => t.cacheFallsBackOnPurpose);
    if (exigeCasos(comFallback, 'a tier that leans on the tier-aware cache-write fallback')) {
      test.each(comFallback)(
        '$model keeps the tier-aware fallback on cache write',
        ({ model, endpoint, threshold, cacheFallsBackOnPurpose }) => {
          const { below, above } = cacheFallsBackOnPurpose!.write;

          // A miss, on purpose — this is what makes Transaction.js reach for
          // inputMultiplier, which does know about the step.
          expect(getCacheMultiplier({ model, endpoint, cacheType: 'write' })).toBeNull();

          const rate = (n: number) =>
            getMultiplier({ model, endpoint, tokenType: 'prompt', inputTokenCount: n });
          expect(rate(threshold - 1)).toBe(below);
          expect(rate(threshold + 1)).toBe(above);
        },
      );
    }
  });

  test('every fleet model is accounted for in exactly one list', () => {
    const priced = FLEET_MODELS.map((m) => m.model);
    const gaps = PRICING_GAPS.map((m) => m.model);
    expect(priced.filter((m) => gaps.includes(m))).toEqual([]);

    // Duplicates would let a model be asserted twice and changed once.
    expect(new Set([...priced, ...gaps]).size).toBe(priced.length + gaps.length);
  });
});
