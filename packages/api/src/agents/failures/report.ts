import { readProperty, getSafeErrorMetadata } from '../../utils/errors';

/** What a provider failure says about itself, reduced to fields safe to log. */
export interface ProviderErrorReport {
  readonly status?: number;
  readonly code?: string;
  readonly type?: string;
  /** First line of the provider's message, masked and bounded. */
  readonly message?: string;
}

const MAX_MESSAGE_CHARS = 200;
const MAX_MESSAGE_READ = 2000;
/** A provider code is a machine identifier: anything else may be echoed content. */
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,64}$/;

/** Credentials and account identifiers a provider may quote back in its message. */
const MASKS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(bearer|basic)\s+[^\s)]+/gi, '$1 [redacted]'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '[key]'],
  [/\bAIza[A-Za-z0-9_-]{20,}/g, '[key]'],
  [/\borg-[A-Za-z0-9]{6,}/g, '[org]'],
];

function readIdentifier(value: unknown): string | undefined {
  const text = typeof value === 'number' && Number.isInteger(value) ? String(value) : value;
  return typeof text === 'string' && IDENTIFIER.test(text) ? text : undefined;
}

function readField(error: object, field: string): string | undefined {
  const direct = readIdentifier(readProperty(error, field));
  if (direct != null) {
    return direct;
  }
  const body = readProperty(error, 'error');
  return body != null && typeof body === 'object'
    ? readIdentifier(readProperty(body, field))
    : undefined;
}

function maskUrl(match: string): string {
  try {
    const url = new URL(match.replace(/[.,;)]+$/, ''));
    return `${url.protocol}//${url.host}/[redacted]`;
  } catch {
    return '[url]';
  }
}

function maskMessage(raw: string): string | undefined {
  const firstLine = raw.slice(0, MAX_MESSAGE_READ).split(/\r?\n/, 1)[0] ?? '';
  let masked = firstLine.replace(/\b[a-z][a-z0-9+.-]{0,31}:\/\/\S+/gi, maskUrl);
  for (const [pattern, replacement] of MASKS) {
    masked = masked.replace(pattern, replacement);
  }
  const bounded = masked.slice(0, MAX_MESSAGE_CHARS).trim();
  return bounded.length > 0 ? bounded : undefined;
}

/**
 * Status, provider code and type of a model failure, plus — only when the caller allows it — the
 * masked first line of the provider's message. Never reads request bodies, headers or prompts.
 */
export function getProviderErrorReport(
  error: unknown,
  { includeMessage }: { includeMessage: boolean },
): ProviderErrorReport {
  if (error == null || typeof error !== 'object') {
    return {};
  }
  const { status } = getSafeErrorMetadata(error);
  const code = readField(error, 'code');
  const type = readField(error, 'type');
  const rawMessage = includeMessage ? readProperty(error, 'message') : undefined;
  const message = typeof rawMessage === 'string' ? maskMessage(rawMessage) : undefined;
  return {
    ...(status != null ? { status } : {}),
    ...(code != null ? { code } : {}),
    ...(type != null ? { type } : {}),
    ...(message != null ? { message } : {}),
  };
}

/** One provider failure that reached the user, in fields safe to count by in the log store. */
export interface ProviderErrorWarning extends ProviderErrorReport {
  readonly provider?: string;
  readonly endpoint?: string;
  readonly model?: string;
}

const BARE_VALUE = /^[^\s"=\\]+$/;
const WARNING_FIELDS: ReadonlyArray<keyof ProviderErrorWarning> = [
  'provider',
  'endpoint',
  'model',
  'status',
  'code',
  'type',
  'message',
];

/**
 * `key=value` pairs in a fixed order, quoting any value with spaces or quotes. The plain console
 * format prints only the message text, so the fields must live there to reach the log store.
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
