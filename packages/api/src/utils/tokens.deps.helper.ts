import type { CreateMethodsDeps } from '@librechat/data-schemas';
import type { EModelEndpoint } from 'librechat-data-provider';
import { matchModelName, findMatchingPattern } from '~/utils/tokens';

/**
 * The production resolvers, shaped for the `createMethods` seam.
 *
 * The seam is typed loosely — `endpoint` is any string, a miss is `undefined`,
 * the values map is untyped — because api/ wires the real functions in from
 * JavaScript, where none of that shows. In TypeScript the gap is real: the
 * real `matchModelName` takes an EModelEndpoint and `findMatchingPattern`
 * returns `null` on a miss. This adapter narrows and widens at the boundary so
 * a spec can inject production behaviour without an `as unknown as` cast, and
 * so a member the seam later requires fails to compile here rather than at
 * runtime inside createMethods.
 *
 * `.helper.ts`: not a spec, and jest is configured to skip the suffix.
 */
export const productionTxDeps: CreateMethodsDeps = {
  matchModelName: (model, endpoint) => matchModelName(model, endpoint as EModelEndpoint),
  findMatchingPattern: (model, values) =>
    findMatchingPattern(model, values as Record<string, number>) ?? undefined,
};
