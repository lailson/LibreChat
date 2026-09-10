/**
 * The fleet's model resolution, run under the PRODUCTION helpers.
 *
 * packages/data-schemas/src/methods/fleetPricing.spec.ts proves that every
 * served model resolves to its own price key — but it has to run through the
 * helpers that package inlines for its tests, because it cannot import this
 * one. `findMatchingPattern` there now mirrors the real function; the
 * `matchModelName` stub returns its input, while the real one below consults
 * `maxTokensMap[endpoint]` — a map the stub does not have. `getValueKey` only
 * reaches it after `findMatchingPattern` misses `tokenValues`.
 *
 * ⚠ That happened for exactly one fleet model, `openrouter/auto`, and this file
 * was written to cover it. It stopped happening: labschat#48 gave auto a key of
 * its own, so `findMatchingPattern` now hits it exactly and NO fleet model
 * reaches the production `matchModelName` any more. The premise this file was
 * built on is gone.
 *
 * It stays anyway, and the reason is not sentiment: it is the only place the
 * fleet's resolution runs under the real helpers rather than the inlined ones,
 * so the day a key is removed — or a new model lands in a gap — the divergence
 * shows here first. What it no longer does is prove that the stub and the real
 * matcher agree, because nothing exercises that path. Same arrangement as
 * tokens.sync.spec.ts next door.
 *
 * `createMethods` comes from the BUILT package, so the table under test is
 * `dist`, not `src/methods/tx.ts`. CI builds before it tests; locally, rebuild
 * data-schemas after editing the table or this file answers for the old one.
 */
import mongoose from 'mongoose';
import { createMethods } from '@librechat/data-schemas';
import { productionTxDeps } from '~/utils/tokens.deps.helper';
// By path, not through `@librechat/data-schemas`: the fixture is test data, and
// the package's public entry is not the place for it. If it moves, this import
// is the one thing that breaks, and it breaks at import time with the path in
// the message.
import {
  FLEET_MODELS,
  PRICING_GAPS,
} from '../../../data-schemas/src/methods/__fixtures__/fleetPricing.fixture';

const { getValueKey } = createMethods(mongoose, productionTxDeps);

describe('fleet resolution under the production helpers', () => {
  test.each(FLEET_MODELS)('$model resolves to its own key', ({ model, endpoint }) => {
    expect(getValueKey(model, endpoint)).toBe(model);
  });

  // `test.each([])` THROWS — it does not pass vacuously — and it throws at
  // collection time, so an empty list takes THIS WHOLE FILE down, the 34
  // resolution cases above included. PRICING_GAPS emptied in labschat#48 when
  // `openrouter/auto` was priced. The data-schemas copy of this block was
  // guarded then and this one was not, which is the shape of a two-consumer
  // change: the second consumer fails somewhere the first one's tests do not
  // look.
  if (PRICING_GAPS.length === 0) {
    test('there are no documented inheritance gaps left', () => {
      expect(PRICING_GAPS).toEqual([]);
    });
  } else {
    test.each(PRICING_GAPS)('$model still inherits $inherits', ({ model, endpoint, inherits }) => {
      expect(getValueKey(model, endpoint) ?? null).toBe(inherits);
    });
  }
});
