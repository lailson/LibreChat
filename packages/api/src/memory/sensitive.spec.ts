import { findSensitiveMemoryData, sensitiveMemoryBlockResponse } from './sensitive';

/** Synthetic fixtures only: test PANs and generated CPFs, never real data. */
const VALID_PAN = '4111 1111 1111 1111';
const LUHN_FAILING_PAN = '4111 1111 1111 1112';
const VALID_CPF_MASKED = '529.982.247-25';
const VALID_CPF_PLAIN = '52998224725';
const INVALID_CPF = '529.982.247-26';

describe('findSensitiveMemoryData', () => {
  describe('payment card numbers', () => {
    it.each([
      ['spaced', `Meu cartão é ${VALID_PAN}`],
      ['hyphenated', 'cartão 4111-1111-1111-1111'],
      ['contiguous', 'card 4111111111111111 on file'],
      ['15-digit Amex', 'Amex 3782 822463 10005'],
      ['followed by a CVV', `cartão ${VALID_PAN} 123`],
    ])('refuses a Luhn-valid PAN (%s)', (_label, value) => {
      expect(findSensitiveMemoryData({ value })).toBe('card');
    });

    it('accepts a 16-digit number that fails the Luhn check', () => {
      expect(findSensitiveMemoryData({ value: `Protocolo ${LUHN_FAILING_PAN}` })).toBeNull();
    });

    it('accepts digit runs shorter than a PAN', () => {
      expect(findSensitiveMemoryData({ value: 'Pedido 4111 1111 11' })).toBeNull();
    });
  });

  describe('CPF', () => {
    it.each([
      ['masked', `Meu CPF é ${VALID_CPF_MASKED}`],
      ['plain', `CPF ${VALID_CPF_PLAIN}`],
    ])('refuses a CPF with valid check digits (%s)', (_label, value) => {
      expect(findSensitiveMemoryData({ value })).toBe('cpf');
    });

    it('accepts a CPF whose check digits are wrong', () => {
      expect(findSensitiveMemoryData({ value: `CPF ${INVALID_CPF}` })).toBeNull();
    });

    it('accepts repeated-digit sequences that satisfy the checksum arithmetic', () => {
      expect(findSensitiveMemoryData({ value: 'Código 111.111.111-11' })).toBeNull();
    });
  });

  describe('explicit passwords', () => {
    it.each([
      ['senha: x'],
      ['minha senha é hunter2'],
      ['Minha senha do banco é abc123'],
      ['password: hunter2'],
      ['The user password is hunter2'],
      ['A senha do e-mail do usuário é xyz'],
    ])('refuses %j', (value) => {
      expect(findSensitiveMemoryData({ value })).toBe('password');
    });

    it('refuses a password whose label is carried by the key', () => {
      expect(findSensitiveMemoryData({ key: 'senha_banco', value: 'abc123' })).toBe('password');
    });

    it('handles decomposed accents', () => {
      expect(findSensitiveMemoryData({ value: 'minha senha é hunter2' })).toBe('password');
    });

    it('accepts text that merely mentions passwords', () => {
      expect(
        findSensitiveMemoryData({ value: 'Prefere usar um gerenciador de senhas' }),
      ).toBeNull();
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
  it('names a stable code and never echoes the submitted value', () => {
    const body = sensitiveMemoryBlockResponse();
    expect(body.error).toBe('memory_sensitive_data');
    expect(JSON.stringify(body)).not.toContain('4111');
  });
});
