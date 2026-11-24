import type { SensitiveMemoryCategory } from './sensitive';
import { findSensitiveMemoryData, sensitiveMemoryBlockResponse } from './sensitive';

/** Synthetic fixtures only: test PANs and generated CPFs, never real data. */
const VALID_PAN = '4111 1111 1111 1111';
const LUHN_FAILING_PAN = '4111 1111 1111 1112';
const VALID_CPF_MASKED = '529.982.247-25';
const VALID_CPF_PLAIN = '52998224725';
const INVALID_CPF = '529.982.247-26';

const value = (text: string) => findSensitiveMemoryData({ value: text });

/** Deterministic PRNG (mulberry32) so the false-positive rates are reproducible. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rate(generate: (digits: (count: number) => string) => string, samples = 5000): number {
  const random = seeded(530);
  const digits = (count: number) =>
    Array.from({ length: count }, () => Math.floor(random() * 10)).join('');
  let hits = 0;
  for (let index = 0; index < samples; index += 1) {
    if (value(generate(digits)) != null) {
      hits += 1;
    }
  }
  return hits / samples;
}

/** A plain 20-digit CNJ lawsuit number (NNNNNNN DD AAAA J TR OOOO) with valid check digits. */
function cnj(digits: (count: number) => string): string {
  const sequence = digits(7);
  const tail = `2024818${digits(4)}`;
  let remainder = 0;
  for (const digit of `${sequence}${tail}00`) {
    remainder = (remainder * 10 + Number(digit)) % 97;
  }
  const check = 98 - remainder;
  return `${sequence}${String(check).padStart(2, '0')}${tail}`;
}

describe('findSensitiveMemoryData', () => {
  describe('payment card numbers', () => {
    it.each([
      ['spaced', `Meu cartão é ${VALID_PAN}`],
      ['hyphenated', 'cartão 4111-1111-1111-1111'],
      ['contiguous', 'card 4111111111111111 on file'],
      ['15-digit Amex', 'Amex 3782 822463 10005'],
      ['16-digit Mastercard', 'master 5555 5555 5555 4444'],
      ['2-series Mastercard', 'master 2223 0031 2200 3222'],
      ['Elo', 'elo 5067 0000 0000 0033'],
      ['followed by a CVV', `cartão ${VALID_PAN} 123`],
      ['followed by expiry and CVV', `cartão ${VALID_PAN} 12/29 cvv 123`],
      ['dots', 'cartão 4111.1111.1111.1111'],
      ['slashes', 'cartão 4111/1111/1111/1111'],
      ['commas', 'cartão 4111,1111,1111,1111'],
      ['underscores', 'cartão 4111_1111_1111_1111'],
      ['double spaces', 'cartão 4111  1111  1111  1111'],
      ['spaced hyphens', 'cartão 4111 - 1111 - 1111 - 1111'],
      ['non-breaking spaces', 'cartão 4111 1111 1111 1111'],
      ['tabs', 'cartão 4111\t1111\t1111\t1111'],
      ['line breaks', 'cartão 4111\n1111\n1111\n1111'],
      ['en dashes', 'cartão 4111–1111–1111–1111'],
      ['zero-width spaces', 'cartão 4111​1111​1111​1111'],
      ['fullwidth digits', 'cartão ４１１１１１１１１１１１１１１１'],
      ['one digit at a time', '4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1'],
      ['preceded by another number', '12345678 4111 1111 1111 1111'],
      ['glued to letters', 'cc4111111111111111x'],
      ['glued to more than 19 digits', 'cartão 41111111111111112222'],
      ['glued to expiry and CVV digits', 'cartão 4111111111111111229123'],
      ['date-shaped group next to a card label', 'cartão 4111 11/11 1111 1111'],
      ['date-shaped group without a card label', 'dados 4111 11/11 1111 1111'],
      ['date-shaped groups only, next to a card label', 'cartão 4111/11/11 1111/11/11'],
      ['pipes next to a card label', 'cartão 4111|1111|1111|1111'],
      ['four spaces', 'cartão 4111    1111    1111    1111'],
      ['spaced ellipses', 'cartão 4111 ... 1111 ... 1111 ... 1111'],
      ['spaced hyphens with double spaces', '4111  -  1111  -  1111  -  1111'],
      [
        'Arabic-Indic digits',
        'cartão \u0664\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661',
      ],
      ['JCB', 'cartão JCB 3530111333300000'],
      ['14-digit Diners (30)', 'Diners 30569309025904'],
      ['14-digit Diners (36)', 'cartão 36227206271667'],
      ['Maestro', 'cartão 5018000000000009'],
      ['12-digit Maestro', 'cartão 630400000000'],
    ])('refuses a Luhn-valid PAN (%s)', (_label, text) => {
      expect(value(text)).toBe('card');
    });

    it.each([
      ['16 digits failing Luhn', `Protocolo ${LUHN_FAILING_PAN}`],
      ['digit run shorter than a PAN', 'Pedido 4111 1111 11'],
      ['last four digits', 'O cartão do usuário termina em 1111'],
      ['phone', 'Telefone (86) 99988-7766'],
      ['phone with country code', 'Telefone +55 86 99988-7766'],
      ['two phones', 'Telefones 86 99988-7766 86 98877-6655'],
      ['CEP', 'CEP 64000-020'],
      ['masked CNPJ', 'CNPJ 11.222.333/0001-81'],
      ['plain CNPJ', 'CNPJ 11222333000181'],
      ['another plain CNPJ', 'CNPJ 11444777000161'],
      ['dates', 'nasceu em 12/03/1990 e casou em 2015-06-20'],
      ['three ISO dates', '2024-01-15 2024-02-20 2024-03-25'],
      ['masked CNJ lawsuit number', 'Processo 0801234-56.2024.8.18.0140'],
      ['plain CNJ lawsuit number', 'Processo 08012345620248180140'],
      ['boleto line', 'linha digitável 34191.79001 01043.510047 91020.150008 6 90000000010000'],
      ['bank branch and account', 'Agência 1234 conta 56789-0'],
      ['IMEI', 'IMEI 490154203237518'],
      ['EAN-13', 'EAN 7891000100103'],
      ['timestamp', 'evento 1700000000000'],
      ['list of measurements', 'medidas 120 80 72 36 98 65 170'],
      ['voter ID', 'Título de eleitor 123456789012'],
      ['dates and times', 'reunião 12/03/2025 14:30 e 15/03/2025 09:00'],
      ['valid CNPJ with a Diners prefix and Luhn digits', 'CNPJ 38111111000148'],
      ['glued 20-digit number without a card label', 'pedido 41111111111111112222'],
    ])('accepts a legitimate number (%s)', (_label, text) => {
      expect(value(text)).toBeNull();
    });

    it.each([
      [
        'three ISO dates',
        (d: (n: number) => string) =>
          `20${d(2)}-0${d(1)}-1${d(1)} 20${d(2)}-0${d(1)}-1${d(1)} 20${d(2)}-0${d(1)}-1${d(1)}`,
        0,
      ],
      ['+55 phone', (d: (n: number) => string) => `+55 86 9${d(4)}-${d(4)}`, 0],
      ['+55 (86) phone', (d: (n: number) => string) => `+55 (86) 9${d(4)}-${d(4)}`, 0],
      [
        'eight two-digit numbers',
        (d: (n: number) => string) => Array.from({ length: 8 }, () => d(2)).join(' '),
        0.05,
      ],
      [
        'boleto line',
        (d: (n: number) => string) =>
          `${d(5)}.${d(5)} ${d(5)}.${d(6)} ${d(5)}.${d(6)} ${d(1)} ${d(14)}`,
        0.05,
      ],
      ['RG and phone', (d: (n: number) => string) => `${d(7)} ${d(2)} 9${d(4)}-${d(4)}`, 0.03],
      [
        'two phones',
        (d: (n: number) => string) => `86 9${d(4)}-${d(4)} e 86 9${d(4)}-${d(4)}`,
        0.03,
      ],
      [
        'bank branch and account',
        (d: (n: number) => string) => `ag ${d(4)} conta ${d(5)}-${d(1)}`,
        0,
      ],
      ['IMEI-length number', (d: (n: number) => string) => `IMEI ${d(15)}`, 0.03],
      ['plain 47-digit boleto', (d: (n: number) => string) => `boleto ${d(47)}`, 0],
      [
        'plain CNJ lawsuit number',
        (d: (n: number) => string) => `processo ${d(7)}${d(2)}20248180140`,
        0,
      ],
      [
        'masked CNJ lawsuit number',
        (d: (n: number) => string) => `processo ${d(7)}-${d(2)}.2024.8.18.0140`,
        0,
      ],
      [
        'CNJ number after "ação de crédito"',
        (d: (n: number) => string) => `ação de crédito ${d(7)}-${d(2)}.2024.8.18.${d(4)}`,
        0,
      ],
      [
        'plain CNJ number after "ação de crédito"',
        (d: (n: number) => string) => `ação de crédito ${cnj(d)}`,
        0,
      ],
      [
        'three amounts after "débito"',
        (d: (n: number) => string) =>
          `débito 1.${d(3)},${d(2)} 2.${d(3)},${d(2)} 3.${d(3)},${d(2)}`,
        /** "débito" no longer widens the search: this is the unlabelled residual for three amounts. */
        0.03,
      ],
      [
        'dates and times after "business card"',
        (d: (n: number) => string) =>
          `business card recebido em 2025-0${d(1)}-1${d(1)} 1${d(1)}:${d(2)} 2025-0${d(1)}-2${d(1)} 0${d(1)}:${d(2)}`,
        0.01,
      ],
      [
        'two dates starting on day 23 to 27',
        (d: (n: number) => string) =>
          `2${2 + (Number(d(1)) % 5) + 1}/0${d(1)}/2025 - 1${d(1)}/0${d(1)}/2025`,
        0,
      ],
      [
        'two dates starting on day 30',
        (d: (n: number) => string) => `30/0${d(1)}/2025 - 1${d(1)}/1${Number(d(1)) % 3}/2026`,
        0,
      ],
      [
        'four times starting at 22h or 23h',
        (d: (n: number) => string) =>
          `2${2 + (Number(d(1)) % 2)}:${Number(d(1)) % 6}${d(1)} 1${d(1)}:3${d(1)} 0${d(1)}:4${d(1)} 1${d(1)}:5${d(1)}`,
        0,
      ],
    ])('keeps the false-positive rate low (%s)', (_label, generate, maximum) => {
      expect(rate(generate)).toBeLessThanOrEqual(maximum);
    });
  });

  describe('CPF', () => {
    it.each([
      ['masked', `Meu CPF é ${VALID_CPF_MASKED}`],
      ['plain', `CPF ${VALID_CPF_PLAIN}`],
      ['spaces', 'cpf 529 982 247 25'],
      ['slash before the check digits', 'cpf 529.982.247/25'],
      ['dots only', 'cpf 529.982.247.25'],
      ['spaced hyphen', 'cpf 529.982.247 - 25'],
      ['glued to a hyphen', 'CPF-52998224725'],
      ['after "nº."', 'CPF nº.52998224725'],
      ['fullwidth digits', 'cpf ５２９９８２２４７２５'],
      ['followed by a period', `Meu CPF é ${VALID_CPF_MASKED}.`],
      ['en dashes', 'CPF 529\u2013982\u2013247\u201325'],
      ['wide spaced separators', 'cpf 529 . 982 . 247 - 25'],
      [
        'Arabic-Indic digits',
        'CPF \u0665\u0662\u0669\u0669\u0668\u0662\u0662\u0664\u0667\u0662\u0665',
      ],
    ])('refuses a CPF with valid check digits (%s)', (_label, text) => {
      expect(value(text)).toBe('cpf');
    });

    it.each([
      ['one digit per group in the value', 'CPF 5 2 9 9 8 2 2 4 7 2 5'],
      ['five and six digits', 'cpf: 52998 224725'],
      ['shifted slashes', 'cpf 5299/82/24 725'],
      ['shifted mask', 'cpf 529.982.24/72-5'],
      ['label a few words before', 'CPF do titular: 5299 8224 725'],
      ['mixed separators', 'cpf 529/982-247.25'],
      ['pipe', 'CPF 52998|224725'],
    ])('refuses a regrouped CPF next to a CPF label (%s)', (_label, text) => {
      expect(value(text)).toBe('cpf');
    });

    it.each([['5 2 9 9 8 2 2 4 7 2 5'], ['52998 224725'], ['52998|224725'], ['529/982-247.25']])(
      'refuses a regrouped CPF under a cpf key (%s)',
      (text) => {
        expect(findSensitiveMemoryData({ key: 'cpf', value: text })).toBe('cpf');
        expect(findSensitiveMemoryData({ key: 'cpf_titular', value: text })).toBe('cpf');
      },
    );

    it('keeps the strict CPF shape without a label', () => {
      expect(value('códigos 5 2 9 9 8 2 2 4 7 2 5')).toBeNull();
      expect(value('pedido 52998 224725')).toBeNull();
    });

    it('accepts a CPF whose check digits are wrong', () => {
      expect(value(`CPF ${INVALID_CPF}`)).toBeNull();
    });

    it('accepts repeated-digit sequences that satisfy the checksum arithmetic', () => {
      expect(value('Código 111.111.111-11')).toBeNull();
    });
  });

  describe('explicit passwords', () => {
    it.each([
      ['senha: x'],
      ['minha senha é hunter2'],
      ['Minha senha do banco é abc123'],
      ['password: hunter2'],
      ['The user password is hunter2'],
      ['A senha do e-mail do usuário é hunter2'],
      ['senha=hunter2'],
      ['SENHA: hunter2'],
      ['pwd: hunter2'],
      ['pin: 4821'],
      ['meu PIN é 4821'],
      ['passcode: 4821'],
      ['código de acesso: 4821'],
      ['contraseña: hunter2'],
      ['senhas: a1, b2'],
      ['senha hunter2'],
      ['senha - hunter2'],
      ['senha -> hunter2'],
      ['senha:\nhunter2'],
      ['senha：hunter2'],
      ['sen​ha: hunter2'],
      ['senha (banco): hunter2'],
      ['a senha do portal do cliente da empresa de energia é hunter2'],
      ['the password for wifi: hunter2'],
    ])('refuses %j', (text) => {
      expect(value(text)).toBe('password');
    });

    it('handles decomposed accents', () => {
      expect(value('minha senha é hunter2')).toBe('password');
    });

    it.each([
      ['senha_banco', 'abc'],
      ['senhaBanco', 'hunter2'],
      ['senha-banco', 'hunter2'],
      ['banco_senha', 'abc'],
      ['wifi_password', 'hunter2'],
      ['senhas_do_usuario', 'banco hunter2'],
      ['pin', '4821'],
      ['pin_banco', '4821'],
      ['pin_do_cartao', '4821'],
      ['pinBanco', '4821'],
      ['pwd', 'hunter'],
      ['codigo_de_acesso', 'abcd'],
      ['pin', 'O PIN do usuário é 4821'],
      ['senha', 'cavalo correto bateria grampo'],
      ['senha', 'a'.repeat(65)],
      ['password', 'correct horse battery staple'],
      ['senha_banco', 'abacaxi azul'],
      ['pin', 'quatro oito dois um'],
      ['pwd', 'frase longa sem digito nenhum'],
      ['codigo_de_acesso', 'abc def'],
      ['gerenciador_de_senhas', '4821'],
      ['gerenciador_de_senhas', 'usa Bitwarden e a mestra é abacaxi'],
    ])('refuses a credential under the password key %s', (key, text) => {
      expect(findSensitiveMemoryData({ key, value: text })).toBe('password');
    });

    it.each([
      ['resenha_livro', '4821'],
      ['resenha_livro', 'Gostou de Dom Casmurro'],
      ['gerenciador_de_senhas', 'usa Bitwarden'],
      ['gerenciador_de_senhas', 'Bitwarden'],
      ['gerenciador_de_senhas', 'gerenciador de senhas'],
      ['senha', 'usa 1Password'],
      ['senha_wifi', 'fica no KeePass'],
      ['senhas', 'Proton Pass'],
      ['password', 'stored in the password manager'],
      ['senha', ''],
      ['spinner_style', 'dots'],
    ])('accepts the key %s, which only mentions or contains a password word', (key, text) => {
      expect(findSensitiveMemoryData({ key, value: text })).toBeNull();
    });

    it.each([
      ['Prefere usar um gerenciador de senhas'],
      ['A política de senha é trocar a cada 90 dias'],
      ['His password is stored in 1Password'],
      ['Esqueceu a senha do banco na semana passada'],
    ])('accepts text that merely mentions passwords: %j', (text) => {
      expect(value(text)).toBeNull();
    });

    it('stays fast on long adversarial input', () => {
      const started = Date.now();
      value(`senha ${'a '.repeat(5000)}`);
      value('senha a a a a a '.repeat(2000));
      value('12 '.repeat(3333));
      value('1 '.repeat(5000));
      expect(Date.now() - started).toBeLessThan(1000);
    });
  });

  it('accepts an ordinary memory', () => {
    expect(
      findSensitiveMemoryData({
        key: 'preferencias',
        value: 'Prefere respostas curtas, mora em Recife e tem 2 filhos (nascidos em 2015 e 2018).',
      }),
    ).toBeNull();
  });
});

describe('sensitiveMemoryBlockResponse', () => {
  it.each<SensitiveMemoryCategory>(['card', 'cpf', 'password'])(
    'names the %s category with a stable code and nothing else',
    (category) => {
      const body = sensitiveMemoryBlockResponse(category);
      expect(Object.keys(body).sort()).toEqual(['category', 'error', 'message']);
      expect(body).toEqual(expect.objectContaining({ error: 'memory_sensitive_data', category }));
      expect(body.message).not.toMatch(/\d/);
    },
  );
});
