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
 * Provider codes are snake_case, kebab-case or dotted lowercase identifiers (or numbers).
 * Anything else may be a word the provider echoed from the request, so it is reported as `other`.
 */
const PROVIDER_CODE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const OTHER_CODE = 'other';
const MAX_LABEL_CHARS = 128;
/** Control, format and line-separator characters: none belongs in a one-line label. */
const NON_LABEL_CHARACTER = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

/** A provider, endpoint or model name as a bounded single line, or `undefined`. */
export function readLogLabel(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_LABEL_CHARS) {
    return undefined;
  }
  if (value.trim() === '' || NON_LABEL_CHARACTER.test(value)) {
    return undefined;
  }
  return value;
}

function readCode(value: unknown): string | undefined {
  if (value == null) {
    return undefined;
  }
  const text = typeof value === 'number' && Number.isInteger(value) ? String(value) : value;
  return typeof text === 'string' && PROVIDER_CODE.test(text) ? text : OTHER_CODE;
}

function readField(error: object, field: string): string | undefined {
  const direct = readProperty(error, field);
  if (direct != null) {
    return readCode(direct);
  }
  return readCode(readProperty(readProperty(error, 'error'), field));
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
