/**
 * Unconditional guard against persisting payment cards, CPFs and explicit
 * passwords in user memory (LGPD). Unlike the configurable `filters.memories`
 * PII rules, this is not a lever: it always runs, and a match refuses the whole
 * write instead of storing a redacted copy.
 *
 * Card and CPF detection validate check digits, so arbitrary numbers pass.
 * Password detection in free text is best effort: it looks for a password label
 * followed by an assignment or by a secret-looking value. Each memory is
 * inspected alone, so data split across memories, encoded (base64) or spelled
 * out in words is out of reach.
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

const MIN_PAN_DIGITS = 12;
const MAX_PAN_DIGITS = 19;
const CNPJ_DIGITS = 14;
/** A PAN glued to its expiry and CVV; longer digit strings read as barcodes or IDs. */
const MAX_GLUED_PAN_DIGITS = 26;
/** Characters searched on each side of a digit run for a card label. */
const CARD_LABEL_WINDOW = 40;
/** Characters searched before a digit run for a CPF label. */
const CPF_LABEL_WINDOW = 20;
const CPF_DIGITS = 11;
/** Longest contiguous run of Unicode decimal digits (Mathematical digits: five blocks of ten). */
const MAX_DECIMAL_DIGIT_RUN = 50;

/** Replaced spans become a letter so they split digit runs instead of joining them. */
const RUN_BREAK = ' x ';
const DATE =
  /(?<!\d)(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}\/\d{2})(?!\d)/g;
const TIME = /(?<!\d)\d{1,2}:\d{2}(?::\d{2})?(?!\d)/g;
const BOLETO_LINE = /(?<!\d)\d{5}\.\d{5}\s+\d{5}\.\d{6}\s+\d{5}\.\d{6}\s+\d\s+\d{14}(?!\d)/g;
/** CNJ lawsuit numbers: NNNNNNN-DD.AAAA.J.TR.OOOO, or the same 20 digits unmasked. */
const CNJ_MASKED = /(?<!\d)\d{7}-\d{2}\.\d{4}\.\d\.\d{2}\.\d{4}(?!\d)/g;
const CNJ_PLAIN = /(?<!\d)(\d{7})(\d{2})(\d{11})(?!\d)/g;
/**
 * Cards and CPFs share one separator rule: up to eight characters that are
 * neither letters nor digits. The class excludes digits, so matching stays linear.
 */
const SEPARATOR = String.raw`[^\p{L}\p{N}]`;
const DIGIT_RUN = new RegExp(String.raw`\d+(?:${SEPARATOR}{1,8}\d+)*`, 'gu');
const GROUP_SEPARATOR = new RegExp(`${SEPARATOR}+`, 'u');
const CPF_CANDIDATE = new RegExp(
  String.raw`(?<!\d)(\d{3})${SEPARATOR}{0,8}(\d{3})${SEPARATOR}{0,8}(\d{3})${SEPARATOR}{0,8}(\d{2})(?!\d)`,
  'gu',
);
/** Only unambiguous card words: "crédito", "visa", "elo" or a bare "card" also appear in ordinary prose. */
const CARD_LABEL =
  /(?<![\p{L}\p{N}])(?:cart(?:ão|ao|ões|oes)|(?:credit|debit)\s+cards?|card\s+numbers?|mastercard|amex|hipercard|diners|jcb|maestro|cvv2?|cvc)(?![\p{L}\p{N}])/iu;
const CPF_LABEL = /(?<![\p{L}\p{N}])cpf(?![\p{L}\p{N}])/iu;
/** Next to a CPF label, any grouping of digits by spaces, dots, slashes, hyphens or dashes. */
const LOOSE_CPF_RUN = /\d+(?:[\s./\-\u2010-\u2015]{1,8}\d+)*/gu;
const NON_ASCII_DIGIT = /[^\P{Nd}0-9]/gu;
const DECIMAL_DIGIT = /^\p{Nd}$/u;
const NON_DIGITS = /\D/g;

/** Key components (split on `_`, `-`, `.` and camelCase) that name a credential. */
const PASSWORD_KEY_WORDS: ReadonlySet<string> = new Set([
  'senha',
  'senhas',
  'password',
  'passwords',
  'passwd',
  'pwd',
  'pin',
  'pins',
  'passcode',
  'contrasena',
  'contrasenas',
]);
const ACCESS_CODE_KEY = /(?:^| )codigo(?: de)? acesso(?: |$)/;
const CPF_KEY_WORD = 'cpf';
/**
 * The only value a credential key may hold besides nothing: the whole value
 * names a password manager from a closed list, after a few connecting words.
 */
const MANAGER_REFERENCE =
  /^(?:(?:usa|uso|usar|use|uses|using|utiliza|guardad[ao]s?|guarda|fica|ficam|est[aá]|est[aã]o|salvas?|stored|kept|saved|in|on|no|na|nos|nas|em|via|o|a|os|as|the|um|uma|seu|sua|meu|minha|my|his|her|their)\s+){0,5}(?:bitwarden|1password|lastpass|keepass(?:xc)?|dashlane|nordpass|proton\s+pass|keeper|gerenciador\s+de\s+senhas|password\s+manager)\s*[.!]?$/iu;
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

interface CardBrand {
  readonly lengths: readonly number[];
  readonly matches: (digits: string) => boolean;
}

const prefix = (digits: string, size: number): number => Number(digits.slice(0, size));
const between = (value: number, low: number, high: number): boolean =>
  value >= low && value <= high;
const lengthsFrom = (low: number, high: number): readonly number[] =>
  Array.from({ length: high - low + 1 }, (_, index) => low + index);

/** Issuer prefixes with the PAN lengths each brand issues. */
const CARD_BRANDS: readonly CardBrand[] = [
  { lengths: [13, 16, 19], matches: (d) => d[0] === '4' }, // Visa, Elo ranges starting with 4
  {
    lengths: [16],
    matches: (d) => between(prefix(d, 2), 51, 55) || between(prefix(d, 4), 2221, 2720),
  }, // Mastercard
  { lengths: [15], matches: (d) => prefix(d, 2) === 34 || prefix(d, 2) === 37 }, // Amex
  { lengths: lengthsFrom(16, 19), matches: (d) => between(prefix(d, 4), 3528, 3589) }, // JCB
  {
    lengths: lengthsFrom(14, 19),
    matches: (d) => between(prefix(d, 3), 300, 305) || [36, 38, 39].includes(prefix(d, 2)),
  }, // Diners
  { lengths: [13, 16, 19], matches: (d) => prefix(d, 4) === 3841 }, // Hipercard
  {
    lengths: [16],
    matches: (d) => [5041, 5066, 5067].includes(prefix(d, 4)) || prefix(d, 3) === 509,
  }, // Elo
  {
    lengths: lengthsFrom(12, 19),
    matches: (d) => [5018, 5020, 5038, 5893, 6304, 6759, 6761, 6762, 6763].includes(prefix(d, 4)),
  }, // Maestro
  { lengths: lengthsFrom(16, 19), matches: (d) => d[0] === '6' }, // Discover, Elo, Hipercard, UnionPay
];

function isPan(digits: string): boolean {
  return (
    passesLuhn(digits) &&
    CARD_BRANDS.some((brand) => brand.lengths.includes(digits.length) && brand.matches(digits))
  );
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
 * PAN stays findable inside a longer run. With a card label nearby it also
 * tries the prefixes of a single group longer than any PAN (a PAN glued to its
 * expiry and CVV); without one, such a group reads as a lawsuit number or ID.
 */
function runContainsPan(groups: readonly string[], allowGlued: boolean): boolean {
  for (let start = 0; start < groups.length; start += 1) {
    const first = groups[start];
    if (first.length > MAX_GLUED_PAN_DIGITS) {
      continue;
    }
    if (first.length > MAX_PAN_DIGITS) {
      if (!allowGlued) {
        continue;
      }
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

function runHasPan(run: string, allowGlued: boolean): boolean {
  const groups = run.split(GROUP_SEPARATOR);
  const total = groups.reduce((sum, group) => sum + group.length, 0);
  return total >= MIN_PAN_DIGITS && runContainsPan(groups, allowGlued);
}

function hasCardLabelNear(text: string, start: number, end: number): boolean {
  return CARD_LABEL.test(
    text.slice(Math.max(0, start - CARD_LABEL_WINDOW), end + CARD_LABEL_WINDOW),
  );
}

/** Dates, times and boleto lines become run breaks, so their digits never join a PAN. */
function withoutAmbiguousNumbers(text: string): string {
  return text.replace(BOLETO_LINE, RUN_BREAK).replace(DATE, RUN_BREAK).replace(TIME, RUN_BREAK);
}

function mod97(digits: string): number {
  let remainder = 0;
  for (let index = 0; index < digits.length; index += 1) {
    remainder = (remainder * 10 + digits.charCodeAt(index) - 48) % 97;
  }
  return remainder;
}

/** CNJ check digits (ISO 7064 mod 97-10) over NNNNNNN AAAA J TR OOOO. */
function isValidCnj(sequence: string, check: string, tail: string): boolean {
  return 98 - mod97(`${sequence}${tail}00`) === Number(check);
}

/** Lawsuit numbers become run breaks before any card search: masked always, plain when valid. */
function withoutLawsuitNumbers(text: string): string {
  return text
    .replace(CNJ_MASKED, RUN_BREAK)
    .replace(CNJ_PLAIN, (match, sequence: string, check: string, tail: string) =>
      isValidCnj(sequence, check, tail) ? RUN_BREAK : match,
    );
}

/** A run made only of complete dates and times, such as two dates or four times in a row. */
function isOnlyDatesAndTimes(run: string): boolean {
  return !/\d/.test(run.replace(DATE, '').replace(TIME, ''));
}

/** The whole run, every group joined, is one PAN: a date-shaped group cannot hide part of it. */
function runIsPan(run: string): boolean {
  const digits = run.replace(NON_DIGITS, '');
  return digits.length <= MAX_PAN_DIGITS && !isValidCnpj(digits) && isPan(digits);
}

/**
 * Each run is first checked as written, before anything is excluded: next to a
 * card label every group combination counts, elsewhere only the whole run. Then
 * dates and boleto lines are excluded, so ordinary numbers do not join a PAN.
 */
function hasCard(raw: string): boolean {
  const text = withoutLawsuitNumbers(raw);
  for (const match of text.matchAll(DIGIT_RUN)) {
    if (isOnlyDatesAndTimes(match[0])) {
      continue;
    }
    const start = match.index ?? 0;
    const labelled = hasCardLabelNear(text, start, start + match[0].length);
    if (labelled ? runHasPan(match[0], true) : runIsPan(match[0])) {
      return true;
    }
  }
  for (const match of withoutAmbiguousNumbers(text).matchAll(DIGIT_RUN)) {
    if (runHasPan(match[0], false)) {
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

/** Any grouping of exactly eleven digits counts once a CPF label sits just before it, or in the key. */
function hasLabelledCpf(text: string, labelledByKey: boolean): boolean {
  for (const match of text.matchAll(LOOSE_CPF_RUN)) {
    const start = match.index ?? 0;
    if (
      !labelledByKey &&
      !CPF_LABEL.test(text.slice(Math.max(0, start - CPF_LABEL_WINDOW), start))
    ) {
      continue;
    }
    const digits = match[0].replace(NON_DIGITS, '');
    if (digits.length === CPF_DIGITS && isValidCpf(digits)) {
      return true;
    }
  }
  return false;
}

function hasCpf(text: string, labelledByKey = false): boolean {
  if (hasLabelledCpf(text, labelledByKey)) {
    return true;
  }
  for (const match of withoutAmbiguousNumbers(text).matchAll(CPF_CANDIDATE)) {
    if (isValidCpf(match.slice(1, 5).join(''))) {
      return true;
    }
  }
  return false;
}

/** Unicode decimal digits come in contiguous runs of ten, so the offset in the run is the value. */
function toAsciiDigit(digit: string): string {
  const codePoint = digit.codePointAt(0) ?? 48;
  let start = codePoint;
  while (
    codePoint - start < MAX_DECIMAL_DIGIT_RUN &&
    DECIMAL_DIGIT.test(String.fromCodePoint(start - 1))
  ) {
    start -= 1;
  }
  return String((codePoint - start) % 10);
}

/**
 * Folds fullwidth forms and NBSP (NFKC), drops invisible format characters and
 * maps every decimal digit (Arabic-Indic, Devanagari…) to its ASCII value.
 */
function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(NON_ASCII_DIGIT, toAsciiDigit);
}

function findInText(raw: string, cpfKey = false): SensitiveMemoryCategory | null {
  const text = normalize(raw);
  if (hasCard(text)) {
    return 'card';
  }
  if (hasCpf(text, cpfKey)) {
    return 'cpf';
  }
  if (PASSWORD_PATTERNS.some((pattern) => pattern.test(text))) {
    return 'password';
  }
  return null;
}

/** Lowercase, accent-free components of a key split on `_`, `-`, `.` and camelCase. */
function keyComponents(key: string): string[] {
  return key
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function keyNamesPassword(components: readonly string[]): boolean {
  return (
    components.some((component) => PASSWORD_KEY_WORDS.has(component)) ||
    ACCESS_CODE_KEY.test(components.join(' '))
  );
}

/**
 * @returns the first sensitive category found in the memory key or value, or
 * null when the memory can be stored. A key that names a password refuses any
 * value except nothing or, as the whole value, a reference to a password
 * manager ("usa Bitwarden"). A key that names a CPF makes every grouping of
 * eleven digits in the value a CPF candidate.
 */
export function findSensitiveMemoryData(
  memory: SensitiveMemoryInput,
): SensitiveMemoryCategory | null {
  const key = typeof memory.key === 'string' ? normalize(memory.key) : '';
  const value = typeof memory.value === 'string' ? normalize(memory.value).trim() : '';
  const components = key ? keyComponents(key) : [];
  if (keyNamesPassword(components) && value !== '' && !MANAGER_REFERENCE.test(value)) {
    return 'password';
  }
  const keyCategory = key ? findInText(key) : null;
  if (keyCategory != null) {
    return keyCategory;
  }
  return typeof memory.value === 'string'
    ? findInText(memory.value, components.includes(CPF_KEY_WORD))
    : null;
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
