import { tokenValues, cacheTokenValues, premiumTokenValues } from './tx';
import fixture from './__fixtures__/fork-prices-0.2.10.json';
import base from './__fixtures__/base-prices-0.8.5-rc1.json';

/**
 * Every price the fork charges on 0.8.4 must charge the same here.
 *
 * The table MOVED between upstream bases: on 0.8.4 it is `api/models/tx.js`,
 * and here it is this package. A merge brings the old file back as a file
 * nothing reads, so the fork's pricing work does not arrive by merging — it
 * arrives by being ported, one key at a time, into the table this base reads.
 *
 * The comparison is against a FROZEN fixture of v0.2.10, not against a live
 * `main`. A moving baseline would make this suite describe a combination no
 * client will ever run, and would fail for reasons that have nothing to do
 * with this branch.
 *
 * It compares VALUES, not presence. A key that exists with the wrong number
 * bills silently and forever, and on this base it does so with no safety net:
 * `tokenConfig` left the endpoint schema in 0.8.5, so a malformed price no
 * longer exits the process the way it does on 0.8.4 — it just charges the
 * `defaultRate` of 6.00.
 *
 * Regenerate the fixtures with:
 *     node packages/data-schemas/scripts/freeze-fork-prices.cjs v0.2.10
 *     node packages/data-schemas/scripts/freeze-fork-prices.cjs v0.8.5-rc1 --base 0.8.5-rc1
 */
// A merge must produce the UNION of both sides, and the fork fixture alone only
// proves `fork ⊆ result`. A resolution that dropped a price this base already
// had — a model the upstream added and the fork never saw — would leave every
// assertion below green and the model billing the 6.00 defaultRate.
//
// Frozen from the upstream's own tag, v0.8.5-rc1 (4f133f895), by loading the
// module rather than parsing it: a regex over the file counted 189 of 254
// prices, which is the kind of proxy that makes a gate agree with nothing.
//
// Not from the integration branch. Its first commit, 43e83f5a8, is itself a
// merge of the fork into rc1, and its resolution already carried 27 prices, 14
// cache twins and 3 premium tiers from the fork's side, plus two figures where
// the fork overrides the upstream (below). A fixture frozen there would call
// those "the base's" and this half of the suite would confirm the fork against
// the fork. Review caught that; the upstream tag is the only independent source.
describe('base price survival across the merge', () => {
  const antes = base.tokenValues as Record<string, { prompt: number; completion: number }>;
  const antesCache = base.cacheTokenValues as Record<string, { write?: number; read: number }>;

  // Where the fork's number wins over the upstream's, on purpose. Each is
  // asserted below to DIFFER from the upstream and EQUAL the fork's — so the
  // override is a documented decision with a test, not a drift the survival
  // check has to be told to ignore. Adding a key here without a reason is the
  // wrong fix for a red test.
  //
  // `tokenValues` only, because that is where the two differ today: the
  // upstream's 47 cache twins and 3 premium tiers all survive unchanged. A
  // future override on either of those fails its own survival check by value,
  // loudly and by name — which is the right default. The fix then is to extend
  // this idea to that table, not to widen a check until it stops asking.
  const overrides: Record<string, string> = {
    'gpt-5.4-pro': 'upstream lists 5/30; the fork bills 30/180 since 0.8.4',
    'gemini-2.5-flash-image': 'upstream lists 0.15 prompt; the fork bills 0.30',
  };

  // The same guard the fork half has. Without it, replacing the fixture with
  // `{}` or a freeze from the wrong ref leaves every assertion in this describe
  // green having compared nothing — a silent pass in the one direction the
  // fork fixture cannot see.
  //
  // Exact counts, not floors: the ref is a tag on a commit, so its table cannot
  // grow or shrink, and a floor would let a hand-edited or half-regenerated
  // fixture erode by a third before saying anything.
  it('is comparing against the upstream table, and nothing but', () => {
    expect(base.source).toBe('4f133f895 packages/data-schemas/src/methods/tx.ts');
    expect(Object.keys(antes).length).toBe(227);
    expect(Object.keys(antesCache).length).toBe(47);
    expect(Object.keys(base.premiumTokenValues).length).toBe(3);
  });

  it('overrides the upstream only where it says so, with the fork figure', () => {
    const forkPrices = fixture.tokenValues as Record<
      string,
      { prompt: number; completion: number }
    >;
    for (const modelo of Object.keys(overrides)) {
      // Presence first, on all three sides. Without it an override for a key
      // the fork DELETED reads `expect(undefined).toEqual(undefined)` and the
      // survival loop skips it — the map would become a way to drop an
      // upstream price to the 6.00 defaultRate in silence, which is the one
      // thing it exists to prevent.
      expect(antes[modelo]).toBeDefined();
      expect(forkPrices[modelo]).toBeDefined();
      expect(tokenValues[modelo]).toBeDefined();
      expect(tokenValues[modelo]).not.toEqual(antes[modelo]);
      expect(tokenValues[modelo]).toEqual(forkPrices[modelo]);
    }
  });

  it('keeps every price the upstream already had', () => {
    const perdidas: string[] = [];
    const alteradas: string[] = [];
    for (const [modelo, preco] of Object.entries(antes)) {
      if (modelo in overrides) {
        continue;
      }
      const aqui = tokenValues[modelo];
      if (!aqui) {
        perdidas.push(modelo);
        continue;
      }
      if (aqui.prompt !== preco.prompt || aqui.completion !== preco.completion) {
        alteradas.push(
          `${modelo}: base ${preco.prompt}/${preco.completion}, here ${aqui.prompt}/${aqui.completion}`,
        );
      }
    }
    expect({ perdidas, alteradas }).toEqual({ perdidas: [], alteradas: [] });
  });

  // By VALUE, not presence — both external reviews caught the first draft
  // checking only that the key survived. A merge that changed a base model's
  // cache rate would have stayed green, which is half a vacuous pass in the
  // one direction this describe exists to guard.
  it('keeps every cache twin the upstream already had, at the same rates', () => {
    const perdidas: string[] = [];
    const alteradas: string[] = [];
    for (const [modelo, twin] of Object.entries(antesCache)) {
      const aqui = cacheTokenValues[modelo];
      if (!aqui) {
        perdidas.push(modelo);
        continue;
      }
      if (aqui.write !== twin.write || aqui.read !== twin.read) {
        alteradas.push(
          `${modelo}: base ${twin.write}/${twin.read}, here ${aqui.write}/${aqui.read}`,
        );
      }
    }
    expect({ perdidas, alteradas }).toEqual({ perdidas: [], alteradas: [] });
  });

  // The upstream fixture carries premium tiers too, and the first draft never read
  // them — so `base ⊆ result` was partial and said otherwise. getMultiplier
  // consults this table BEFORE tokenValues; losing a base tier here halves a
  // price above its threshold with every other assertion green.
  it('keeps every premium tier the upstream already had', () => {
    const antesPremium = base.premiumTokenValues as Record<
      string,
      { threshold: number; prompt: number; completion: number }
    >;
    const perdidas: string[] = [];
    const alteradas: string[] = [];
    for (const [modelo, tier] of Object.entries(antesPremium)) {
      const aqui = premiumTokenValues[modelo];
      if (!aqui) {
        perdidas.push(modelo);
        continue;
      }
      if (
        aqui.threshold !== tier.threshold ||
        aqui.prompt !== tier.prompt ||
        aqui.completion !== tier.completion
      ) {
        alteradas.push(modelo);
      }
    }
    expect({ perdidas, alteradas }).toEqual({ perdidas: [], alteradas: [] });
  });
});

describe('fork price parity with 0.8.4', () => {
  const esperado = fixture.tokenValues as Record<string, { prompt: number; completion: number }>;
  // `write?`, matching the table it compares against. Typing it as required
  // made the compiler refuse the cast outright — the fixture's gemini-2.5-pro
  // has only `read`, which is the entry this whole PR exists to carry across.
  // The comment below says a cast is a promise to the compiler; this one was
  // promising the opposite of the thing being preserved.
  const esperadoCache = fixture.cacheTokenValues as Record<
    string,
    { write?: number; read: number }
  >;
  const esperadoPremium = fixture.premiumTokenValues as Record<
    string,
    { threshold: number; prompt: number; completion: number }
  >;

  // A cast is a promise to the compiler and nothing to the runtime. Frozen as
  // `{}` — or as null, or from a ref whose module did not export both tables —
  // every loop below iterates nothing and the whole suite passes having
  // compared nothing. MEASURED, not feared: replacing the fixture with two
  // empty objects turned four failures into four passes. That is the same
  // silent green this file exists to prevent, one level up.
  //
  // The floors sit far below the real counts (275 and 81 at v0.2.10): they
  // catch a broken freeze, not a number that is allowed to move.
  it('has a fixture worth comparing against', () => {
    // The exact tag, not any tag. With a shape check alone, regenerating from
    // a later release leaves the suite green while measuring something else.
    //
    // ⚠ MOVING THE BASELINE IS A THREE-LINE EDIT, and the generator does not do
    // it for you: it writes `fork-prices-<ref>.json`, so running it against a
    // newer tag produces a file NOTHING IMPORTS, prints success, and leaves this
    // suite green measuring 0.2.10. To move it: run the generator, change the
    // import above, and change the string below. All three, or none.
    expect(fixture.source).toBe('v0.2.10 api/models/tx.js');
    expect(Array.isArray(esperado)).toBe(false);
    expect(Array.isArray(esperadoCache)).toBe(false);
    expect(Object.keys(esperado).length).toBeGreaterThan(200);
    expect(Object.keys(esperadoCache).length).toBeGreaterThan(50);
    expect(Object.keys(esperadoPremium).length).toBeGreaterThan(2);
  });

  // getMultiplier consults the premium table BEFORE tokenValues, so a port that
  // loses an entry here halves the price above that model's threshold while its
  // base prompt/completion pair stays identical — every other assertion in this
  // file goes green and the invoice is half.
  it('carries the same premium tiers', () => {
    const ausentes: string[] = [];
    const divergentes: string[] = [];

    for (const [modelo, tier] of Object.entries(esperadoPremium)) {
      const aqui = premiumTokenValues[modelo];
      if (!aqui) {
        ausentes.push(modelo);
        continue;
      }
      if (
        aqui.threshold !== tier.threshold ||
        aqui.prompt !== tier.prompt ||
        aqui.completion !== tier.completion
      ) {
        divergentes.push(
          `${modelo}: fork ${tier.threshold}@${tier.prompt}/${tier.completion}, ` +
            `here ${aqui.threshold}@${aqui.prompt}/${aqui.completion}`,
        );
      }
    }

    expect({ ausentes, divergentes }).toEqual({ ausentes: [], divergentes: [] });
  });

  // Where this table deliberately LEAVES v0.2.10 behind, and why each one.
  //
  // The fixture is frozen at a released tag on purpose, so "the fork changed
  // its mind" reads here as a parity failure — which is the guard working, not
  // a nuisance. What would break the guard is widening the comparison until it
  // stops asking; what keeps it is naming each departure with its reason and
  // asserting it went to the number claimed, not merely that it moved.
  //
  // All six are 252179ca8: rates that had drifted off the provider's own
  // published price, one of them by 3.45x. That commit also ADDED
  // `openrouter/auto`, which is a new key rather than a departure — a key the
  // frozen fixture does not have cannot diverge from it, so it is not here.
  // Verified against https://openrouter.ai/api/v1/models and DeepSeek's
  // published table on 2026-09-09.
  //
  // Re-freezing at the next release tag empties this list, and it does not
  // depend on anyone remembering: the moment the frozen fixture carries the
  // corrected number, `not.toEqual(esperado)` below fails for that key and says
  // the entry no longer describes a departure. The list cannot rot into a set
  // of permanent holes — every entry has to keep earning its exemption on every
  // run.
  // The cache twins that moved with them, and THREE that moved without a price
  // change of their own:
  //
  //   z-ai/glm-5.3       read was 10% of input, the file's convention for a
  //                      route that publishes nothing, applied to one that
  //                      publishes 0.26.
  //   qwen/qwen3.7-plus  write 0.32 -> 0.40
  //   qwen/qwen3.7-max   write 1.475 -> 1.84375
  //
  // The two Qwen writes are ABOVE their input rate, which looks wrong and is
  // not: OpenRouter publishes `input_cache_write` for those two routes at
  // exactly 1.25x input, the standard cache-write surcharge. Most routes
  // publish none, and for those the file uses the input rate — the comment in
  // tx.ts used to generalise that to all of them, which is how these two went
  // 20% under for as long as they existed.
  const corrigidosCache: Record<string, { write: number; read: number }> = {
    'z-ai/glm-5.2': { write: 0.28, read: 0.052 },
    'z-ai/glm-5.3': { write: 1.4, read: 0.26 },
    'deepseek/deepseek-v4-flash': { write: 0.07, read: 0.014 },
    'deepseek/deepseek-v4-pro': { write: 0.87, read: 0.0725 },
    'moonshotai/kimi-k2.7-code': { write: 0.71, read: 0.15 },
    'deepseek-v4-pro': { write: 0.70422, read: 0.023474 },
    'deepseek-v4-flash': { write: 0.23474, read: 0.007469 },
    'qwen/qwen3.7-plus': { write: 0.4, read: 0.064 },
    'qwen/qwen3.7-max': { write: 1.84375, read: 0.295 },
  };

  const corrigidos: Record<string, { prompt: number; completion: number; porque: string }> = {
    'z-ai/glm-5.2': {
      prompt: 0.28,
      completion: 0.88,
      porque: 'carried z-ai/glm-5.1 price, 3.45x the catalogue',
    },
    'deepseek/deepseek-v4-flash': {
      prompt: 0.07,
      completion: 0.14,
      porque: 'catalogue moved; was 1.27x',
    },
    'deepseek/deepseek-v4-pro': {
      prompt: 0.87,
      completion: 1.74,
      porque: 'catalogue moved; was 1.20x',
    },
    'moonshotai/kimi-k2.7-code': {
      prompt: 0.71,
      completion: 3.5,
      porque: 'catalogue moved; was billing 0.93x, under cost',
    },
    'deepseek-v4-pro': {
      prompt: 0.70422,
      completion: 2.11266,
      porque: 'direct DeepSeek table, peak/off-peak weighted 93.3% off-peak',
    },
    'deepseek-v4-flash': {
      prompt: 0.23474,
      completion: 0.70422,
      porque: 'same, and the old figure came from no published table at all',
    },
  };

  // Collected and asserted ONCE, like the four sweeps below it. A `for` with a
  // throwing `expect` reports the first key and stops — so a re-freeze, which
  // retires every entry at the same time, would take six runs to clear and each
  // failure would name two numbers and no model.
  it('leaves the frozen fork behind only where it says so, at the stated number', () => {
    const ausentes: string[] = [];
    const naoPartiram: string[] = [];
    const numeroErrado: string[] = [];

    for (const [modelo, alvo] of Object.entries(corrigidos)) {
      if (!esperado[modelo] || !tokenValues[modelo]) {
        ausentes.push(modelo);
        continue;
      }
      const querido = { prompt: alvo.prompt, completion: alvo.completion };
      if (JSON.stringify(tokenValues[modelo]) === JSON.stringify(esperado[modelo])) {
        naoPartiram.push(`${modelo} — ${alvo.porque}; re-freeze retired it, drop it from the list`);
      }
      if (JSON.stringify(tokenValues[modelo]) !== JSON.stringify(querido)) {
        numeroErrado.push(
          `${modelo}: claims ${querido.prompt}/${querido.completion}, table has ` +
            `${tokenValues[modelo].prompt}/${tokenValues[modelo].completion}`,
        );
      }
    }

    expect({ ausentes, naoPartiram, numeroErrado }).toEqual({
      ausentes: [],
      naoPartiram: [],
      numeroErrado: [],
    });
  });

  // The same contract for the cache list, and review is why it is here: the
  // twin loop below only checks a listed key when the FIXTURE reaches it, and
  // it never checked that the key actually departed. Measured: adding a key
  // that had NOT changed — `claude-haiku-4-5` — passed, exempting it from the
  // parity loop for nothing. An exemption that does not have to prove it earned
  // its place is the widening this whole block exists to refuse.
  it('exempts a cache twin only where it really left the frozen fork', () => {
    const ausentes: string[] = [];
    const naoPartiram: string[] = [];
    const numeroErrado: string[] = [];

    for (const [modelo, alvo] of Object.entries(corrigidosCache)) {
      if (!esperadoCache[modelo] || !cacheTokenValues[modelo]) {
        ausentes.push(modelo);
        continue;
      }
      if (JSON.stringify(cacheTokenValues[modelo]) === JSON.stringify(esperadoCache[modelo])) {
        naoPartiram.push(`${modelo} — re-freeze retired it, drop it from the list`);
      }
      if (JSON.stringify(cacheTokenValues[modelo]) !== JSON.stringify(alvo)) {
        numeroErrado.push(
          `${modelo}: claims ${alvo.write}/${alvo.read}, table has ` +
            `${cacheTokenValues[modelo].write}/${cacheTokenValues[modelo].read}`,
        );
      }
    }

    expect({ ausentes, naoPartiram, numeroErrado }).toEqual({
      ausentes: [],
      naoPartiram: [],
      numeroErrado: [],
    });
  });

  // One assertion listing everything, rather than one per key: a table with 21
  // holes should say so once, not bury the reader in 21 failures whose shared
  // cause is a single un-ported commit.
  it('prices every model the fork prices, with the same numbers', () => {
    const ausentes: string[] = [];
    const divergentes: string[] = [];

    for (const [modelo, preco] of Object.entries(esperado)) {
      if (modelo in corrigidos) {
        continue;
      }
      const aqui = tokenValues[modelo];
      if (!aqui) {
        ausentes.push(modelo);
        continue;
      }
      if (aqui.prompt !== preco.prompt || aqui.completion !== preco.completion) {
        divergentes.push(
          `${modelo}: fork ${preco.prompt}/${preco.completion}, here ${aqui.prompt}/${aqui.completion}`,
        );
      }
    }

    expect({ ausentes, divergentes }).toEqual({ ausentes: [], divergentes: [] });
  });

  // Separate, because a missing cache twin is a different bug wearing the same
  // hat: the model is priced, looks right, and every cached read is billed at
  // the full input rate. The fork fixed exactly that on 0.8.4.
  it('carries the same cache twins', () => {
    const ausentes: string[] = [];
    const divergentes: string[] = [];

    for (const [modelo, twin] of Object.entries(esperadoCache)) {
      if (modelo in corrigidosCache) {
        // Plain `continue`, like the price sweep above: the assertion lives in
        // `exempts a cache twin only where it really left the frozen fork`, and
        // duplicating it here made this sweep throw on the first exempt key
        // instead of listing everything at once, which is the convention this
        // file states two screens up.
        continue;
      }
      const aqui = cacheTokenValues[modelo];
      if (!aqui) {
        ausentes.push(modelo);
        continue;
      }
      if (aqui.write !== twin.write || aqui.read !== twin.read) {
        divergentes.push(
          `${modelo}: fork ${twin.write}/${twin.read}, here ${aqui.write}/${aqui.read}`,
        );
      }
    }

    expect({ ausentes, divergentes }).toEqual({ ausentes: [], divergentes: [] });
  });

  // Named as diagnosis, because that is what it is: every key it can report
  // also fails the twin check above, since both read the fixture's key set.
  // It earns its place by naming WHICH failure — a model that looks priced and
  // quietly bills every cached read at the full input rate — instead of leaving
  // that to be inferred from a list of absences. Do not count it as a net.
  it('diagnoses a price that kept its entry and lost its twin', () => {
    const orfaos = Object.keys(esperadoCache).filter((m) => tokenValues[m] && !cacheTokenValues[m]);
    expect(orfaos).toEqual([]);
  });

  // THIS base's own table, and the only check here that does not read the
  // fixture. Everything above iterates the fork's key set, so a model the
  // upstream ADDS on 0.8.5 — priced by nobody who reviewed the fork's numbers —
  // is invisible to all of it. Those additions are legitimate; what is not is a
  // price that cannot be charged. And this is the base where `tokenConfig` left
  // the endpoint schema, so a malformed number no longer exits the process.
  it('keeps its own table internally coherent', () => {
    const twinSemPreco = Object.keys(cacheTokenValues).filter((m) => !tokenValues[m]);
    const numerosRuins = Object.entries(tokenValues)
      .filter(
        ([, v]) =>
          !Number.isFinite(v?.prompt) ||
          !Number.isFinite(v?.completion) ||
          v.prompt < 0 ||
          v.completion < 0,
      )
      .map(([m]) => m);
    // An ABSENT `write` is legal for exactly ONE entry, and the exception is
    // named rather than blanket. Widening the type made the absence legal
    // everywhere, so a `write` deleted by accident on any of the other twins
    // would pass — turning a fix for one deliberate omission into a hole under
    // all of them. `gemini-2.5-pro` omits it on purpose, because the fallback
    // to inputMultiplier is tier-aware and any flat number would undercharge;
    // nobody else has that argument.
    //
    // A first draft rejected the absence outright and would have pushed the
    // next person to "fix" the entry into a 2x undercharge.
    const cacheRuim = Object.entries(cacheTokenValues)
      .filter(
        ([, v]) =>
          !Number.isFinite(v?.read) ||
          v.read < 0 ||
          (v.write !== undefined && (!Number.isFinite(v.write) || v.write < 0)),
      )
      .map(([m]) => m);
    const semWrite = Object.entries(cacheTokenValues)
      .filter(([, v]) => v.write === undefined)
      .map(([m]) => m);

    expect({ twinSemPreco, numerosRuins, cacheRuim, semWrite }).toEqual({
      twinSemPreco: [],
      numerosRuins: [],
      cacheRuim: [],
      semWrite: ['gemini-2.5-pro'],
    });
  });
});
