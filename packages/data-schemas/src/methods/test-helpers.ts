/**
 * Inlined utility functions previously imported from @librechat/api.
 * These are used only by test files in data-schemas.
 */

/**
 * Finds the LONGEST matching key in a tokens/values map by substring match,
 * scanning in reverse so the last-defined key wins a same-length tie and an
 * exact-length match returns at once.
 *
 * Mirrors @librechat/api `findMatchingPattern` (packages/api/src/utils/tokens.ts)
 * — the function production injects into `createTxMethods` — in everything but
 * the miss value: the real one returns `null`, this one `undefined`, because
 * that is what the `TxDeps` seam is typed to accept. tx.ts tests both results
 * for truthiness only (`if (matchedKey)`), so no lookup can tell them apart;
 * a `=== null` or `??` in tx.ts would, and would be the moment to revisit this.
 * It used to be a
 * different algorithm: the first reverse-order substring hit, with no length
 * comparison. Under that version "does not let a longer model name inherit a
 * shorter neighbour rate" held or failed depending on definition ORDER, so the
 * pricing suites described the stub rather than billing. Upstream reached the
 * same conclusion in 5d88b8453 ("make the pricing test helper faithful") — but
 * its helper tracks a LATER findMatchingPattern that prefers the model segment
 * of a vendor-prefixed id, which this base's does not. When the two drift, copy
 * from packages/api/src/utils/tokens.ts in THIS tree, never from upstream's
 * helper: the point is to match what this image bills with.
 */
export function findMatchingPattern(
  modelName: string,
  tokensMap: Record<string, number | Record<string, number>>,
): string | undefined {
  const keys = Object.keys(tokensMap);
  const lowerModelName = modelName.toLowerCase();
  let bestMatch: string | undefined;
  let bestLength = 0;
  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i];
    const lowerKey = key.toLowerCase();
    if (lowerKey.length > bestLength && lowerModelName.includes(lowerKey)) {
      if (lowerKey.length === lowerModelName.length) {
        return key;
      }
      bestMatch = key;
      bestLength = lowerKey.length;
    }
  }
  return bestMatch;
}

/**
 * Matches a model name to a canonical key. When no maxTokensMap is available
 * (as in data-schemas tests), returns the model name as-is.
 *
 * Inlined from @librechat/api matchModelName (simplified for test use). The
 * real one consults `maxTokensMap[endpoint]`, which lives in @librechat/api and
 * cannot be imported here. `getValueKey` only reaches it after
 * `findMatchingPattern` misses `tokenValues`, and the real one returns the name
 * unchanged whenever the endpoint has no map (every non-canonical endpoint) —
 * so for a model with a price of its own the two agree by construction. What
 * they could disagree on is exercised with the production helper in
 * packages/api/src/utils/tokens.fleet.spec.ts.
 */
export function matchModelName(modelName: string, _endpoint?: string): string | undefined {
  if (typeof modelName !== 'string') {
    return undefined;
  }
  return modelName;
}
