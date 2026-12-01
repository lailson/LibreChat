import { tokenValues, cacheTokenValues, premiumTokenValues } from './tx';
import fixture from './__fixtures__/fork-prices-0.2.12.json';
import base from './__fixtures__/base-prices-0.8.5-rc1.json';

/**
 * Every price the fork charges on 0.8.4 must charge the same here.
 *
 * The table MOVED between upstream bases: on 0.8.4 it is `api/models/tx.js`,
 * and here it is this package. A merge brings the old file back as a file
 * nothing reads, so the fork's pricing work does not arrive by merging — it
 * arrives by being ported, one key at a time, into the table this base reads.
 *
 * The comparison is against a FROZEN fixture of v0.2.12, not against a live
 * `main`. A moving baseline would make this suite describe a combination no
 * client will ever run, and would fail for reasons that have nothing to do
 * with this branch. The freeze moved from 0.2.10 to 0.2.12 in the 2026-09-11
 * merge round — and the move itself caught the previous round's gap: the
 * three direct-DeepSeek v4 keys landed in the fork after the 0.2.10 freeze,
 * so the 0.2.11 homolog shipped without them and parity could not see it.
 *
 * It compares VALUES, not presence. A key that exists with the wrong number
 * bills silently and forever, and on this base it does so with no safety net:
 * `tokenConfig` left the endpoint schema in 0.8.5, so a malformed price no
 * longer exits the process the way it does on 0.8.4 — it just charges the
 * `defaultRate` of 6.00.
 *
 * Regenerate the fixtures with:
 *     node packages/data-schemas/scripts/freeze-fork-prices.cjs v0.2.12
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
    // 0.8.7: o upstream promoveu estes a GA (1M) e os removeu do premium —
    // transição deliberada, não perda de merge. O pin GA vive em tx.spec.
    const promovidosAGA = new Set(['claude-opus-4-6', 'claude-sonnet-4-6']);
    const perdidas: string[] = [];
    const alteradas: string[] = [];
    for (const [modelo, tier] of Object.entries(antesPremium)) {
      if (promovidosAGA.has(modelo)) {
        continue;
      }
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
  // The floors sit far below the real counts (277 and 83 at v0.2.12): they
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
    expect(fixture.source).toBe('v0.2.12 api/models/tx.js');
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

  // Where this table deliberately LEAVES the frozen fork behind, and why.
  //
  // The fixture is frozen at a released tag on purpose, so "the fork changed
  // its mind" reads here as a parity failure — which is the guard working, not
  // a nuisance. What would break the guard is widening the comparison until it
  // stops asking; what keeps it is naming each departure with its reason and
  // asserting it went to the number claimed, not merely that it moved.
  //
  // Emptied at the re-freeze, for the reason the old comment below prescribed: the
  // baseline moved v0.2.10 -> v0.2.12 on 2026-09-11, and every departure the
  // 0.2.10 freeze carried (six prices, nine cache twins, all 252179ca8 and the
  // labschat#54 corrections) retired with it — the frozen fixture now carries
  // the corrected numbers, so no key departed from it then. The lists stay
  // declared because the loops below read them; a correction that lands on main
  // between freezes earns its entry here with its reason, as the 2026-10-20
  // OpenRouter repricing below did.
  //
  // The 0.2.12 freeze also closed the loop the 0.2.10 one left open: the three
  // direct-DeepSeek v4 keys and the #54 repins (glm-5.2 off glm-5.1's price,
  // the OpenRouter re-reads, the qwen tier) are inside the frozen numbers now,
  // and the provider-cost spec ported in the same merge compares them against
  // the cited sources on every run.
  const corrigidosCache: Record<string, { write: number; read: number }> = {
    // 2026-10-10, travessia 0.8.8: o stable documenta e cobra o cache write da
    // OpenAI a 1.25x do input (surtax de escrita de cache); o congelado 0.2.12
    // carregava 1.0x nos gpt-5.6 — subcobrança do cache write. Corrigido por
    // fonte (developers.openai.com/api/docs/pricing), não herdado por merge.
    'gpt-5.6-luna': { write: 0.25, read: 0.02 },
    'gpt-5.6-terra': { write: 2.5, read: 0.2 },
    // 2026-10-20, decisão do dono sobre as linhas OpenRouter (labschat#144):
    // mesmas razões da lista de preços abaixo; escrita = entrada, por convenção.
    'z-ai/glm-5.2': { write: 1.4, read: 0.26 },
    'moonshotai/kimi-k2.7-code': { write: 0.95, read: 0.19 },
    // 2026-11-28, D27: o V4 Pro sai do menu do OpenRouter e a D5 (0,20) fica sem efeito;
    // o read volta a 0,079605, o que o inventário cobra do or-auto (D22).
    'deepseek/deepseek-v4-pro': { write: 0.95526, read: 0.079605 },
    'openrouter/auto': { write: 0.95526, read: 0.079605 },
    'deepseek/deepseek-v4-flash': { write: 0.09, read: 0.018 },
    // Fonte e histórico em pricing/provider-costs.yaml.
    '~deepseek/deepseek-v4-flash-latest': { write: 0.0456, read: 0.035 },
  };

  // 2026-10-20, decisão do dono (labschat#144): OpenRouter cobra o preço do
  // provedor de ORIGEM, não o topo do catálogo, que é o endpoint mais barato do
  // momento. Cada número tem fonte e data em pricing/provider-costs.yaml.
  const corrigidos: Record<string, { prompt: number; completion: number; porque: string }> = {
    'gpt-5.6-luna': {
      prompt: 0.5,
      completion: 1.2,
      porque:
        'sensor smoke-prod: divergências medidas 20/11/2026 (#400); caches e premium preservados',
    },
    'sabia-4': {
      prompt: 5 / 5.5,
      completion: 20 / 5.5,
      porque: 'divisor BRL 5,5: decisão comercial do dono, 23/11/2026 (#495)',
    },
    'sabia-4-thinking': {
      prompt: 5 / 5.5,
      completion: 40 / 5.5,
      porque: 'divisor BRL 5,5: decisão comercial do dono, 23/11/2026 (#495)',
    },
    'sabiazinho-4': {
      prompt: 1 / 5.5,
      completion: 4 / 5.5,
      porque: 'divisor BRL 5,5: decisão comercial do dono, 23/11/2026 (#495)',
    },
    'sabia-4-br-sp': {
      prompt: 6.5 / 5.5,
      completion: 26 / 5.5,
      porque: 'divisor BRL 5,5: decisão comercial do dono, 23/11/2026 (#495)',
    },
    'sabia-4-thinking-br-sp': {
      prompt: 6.5 / 5.5,
      completion: 52 / 5.5,
      porque: 'divisor BRL 5,5: decisão comercial do dono, 23/11/2026 (#495)',
    },
    'sabiazinho-4-br-sp': {
      prompt: 1.3 / 5.5,
      completion: 5.2 / 5.5,
      porque: 'divisor BRL 5,5: decisão comercial do dono, 23/11/2026 (#495)',
    },
    'z-ai/glm-5.2': {
      prompt: 1.4,
      completion: 4.4,
      porque: 'preço da Z.AI; o congelado tinha 0.28/0.88, leitura que nenhum endpoint lista',
    },
    'moonshotai/kimi-k2.7-code': {
      prompt: 0.95,
      completion: 4,
      porque: 'preço da Moonshot; o congelado tinha 0.71/3.5, o da CoreWeave',
    },
    'deepseek/deepseek-v4-pro': {
      prompt: 0.95526,
      completion: 1.91052,
      porque: 'StreamLake, o que o price do or-auto no inventário já cobra',
    },
    'openrouter/auto': {
      prompt: 0.95526,
      completion: 1.91052,
      porque: 'proxy de deepseek/deepseek-v4-pro, move junto',
    },
    'deepseek/deepseek-v4-flash': {
      prompt: 0.09,
      completion: 0.18,
      porque: 'DeepInfra fp8, leitura de 2026-12-01 (o GMICloud saiu da lista); served false',
    },
    '~deepseek/deepseek-v4-flash-latest': {
      prompt: 0.0456,
      completion: 0.27,
      porque: 'alias servido; fonte e histórico em pricing/provider-costs.yaml',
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
    // nobody else has that argument. `gemini-2.5-pro` and both groks omit it
    // for exactly that reason — the groks since the 2026-09-11 merge carried
    // their 200k step, and a flat write would halve cache creation above it.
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
      // #400: only Argon's read was measured; writes retain the full-input fallback.
      semWrite: ['vertex/gemini-4-argon@eu', 'gemini-2.5-pro', 'grok-4.3', 'grok-4.20'],
    });
  });
});
