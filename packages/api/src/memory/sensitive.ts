/**
 * Unconditional guard against persisting payment cards, CPFs and explicit
 * passwords in user memory (LGPD). Unlike the configurable `filters.memories`
 * PII rules, this is not a lever: it always runs, and a match refuses the whole
 * write instead of storing a redacted copy.
 *
 * Card and CPF detection validate check digits, so arbitrary numbers pass.
 * Password detection in free text is best effort: it looks for a password label
 * followed by an assignment or by a secret-looking value.
 */

export type SensitiveMemoryCategory = 'card' | 'cpf' | 'password';

export const SENSITIVE_MEMORY_ERROR_CODE = 'memory_sensitive_data';

export interface SensitiveMemoryBlockResponse {
  error: typeof SENSITIVE_MEMORY_ERROR_CODE;
  category: SensitiveMemoryCategory;
  message: string;
}

export interface SensitiveMemoryInput {
  key?: string;
  value?: string;
}

const MIN_PAN_DIGITS = 13;
const MAX_PAN_DIGITS = 19;
const CNPJ_DIGITS = 14;
/** A PAN glued to its expiry and CVV; longer digit strings read as barcodes or IDs. */
const MAX_GLUED_PAN_DIGITS = 26;

/** Replaced spans become a letter so they split digit runs instead of joining them. */
const RUN_BREAK = ' x ';
const DATE =
  /(?<!\d)(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}\/\d{2})(?!\d)/g;
const BOLETO_LINE = /(?<!\d)\d{5}\.\d{5}\s+\d{5}\.\d{6}\s+\d{5}\.\d{6}\s+\d\s+\d{14}(?!\d)/g;
/** Digit groups joined by short runs of anything that is not a letter or digit. */
const DIGIT_RUN = /\d+(?:[^\p{L}\p{N}]{1,3}\d+)*/gu;
const GROUP_SEPARATOR = /[^\p{L}\p{N}]+/u;
const CPF_CANDIDATE =
  /(?<!\d)(\d{3})[.\s/-]{0,3}(\d{3})[.\s/-]{0,3}(\d{3})[.\s/-]{0,3}(\d{2})(?!\d)/gu;

const PASSWORD_KEY = /senha|password|passwd|passcode|contrase[nñ]a/i;
const BEFORE = String.raw`(?<![\p{L}\p{N}])`;
const AFTER = String.raw`(?![\p{L}\p{N}])`;
const LABEL = String.raw`${BEFORE}(?:senhas?|passwords?|passwd|pwd|pin|passcode|contrase[ñn]as?|c[oó]digo\s+de\s+acesso)${AFTER}`;
/** Up to eight words or one short parenthetical between the label and its value. */
const FILLER = String.raw`(?:[ \t]+[\p{L}\p{N}'’.@_-]+|[ \t]*\([^()\n]{0,40}\)){0,8}?`;
const ASSIGNMENT = String.raw`\s*(?:[:=]|->|=>|→|-(?=\s))\s*[^\s:=]`;
const COPULA = String.raw`[ \t]+(?:é|eh|is|was|era|será)[ \t]+`;
/** A value with a digit or symbol, or a quoted one, reads as a secret rather than prose. */
const SECRET = String.raw`(?:["'“][^"'”\n]+["'”]|[^\s"'“]*[\d!@#$%&*?+~^_][^\s]*)`;
const PASSWORD_PATTERNS: readonly RegExp[] = [
  new RegExp(`${LABEL}${FILLER}${ASSIGNMENT}`, 'iu'),
  new RegExp(`${LABEL}${FILLER}${COPULA}${SECRET}`, 'iu'),
  new RegExp(`${BEFORE}(?:minha|meu|my)[ \\t]+${LABEL}${FILLER}${COPULA}\\S`, 'iu'),
  new RegExp(`${LABEL}[ \\t]+${SECRET}`, 'iu'),
];

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

const ANY_PAN_LENGTH = [13, 16, 19] as const;

/** PAN lengths issued under the brand the prefix belongs to; empty for no known brand. */
function brandLengths(digits: string): readonly number[] {
  const two = Number(digits.slice(0, 2));
  const three = Number(digits.slice(0, 3));
  const four = Number(digits.slice(0, 4));
  if (digits[0] === '4') {
    return ANY_PAN_LENGTH; // Visa, and Elo ranges starting with 4
  }
  if ((two >= 51 && two <= 55) || (four >= 2221 && four <= 2720)) {
    return [16]; // Mastercard
  }
  if (two === 34 || two === 37) {
    return [15]; // American Express
  }
  if (four === 3841) {
    return ANY_PAN_LENGTH; // Hipercard
  }
  if (four === 5041 || four === 5066 || four === 5067 || three === 509) {
    return [16]; // Elo
  }
  if (digits[0] === '6') {
    return [16, 17, 18, 19]; // Discover, Elo, Hipercard (606282)
  }
  return [];
}

function isPan(digits: string): boolean {
  return brandLengths(digits).includes(digits.length) && passesLuhn(digits);
}

function cnpjCheckDigit(digits: string, length: number): number {
  let sum = 0;
  for (let index = 0; index < length; index += 1) {
    /** Weights cycle 2..9 from the rightmost digit: 5,4,3,2,9,8,7,6,5,4,3,2 for the first. */
    sum += (digits.charCodeAt(index) - 48) * (((length - 1 - index) % 8) + 2);
  }
  const remainder = sum % 11;
  return remainder < 2 ? 0 : 11 - remainder;
}

function isValidCnpj(digits: string): boolean {
  if (digits.length !== CNPJ_DIGITS || /^(\d)\1+$/.test(digits)) {
    return false;
  }
  return (
    cnpjCheckDigit(digits, 12) === digits.charCodeAt(12) - 48 &&
    cnpjCheckDigit(digits, 13) === digits.charCodeAt(13) - 48
  );
}

/**
 * Concatenates whole separator-delimited groups (never splitting one), so a
 * PAN stays findable inside a longer run, plus the prefixes of a single group
 * longer than any PAN (up to a PAN glued to its expiry and CVV).
 */
function runContainsPan(groups: readonly string[]): boolean {
  for (let start = 0; start < groups.length; start += 1) {
    const first = groups[start];
    if (first.length > MAX_GLUED_PAN_DIGITS) {
      continue;
    }
    if (first.length > MAX_PAN_DIGITS) {
      for (let length = MIN_PAN_DIGITS; length <= MAX_PAN_DIGITS; length += 1) {
        if (isPan(first.slice(0, length))) {
          return true;
        }
      }
      continue;
    }
    let digits = '';
    for (let end = start; end < groups.length; end += 1) {
      digits += groups[end];
      if (digits.length > MAX_PAN_DIGITS) {
        break;
      }
      if (digits.length >= MIN_PAN_DIGITS && !isValidCnpj(digits) && isPan(digits)) {
        return true;
      }
    }
  }
  return false;
}

function hasCard(text: string): boolean {
  for (const match of text.matchAll(DIGIT_RUN)) {
    const groups = match[0].split(GROUP_SEPARATOR);
    const total = groups.reduce((sum, group) => sum + group.length, 0);
    if (total >= MIN_PAN_DIGITS && runContainsPan(groups)) {
      return true;
    }
  }
  return false;
}

function cpfCheckDigit(digits: string, length: number): number {
  let sum = 0;
  for (let index = 0; index < length; index += 1) {
    sum += (digits.charCodeAt(index) - 48) * (length + 1 - index);
  }
  const remainder = (sum * 10) % 11;
  return remainder === 10 ? 0 : remainder;
}

function isValidCpf(digits: string): boolean {
  if (/^(\d)\1{10}$/.test(digits)) {
    return false;
  }
  return (
    cpfCheckDigit(digits, 9) === digits.charCodeAt(9) - 48 &&
    cpfCheckDigit(digits, 10) === digits.charCodeAt(10) - 48
  );
}

function hasCpf(text: string): boolean {
  for (const match of text.matchAll(CPF_CANDIDATE)) {
    if (isValidCpf(match.slice(1, 5).join(''))) {
      return true;
    }
  }
  return false;
}

/** Folds fullwidth forms and NBSP (NFKC) and drops invisible format characters. */
function normalize(text: string): string {
  return text.normalize('NFKC').replace(/\p{Cf}/gu, '');
}

function findInText(raw: string): SensitiveMemoryCategory | null {
  const text = normalize(raw);
  const numeric = text.replace(BOLETO_LINE, RUN_BREAK).replace(DATE, RUN_BREAK);
  if (hasCard(numeric)) {
    return 'card';
  }
  if (hasCpf(numeric)) {
    return 'cpf';
  }
  if (PASSWORD_PATTERNS.some((pattern) => pattern.test(text))) {
    return 'password';
  }
  return null;
}

/**
 * @returns the first sensitive category found in the memory key or value, or
 * null when the memory can be stored. A key that names a password refuses any
 * value, since the value is then the password itself.
 */
export function findSensitiveMemoryData(
  memory: SensitiveMemoryInput,
): SensitiveMemoryCategory | null {
  const key = typeof memory.key === 'string' ? normalize(memory.key) : '';
  if (key && PASSWORD_KEY.test(key)) {
    return 'password';
  }
  const keyCategory = key ? findInText(key) : null;
  if (keyCategory != null) {
    return keyCategory;
  }
  return typeof memory.value === 'string' ? findInText(memory.value) : null;
}

const BLOCK_MESSAGES: Readonly<Record<SensitiveMemoryCategory, string>> = {
  card: 'For security, payment card data is not stored in memory.',
  cpf: 'For security, CPF numbers are not stored in memory.',
  password: 'For security, passwords are not stored in memory.',
};

/** Response body for a refused write; it names the category, never the content. */
export function sensitiveMemoryBlockResponse(
  category: SensitiveMemoryCategory,
): SensitiveMemoryBlockResponse {
  return { error: SENSITIVE_MEMORY_ERROR_CODE, category, message: BLOCK_MESSAGES[category] };
}

const TOOL_SUBJECTS: Readonly<Record<SensitiveMemoryCategory, string>> = {
  card: 'payment card numbers are',
  cpf: 'CPF numbers are',
  password: 'passwords are',
};

const USER_NOTICES: Readonly<Record<SensitiveMemoryCategory, string>> = {
  card: 'Por segurança, não guardo dados de cartão na memória.',
  cpf: 'Por segurança, não guardo CPF na memória.',
  password: 'Por segurança, não guardo senhas na memória.',
};

/** Tool result for the model, which relays the refusal to the user. */
export function sensitiveMemoryToolRefusal(category: SensitiveMemoryCategory): string {
  return `Refused: for security, ${TOOL_SUBJECTS[category]} never stored in memory, even when the user asks. Nothing was saved. Tell the user, in their language: "${USER_NOTICES[category]}" Do not retry with the data masked or rephrased.`;
}
