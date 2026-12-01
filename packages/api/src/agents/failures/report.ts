import { readProperty, getSafeErrorMetadata } from '../../utils/errors';

/** What a provider failure says about itself, reduced to fields safe to log. */
export interface ProviderErrorReport {
  readonly status?: number;
  /** The provider's error code, or `other` when it does not look like one. */
  readonly errcode?: string;
  /** The provider's error type, or `other` when it does not look like one. */
  readonly errtype?: string;
}

/**
 * One provider failure that reached the user, in fields safe to count by in the log store.
 * The provider's message is deliberately absent: an OpenAI-compatible gateway may echo the
 * prompt in it, and the log store is shared across tenants.
 */
export interface ProviderErrorWarning extends ProviderErrorReport {
  readonly provider?: string;
  readonly endpoint?: string;
  readonly model?: string;
}

/**
 * The code shapes this log accepts: multi-word snake_case of letters (`insufficient_credits`,
 * `content_filter`), Node system errors (`ECONNRESET`, `EAI_AGAIN`), undici errors
 * (`UND_ERR_SOCKET`) and short numbers. Anything else — a single word, mixed case, digits runs,
 * a secret-shaped token — may come from the request or a credential, so it is reported as `other`.
 */
const PROVIDER_CODE = /^(?:[a-z]+(?:_[a-z]+)+|E[A-Z_]{2,31}|UND_ERR_[A-Z_]{1,48}|\d{1,4})$/;
const MAX_CODE_CHARS = 64;
/** Same bound as the cause walk in `../errors`: a transport code sits a few causes deep. */
const MAX_CAUSE_DEPTH = 4;
const OTHER_CODE = 'other';
const MAX_LABEL_CHARS = 128;
/** Control, format and line-separator characters: none belongs in a one-line label. */
const NON_LABEL_CHARACTER = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

/** Provider and model names: what model ids are made of, nothing a sentence needs. */
const MODEL_LABEL = /^[A-Za-z0-9._:/@-]{1,128}$/;

/**
 * A provider or model name, `other` when the tenant-controlled value has any other shape, or
 * `undefined` when there is none.
 */
export function readModelLabel(value: unknown): string | undefined {
  if (value == null) {
    return undefined;
  }
  return typeof value === 'string' && MODEL_LABEL.test(value) ? value : OTHER_CODE;
}

/** An endpoint name as a bounded single line, or `undefined`. */
export function readLogLabel(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_LABEL_CHARS) {
    return undefined;
  }
  if (value.trim() === '' || NON_LABEL_CHARACTER.test(value)) {
    return undefined;
  }
  return value;
}

function toCodeText(value: unknown): unknown {
  return typeof value === 'number' && Number.isInteger(value) ? String(value) : value;
}

/**
 * The first valid code for `field` on the error, its OpenAI-style `error` body or its `cause`
 * chain; `other` when a value exists but none is valid; `undefined` when there is none.
 */
function readField(error: object, field: string): string | undefined {
  let found = false;
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current != null; depth++) {
    for (const candidate of [
      readProperty(current, field),
      readProperty(readProperty(current, 'error'), field),
    ]) {
      if (candidate == null) {
        continue;
      }
      found = true;
      const text = toCodeText(candidate);
      if (typeof text === 'string' && text.length <= MAX_CODE_CHARS && PROVIDER_CODE.test(text)) {
        return text;
      }
    }
    current = readProperty(current, 'cause');
  }
  return found ? OTHER_CODE : undefined;
}

/** Status, provider code and type of a model failure. Never its message, body or headers. */
export function getProviderErrorReport(error: unknown): ProviderErrorReport {
  if (error == null || typeof error !== 'object') {
    return {};
  }
  const { status } = getSafeErrorMetadata(error);
  const errcode = readField(error, 'code');
  const errtype = readField(error, 'type');
  return {
    ...(status != null ? { status } : {}),
    ...(errcode != null ? { errcode } : {}),
    ...(errtype != null ? { errtype } : {}),
  };
}

const BARE_VALUE = /^[^\s"=\\]+$/;
const WARNING_FIELDS: ReadonlyArray<keyof ProviderErrorWarning> = [
  'provider',
  'endpoint',
  'model',
  'status',
  'errcode',
  'errtype',
];

/**
 * `key=value` pairs in a fixed order, quoting any value with spaces or quotes. The plain console
 * format prints only the message text, so the fields must live there to reach the log store.
 * `errcode` rather than `code`: the deployed redaction masks any `code=` value as an OAuth code.
 */
export function formatProviderErrorFields(fields: ProviderErrorWarning): string {
  return WARNING_FIELDS.flatMap((key) => {
    const value = fields[key];
    if (value == null) {
      return [];
    }
    const text = String(value);
    return [`${key}=${BARE_VALUE.test(text) ? text : JSON.stringify(text)}`];
  }).join(' ');
}
