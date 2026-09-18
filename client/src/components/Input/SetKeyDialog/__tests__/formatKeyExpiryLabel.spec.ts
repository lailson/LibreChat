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

/** Localize de mentira: devolve o molde e interpola como o i18next faria. */
const localize = (molde: string) =>
  ((_chave: string, opcoes?: { 0?: string }) => molde.replace('{{0}}', opcoes?.[0] ?? '')) as never;

describe('formatKeyExpiryLabel', () => {
  it('interpola a data no lugar do placeholder', () => {
    const saida = formatKeyExpiryLabel(localize(LABEL), EXPIRY, false);
    expect(saida).not.toContain('{{0}}');
    expect(saida.startsWith('Chave apagada em ')).toBe(true);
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
