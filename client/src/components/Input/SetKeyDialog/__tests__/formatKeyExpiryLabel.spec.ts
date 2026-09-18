import { formatKeyExpiryLabel } from '../utils';

/**
 * Este arquivo existe porque um comentário prometeu que ele existia.
 *
 * Ao desacoplar `ProviderKeyRow.spec` do locale da máquina, as asserções sobre
 * a data foram afrouxadas para "há um rótulo e há um dígito", com a
 * justificativa de que o FORMATO era responsabilidade "de quem testa
 * `formatKeyExpiryLabel`". Não havia ninguém: a função tinha uma definição e
 * dois chamadores, e nenhum teste. Trocar o `hour12` por `undefined` ou passar
 * uma data inválida mantinha as duas suítes verdes.
 *
 * O que se prende aqui é o que a função promete e o que os chamadores usam: a
 * interpolação do `{{0}}`, o anexo quando a tradução não interpola, e o
 * `hour12` chegando ao `toLocaleString`.
 */
const LABEL = 'Chave apagada em {{0}}';
const SEM_PLACEHOLDER = 'Chave apagada em breve';
const EXPIRY = '2026-11-08T12:00:00.000Z';

/**
 * Localize de mentira, e a fidelidade importa: o i18next só substitui o
 * placeholder quando a chave existe nas opções, e DEIXA `{{0}}` no lugar
 * quando não existe.
 *
 * A primeira versão fazia `replace('{{0}}', opcoes?.[0] ?? '')`, que apagava o
 * placeholder de qualquer jeito — e com isso o caso da interpolação passava
 * mesmo com a interpolação quebrada. Medido: trocando a chave `0:` por `1:` em
 * `utils.ts`, os quatro casos continuavam verdes.
 */
type LocalizeFalso = Parameters<typeof formatKeyExpiryLabel>[0];
const localize = (molde: string) =>
  ((_chave: string, opcoes?: { 0?: string }) =>
    opcoes && '0' in opcoes
      ? molde.replace('{{0}}', String(opcoes[0]))
      : molde) as unknown as LocalizeFalso;

describe('formatKeyExpiryLabel', () => {
  it('interpola a data no lugar do placeholder', () => {
    const esperado = new Date(EXPIRY).toLocaleString(undefined, { hour12: false });
    /** A string INTEIRA: `not.toContain('{{0}}')` mais um `startsWith` passava
     *  com a interpolação quebrada, porque o fallback de anexação devolvia a
     *  data na ponta e salvava as duas asserções. */
    expect(formatKeyExpiryLabel(localize(LABEL), EXPIRY, false)).toBe(
      `Chave apagada em ${esperado}`,
    );
  });

  /** Traduções anteriores à interpolação não têm `{{0}}`; a data não pode
   *  simplesmente sumir — foi o que o caso francês do ProviderKeyRow guardava. */
  it('anexa a data quando a tradução não tem onde interpolá-la', () => {
    const saida = formatKeyExpiryLabel(localize(SEM_PLACEHOLDER), EXPIRY, false);
    expect(saida.startsWith(SEM_PLACEHOLDER)).toBe(true);
    expect(saida.length).toBeGreaterThan(SEM_PLACEHOLDER.length);
    expect(saida).toMatch(/\d/);
  });

  /** O `hour12` vem de `useClockFormat()` e é a única opção que a função
   *  repassa. Comparado contra o `toLocaleString` do próprio ambiente, para
   *  não cravar um formato e reintroduzir o acoplamento ao locale. */
  it('repassa o hour12 ao toLocaleString', () => {
    const doze = formatKeyExpiryLabel(localize(LABEL), EXPIRY, true);
    const vinteQuatro = formatKeyExpiryLabel(localize(LABEL), EXPIRY, false);
    expect(doze).toContain(new Date(EXPIRY).toLocaleString(undefined, { hour12: true }));
    expect(vinteQuatro).toContain(new Date(EXPIRY).toLocaleString(undefined, { hour12: false }));
  });

  /** Sem isto, o relógio de 12h e o de 24h poderiam coincidir num locale e o
   *  caso acima passaria com a opção sendo ignorada. */
  it('e as duas formas não são a mesma string', () => {
    expect(formatKeyExpiryLabel(localize(LABEL), EXPIRY, true)).not.toBe(
      formatKeyExpiryLabel(localize(LABEL), EXPIRY, false),
    );
  });
});
