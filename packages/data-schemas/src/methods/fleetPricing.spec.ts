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
 * threshold, and every dated rate has a red test waiting for it.
 *
 * Not hypothetical, and the list grew on 2026-09-09:
 *
 *   - PR #26 removed nine keys and their assertions together, and CI passed;
 *   - on 2026-08-16 and 2026-08-26 `moonshotai/kimi-k2.7-code` billed 2.00/5.00
 *     instead of its own rate, because it matched the `moonshot` key;
 *   - `z-ai/glm-5.2` carried `z-ai/glm-5.1`'s price for six days, 3.45x, and
 *     the fixture carried the same number so the test agreed with itself.
 */
import { EModelEndpoint } from 'librechat-data-provider';
import { createTxMethods, tokenValues, cacheTokenValues } from './tx';
import { matchModelName, findMatchingPattern } from './test-helpers';
import {
  FLEET_MODELS,
  PRICING_GAPS,
  PREMIUM_TIERS,
  DATED_RATES,
  NO_CACHE_RATE,
} from './__fixtures__/fleetPricing.fixture';
import { haCasos, exigeCasos } from './__fixtures__/eachOrNone';

const { getValueKey, getMultiplier, getCacheMultiplier } = createTxMethods(
  {} as typeof import('mongoose'),
  { matchModelName, findMatchingPattern },
);

describe('fleet price coverage', () => {
  describe('every served model has an entry of its own', () => {
    test.each(FLEET_MODELS)(
      '$model resolves to its own key',
      ({ model, endpoint, prompt, completion }) => {
        // The key must be the model itself. A longer-or-different key means the
        // entry was deleted and a neighbour took over — the PR #26 failure.
        expect(getValueKey(model, endpoint)).toBe(model);
        expect(tokenValues[model]).toBeDefined();

        expect(getMultiplier({ model, endpoint, tokenType: 'prompt' })).toBe(prompt);
        expect(getMultiplier({ model, endpoint, tokenType: 'completion' })).toBe(completion);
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
    const cached = FLEET_MODELS.filter((m) => !exempt.has(m.model));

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
          const read = getCacheMultiplier({ ...args, cacheType: 'read' });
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
              expect(getCacheMultiplier({ ...args, cacheType: 'write' })).toBe(cache.write);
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
      PREMIUM_TIERS.filter((t) => t.cacheFallsBackOnPurpose).map((t) => t.model),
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

  describe('dated rates have not gone stale', () => {
    // Google steps these on a published date. The fixture holds today's figure;
    // this fails ON that date, so the reminder is a red test rather than a
    // comment. When it fires, move `then` into FLEET_MODELS and tx.js.
    if (haCasos(DATED_RATES, 'no dated rate is pending')) {
      test.each(DATED_RATES)(
        '$model still needs the pre-step rate, and the change shipped before $changesOn',
        ({ model, changesOn, then, alsoCache, leadDays }) => {
          // The payload names BOTH tables. A failure that mentions only
          // tokenValues gets answered by editing only tokenValues, and the cached
          // reads stay on the promo rate for good — the exact outcome the field
          // exists to prevent. The type makes `alsoCache` mandatory, so presence
          // cannot fail; what can is a step that changes nothing. Both halves are
          // compared together, so a legitimate prompt-only or cache-only step
          // passes — asserting each half moves would encode "every step moves
          // both", which is true of today's two rates and not of the next one.
          const current = FLEET_MODELS.find((m) => m.model === model);
          expect(current).toBeDefined();
          expect(current!.cache).toBeDefined();
          expect({ prompt: then.prompt, cache: alsoCache }).not.toEqual({
            prompt: current!.prompt,
            cache: current!.cache,
          });

          // Early on purpose: red on the day is red too late, because the fix
          // still has to be built, tagged and converged before the step lands.
          expect(leadDays).toBeGreaterThan(0);
          const stepsAt = Date.parse(changesOn);
          // A `changesOn` that does not parse makes warnAt NaN, and every
          // comparison against NaN is false: `stale` never turns true and the
          // alarm is off with the test green. So the parse is asserted.
          expect(stepsAt).not.toBeNaN();
          const warnAt = stepsAt - leadDays * 86400000;

          // The trap this guards: during the warning window the CURRENT figure is
          // still the correct one. Answering the red test by applying `then` now
          // bills double for up to leadDays — the very defect 021198dab fixed. So
          // while the step has not landed, the table must still hold today's rate.
          if (Date.now() < stepsAt) {
            const { endpoint, prompt, cache } = current!;
            expect(getMultiplier({ model, endpoint, tokenType: 'prompt' })).toBe(prompt);
            expect(prompt).not.toBe(then.prompt);
            // The cache half of the same trap: `alsoCache` applied early bills
            // cached reads double for the lead window, and the prompt assertion
            // above cannot see it. Review found the fork guarded one half only.
            // Pinning the live rates to the fixture catches it whichever half of
            // `alsoCache` differs, so no assertion here needs to claim which.
            expect(getCacheMultiplier({ model, endpoint, cacheType: 'read' })).toBe(cache!.read);
            expect(getCacheMultiplier({ model, endpoint, cacheType: 'write' })).toBe(cache!.write);
          }

          const stale = Date.now() >= warnAt;
          expect({
            model,
            changesOn,
            shipTheChangeBy: new Date(warnAt).toISOString(),
            butApplyItOnlyFrom: changesOn,
            tokenValuesMustBecomeThen: then,
            cacheTokenValuesMustBecomeThen: alsoCache,
            stale,
          }).toEqual(expect.objectContaining({ stale: false }));
        },
      );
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
