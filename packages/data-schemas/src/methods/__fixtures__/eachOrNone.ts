/**
 * Guards for a `test.each` over a list whose length can change.
 *
 * `test.each([])` does NOT pass vacuously — it throws:
 *
 *     Error: `.each` called with an empty Array of table data.
 *
 * On jest 30 that surfaces as ONE failed case with its title unresolved
 * (`$model still inherits $inherits`) while the rest of the file still runs —
 * measured, after an earlier version of this comment claimed it took the whole
 * file down. One red suite is enough to matter and not enough to exaggerate.
 *
 * There are two kinds of list here and they need OPPOSITE treatment, which is
 * the distinction the first version of this file missed:
 *
 *   `haCasos` — for a RATCHET, where empty is the goal state. `PRICING_GAPS`
 *   empties when the last inheritance gap is priced (it did, in labschat#48);
 *   `DATED_RATES` when a dated rate finally lands; `NO_CACHE_RATE` when a
 *   provider ships caching; `PREMIUM_TIERS` if a provider drops tiered pricing.
 *   Succeeding must not turn CI red, so an empty list registers one passing
 *   test that names it.
 *
 *   `exigeCasos` — for a FILTER over a list, where empty means the FLAG
 *   disappeared, not that the work is done. `PREMIUM_TIERS.filter(t =>
 *   t.cacheDoesNotTier)` going empty does not mean the documented undercharge
 *   above the tier threshold was fixed; it means nobody is asserting it any
 *   more. Guarding that one with `haCasos` turned a red test green in silence —
 *   measured, and it is why this second function exists.
 *
 * Both return true when there are cases to run, so `test.each` stays LEXICALLY
 * at the call site: a wrapper that takes the test body moves `expect` out of
 * anything the jest lint rules recognise as a test block, and
 * `jest(no-standalone-expect)` fires at every use.
 */
export function haCasos(lista: readonly unknown[], vazia: string): boolean {
  if (lista.length > 0) {
    return true;
  }
  test(vazia, () => {
    expect(lista).toEqual([]);
  });
  return false;
}

/**
 * The other half: a list that must NOT be empty, with a named failure instead
 * of `.each`'s unresolved-title one. Returns true so the call site reads the
 * same as `haCasos`.
 */
export function exigeCasos(lista: readonly unknown[], porque: string): boolean {
  test(`the fixture still carries ${porque}`, () => {
    expect(lista.length).toBeGreaterThan(0);
  });
  return lista.length > 0;
}
