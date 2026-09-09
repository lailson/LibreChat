import { tokenValues, cacheTokenValues } from './tx';
import fixture from './__fixtures__/fork-prices-0.2.10.json';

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
 * Regenerate the fixture with:
 *     node packages/data-schemas/scripts/freeze-fork-prices.js <ref>
 */
describe('fork price parity with 0.8.4', () => {
  const esperado = fixture.tokenValues as Record<string, { prompt: number; completion: number }>;
  const esperadoCache = fixture.cacheTokenValues as Record<string, { write: number; read: number }>;

  // One assertion listing everything, rather than one per key: a table with 21
  // holes should say so once, not bury the reader in 21 failures whose shared
  // cause is a single un-ported commit.
  it('prices every model the fork prices, with the same numbers', () => {
    const ausentes: string[] = [];
    const divergentes: string[] = [];

    for (const [modelo, preco] of Object.entries(esperado)) {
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

  // A priced model with no cache twin bills cached reads at the full rate, so
  // the fork treats the pair as one entry. This catches a port that brings the
  // price and forgets its twin — which is how it would most plausibly go wrong.
  it('never ports a price without the twin the fork gave it', () => {
    const orfaos = Object.keys(esperadoCache).filter((m) => tokenValues[m] && !cacheTokenValues[m]);
    expect(orfaos).toEqual([]);
  });
});
