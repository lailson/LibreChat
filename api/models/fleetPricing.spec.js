/**
 * Price coverage for the models the fleet actually serves.
 *
 * tx.spec.js already asserts that individual keys hold the right numbers. What
 * it cannot assert is COVERAGE: that every model a tenant can select has a key
 * of its own, rather than silently borrowing a neighbour's tariff through
 * `findMatchingPattern`, which selects the longest key CONTAINED IN the model
 * name and never reports a miss.
 *
 * That is the failure mode this file exists for, and it is not hypothetical:
 *
 *   - PR #26 removed nine keys and their assertions together, and CI passed;
 *   - on 2026-08-16 and 2026-08-26 `moonshotai/kimi-k2.7-code` billed 2.00/5.00
 *     instead of 0.68/3.41, because it matched the `moonshot` key;
 *   - `openrouter/auto` matches nothing and bills the 6.00 defaultRate.
 *
 * The fixture lives in its own file so a rename of tx.js cannot take the
 * assertions with it.
 */

const { getValueKey, getMultiplier, tokenValues } = require('./tx');
const {
  FLEET_MODELS,
  PRICING_GAPS,
  PREMIUM_TIERS,
  DATED_RATES,
} = require('./fleetPricing.fixture');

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

  describe('known pricing gaps stay exactly as documented', () => {
    // A ratchet, not a permission. Pricing one of these correctly fails here,
    // which is the signal to move it up into FLEET_MODELS with a real number.
    test.each(PRICING_GAPS)(
      '$model still inherits $inherits',
      ({ model, endpoint, inherits, billed }) => {
        expect(tokenValues[model]).toBeUndefined();
        expect(getValueKey(model, endpoint) ?? null).toBe(inherits);

        expect(getMultiplier({ model, endpoint, tokenType: 'prompt' })).toBe(billed.prompt);
        expect(getMultiplier({ model, endpoint, tokenType: 'completion' })).toBe(billed.completion);
      },
    );
  });

  describe('tiered pricing still applies above the threshold', () => {
    test.each(PREMIUM_TIERS)(
      '$model bills the premium rate past $threshold input tokens',
      ({ model, endpoint, threshold, prompt, completion }) => {
        const below = { model, endpoint, inputTokenCount: threshold - 1 };
        const above = { model, endpoint, inputTokenCount: threshold + 1 };

        const base = FLEET_MODELS.find((m) => m.model === model);
        expect(getMultiplier({ ...below, tokenType: 'prompt' })).toBe(base.prompt);
        expect(getMultiplier({ ...above, tokenType: 'prompt' })).toBe(prompt);
        expect(getMultiplier({ ...above, tokenType: 'completion' })).toBe(completion);
      },
    );
  });

  describe('dated rates have not gone stale', () => {
    // Google steps these on a published date. The fixture holds today's figure;
    // this fails ON that date, so the reminder is a red test rather than a
    // comment. When it fires, move `then` into FLEET_MODELS and tx.js.
    test.each(DATED_RATES)('$model is still before $changesOn', ({ model, changesOn, then }) => {
      const stale = Date.now() >= Date.parse(`${changesOn}T00:00:00Z`);
      expect({ model, changesOn, mustBecome: then, stale }).toEqual(
        expect.objectContaining({ stale: false }),
      );
    });
  });

  test('every fleet model is accounted for in exactly one list', () => {
    const priced = FLEET_MODELS.map((m) => m.model);
    const gaps = PRICING_GAPS.map((m) => m.model);
    expect(priced.filter((m) => gaps.includes(m))).toEqual([]);

    // Duplicates would let a model be asserted twice and changed once.
    expect(new Set([...priced, ...gaps]).size).toBe(priced.length + gaps.length);
  });
});
