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

/** Provider, endpoint and model names: what model ids are made of, nothing a sentence needs. */
const MODEL_LABEL = /^[A-Za-z0-9._:/@-]{1,128}$/;
/**
 * Shapes the charset lets through that are credentials or people, not names: an e-mail (any `@`
 * followed by a letter), an OpenAI/Stripe-style key, an AWS access key id, a Google API key, or a
 * long unbroken token. A Vertex model version (`claude-3-5-sonnet@20240620`) has digits after `@`.
 */
const SECRET_OR_PERSON = [
  /@[A-Za-z]/,
  /^(?:sk|pk|rk)[-_]/,
  /^AKIA[0-9A-Z]{16}$/,
  /^AIza[0-9A-Za-z_-]{20,}$/,
  /[A-Za-z0-9]{32,}/,
];

/**
 * A provider, endpoint or model name, `other` when the value has any other shape, or
 * `undefined` when there is none. Model names come from the endpoint's configured list
 * (`validateAgentModel`), endpoint names from `librechat.yaml`; this guards the log anyway.
 */
export function readModelLabel(value: unknown): string | undefined {
  if (value == null) {
    return undefined;
  }
  if (typeof value !== 'string' || !MODEL_LABEL.test(value)) {
    return OTHER_CODE;
  }
  return SECRET_OR_PERSON.some((pattern) => pattern.test(value)) ? OTHER_CODE : value;
}

/** Endpoint names may hold single spaces (`Anthropic Direto`); otherwise as model names. */
const ENDPOINT_LABEL = /^[A-Za-z0-9._:/@-]+(?: [A-Za-z0-9._:/@-]+)*$/;
const MAX_LABEL_CHARS = 128;

/**
 * An endpoint name, `other` when it has any other shape, or `undefined` when there is none.
 * Endpoint names come from `librechat.yaml` (`endpoints.custom[].name`), not from users.
 */
export function readEndpointLabel(value: unknown): string | undefined {
  if (value == null) {
    return undefined;
  }
  if (typeof value !== 'string' || value.length > MAX_LABEL_CHARS || !ENDPOINT_LABEL.test(value)) {
    return OTHER_CODE;
  }
  return SECRET_OR_PERSON.some((pattern) => pattern.test(value)) ? OTHER_CODE : value;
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
