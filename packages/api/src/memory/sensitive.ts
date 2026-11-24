/**
 * Unconditional guard against persisting payment cards, CPFs and explicit
 * passwords in user memory (LGPD). Unlike the configurable `filters.memories`
 * PII rules, this is not a lever: it always runs, and a match refuses the whole
 * write instead of storing a redacted copy.
 */

export type SensitiveMemoryCategory = 'card' | 'cpf' | 'password';

export const SENSITIVE_MEMORY_ERROR_CODE = 'memory_sensitive_data';

export interface SensitiveMemoryBlockResponse {
  error: typeof SENSITIVE_MEMORY_ERROR_CODE;
  message: string;
}

export interface SensitiveMemoryInput {
  key?: string;
  value?: string;
}

const MIN_PAN_DIGITS = 13;
const MAX_PAN_DIGITS = 19;

/** Digit groups joined by at most one space or hyphen between them. */
const DIGIT_RUN = /\d+(?:[ -]\d+)*/g;
const CPF_CANDIDATE = /(?<![\d.-])(\d{3})\.?(\d{3})\.?(\d{3})-?(\d{2})(?![\d.-]?\d)/g;
/**
 * A password label followed, within a few words, by an assignment (`:`/`=`)
 * or a copula (`é`, `is`…) and a value. Covers first-person requests
 * ("minha senha é …") and the third-person sentences the memory agent writes
 * ("A senha do e-mail do usuário é …").
 */
const PASSWORD_ASSIGNMENT =
  /\b(?:senha|password|passwd|pwd)\b(?:[ \t]+[\p{L}\p{N}'’-]+){0,5}?(?:[ \t]*[:=]|[ \t]+(?:é|eh|is|was|era|será)[ \t]+)[ \t]*[^\s:=]/iu;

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

/**
 * Tries every contiguous window of separator-delimited groups, so a PAN
 * followed by a CVV or preceded by another number is still found.
 */
function containsPan(run: string): boolean {
  const groups = run.split(/[ -]/);
  for (let start = 0; start < groups.length; start += 1) {
    let digits = '';
    for (let end = start; end < groups.length; end += 1) {
      digits += groups[end];
      if (digits.length > MAX_PAN_DIGITS) {
        break;
      }
      if (digits.length >= MIN_PAN_DIGITS && passesLuhn(digits)) {
        return true;
      }
    }
  }
  return false;
}

function hasCard(text: string): boolean {
  for (const match of text.matchAll(DIGIT_RUN)) {
    if (match[0].replace(/[ -]/g, '').length >= MIN_PAN_DIGITS && containsPan(match[0])) {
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

/** Keys are snake_case, so `senha_banco` reads as the label "senha banco". */
function toInspectableText({ key, value }: SensitiveMemoryInput): string {
  const label = typeof key === 'string' ? key.replace(/_/g, ' ').trim() : '';
  const body = typeof value === 'string' ? value : '';
  return (label ? `${label}: ${body}` : body).normalize('NFC');
}

/**
 * @returns the first sensitive category found in the memory key or value, or
 * null when the memory can be stored.
 */
export function findSensitiveMemoryData(
  memory: SensitiveMemoryInput,
): SensitiveMemoryCategory | null {
  const text = toInspectableText(memory);
  if (hasCard(text)) {
    return 'card';
  }
  if (hasCpf(text)) {
    return 'cpf';
  }
  if (PASSWORD_ASSIGNMENT.test(text)) {
    return 'password';
  }
  return null;
}

/** Response body for a refused write; it never echoes the submitted content. */
export function sensitiveMemoryBlockResponse(): SensitiveMemoryBlockResponse {
  return {
    error: SENSITIVE_MEMORY_ERROR_CODE,
    message: 'For security, card, CPF or password data is not stored in memory.',
  };
}

/** Tool result for the model, which relays the refusal to the user. */
export const SENSITIVE_MEMORY_TOOL_REFUSAL =
  'Refused: for security, card numbers, CPF and passwords are never stored in memory, even when the user asks. Nothing was saved. Tell the user, in their language: "Por segurança, não guardo dados de cartão, CPF ou senha na memória." Do not retry with the data masked or rephrased.';
