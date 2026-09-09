/**
 * The fleet's model resolution, run under the PRODUCTION helpers.
 *
 * packages/data-schemas/src/methods/fleetPricing.spec.ts proves that every
 * served model resolves to its own price key — but it has to run through the
 * helpers that package inlines for its tests, because it cannot import this
 * one. `findMatchingPattern` there now mirrors the real function; the
 * `matchModelName` stub returns its input, while the real one below consults
 * `maxTokensMap[endpoint]` — a map the stub does not have. `getValueKey` only
 * reaches it after `findMatchingPattern` misses `tokenValues`, which for the
 * fleet happens exactly once (`openrouter/auto`, an endpoint with no map), so
 * today the two agree and this file is what says so. Its reach is exactly the
 * fixture's: a fleet model that loses its key, or a gap whose inheritance moves
 * under the real matcher, fails here and not in data-schemas. A disagreement on
 * a name outside the fleet is not this file's to catch. Same arrangement as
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

  test.each(PRICING_GAPS)('$model still inherits $inherits', ({ model, endpoint, inherits }) => {
    expect(getValueKey(model, endpoint) ?? null).toBe(inherits);
  });
});
