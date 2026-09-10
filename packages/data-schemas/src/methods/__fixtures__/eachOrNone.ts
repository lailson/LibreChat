/**
 * Guard for a `test.each` over a list that is allowed to be empty.
 *
 * `test.each([])` does NOT pass vacuously — it throws:
 *
 *     Error: `.each` called with an empty Array of table data.
 *
 * and it throws at COLLECTION time, inside the `describe` callback, so it does
 * not fail one case: it takes the whole file with it. Every list in
 * fleetPricing.fixture.ts can legitimately empty — `PRICING_GAPS` when the last
 * inheritance gap is priced (it did, in labschat#48), `DATED_RATES` when a
 * dated rate finally lands, `NO_CACHE_RATE` when a provider ships caching, the
 * `PREMIUM_TIERS` filters whenever no tier carries that flag.
 *
 * Emptying one of those lists is the GOAL STATE of the ratchet it belongs to,
 * so it must not be the thing that turns CI red.
 *
 * Returns true when there are cases to run. When there are none it registers
 * one passing test naming the empty list and returns false, so the caller
 * writes:
 *
 *     if (haCasos(PRICING_GAPS, 'no gaps left')) {
 *       test.each(PRICING_GAPS)(...);
 *     }
 *
 * A predicate rather than a wrapper that takes the body: `test.each` stays
 * LEXICALLY at the call site, which keeps `expect` inside something the jest
 * lint rules recognise as a test block. A wrapper reads better and fails
 * `jest(no-standalone-expect)` everywhere it is used.
 *
 * Written after the same trap fired twice: guarded in one spec and missed in a
 * second consumer a later commit had introduced.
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
