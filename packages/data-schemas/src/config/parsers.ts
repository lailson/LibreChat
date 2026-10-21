import { klona } from 'klona';
import winston from 'winston';
import type { TraverseContext } from '../utils/object-traverse';
import { appendLogContext } from './requestLogContext';
import { SYSTEM_TENANT_ID } from './tenantContext';
import traverse from '../utils/object-traverse';

const SPLAT_SYMBOL = Symbol.for('splat');
const MESSAGE_SYMBOL = Symbol.for('message');
const CONSOLE_JSON_STRING_LENGTH: number =
  parseInt(process.env.CONSOLE_JSON_STRING_LENGTH || '', 10) || 255;
const DEBUG_MESSAGE_LENGTH: number = parseInt(process.env.DEBUG_MESSAGE_LENGTH || '', 10) || 150;
const REDACTED_VALUE = '[REDACTED]';
const REDACTION_TRUNCATED_KEY = '__redaction_truncated__';
const MAX_REDACTION_DEPTH = 8;
const MAX_REDACTION_ENTRIES = 50;
const DEFAULT_REDACTION_STRING_LENGTH = 8192;
const MAX_REDACTION_STRING_LENGTH = Math.max(
  CONSOLE_JSON_STRING_LENGTH,
  DEFAULT_REDACTION_STRING_LENGTH,
);
const MAX_REDACTION_BUFFER_BYTES = MAX_REDACTION_STRING_LENGTH;

const HEAVY_ERROR_KEYS = new Set<string>([
  'httpsAgent',
  'httpAgent',
  'agent',
  'socket',
  'sockets',
  '_httpMessage',
  '_httpAgent',
  'parser',
  '_tlsOptions',
  '_handle',
  'ssl',
]);
const AXIOS_ONLY_HEAVY_KEYS = new Set<string>(['config', 'request']);
const MAX_STRIP_DEPTH = 6;
const PRESERVED_ERROR_PROPS = ['message', 'stack', 'name', 'code'] as const;

const sensitiveKeys: RegExp[] = [
  /\b(sk-)[a-zA-Z0-9_-]+/g, // OpenAI API key pattern
  /\b(Bearer )[^\s"']+/g, // Header: Bearer token pattern
  /\b(api-key:? )[^\s"']+/gi, // Header: API key pattern
  /\b(api_key=)[^\s"'&]+/gi, // URL query param: API key pattern
  /\b(key=)[^\s"'&]+/g, // URL query param: sensitive key pattern
  /(\b(?:access_token|assertion|backup_?code|client_assertion|client_secret|code|code_verifier|credential|id_token|otpauth_?url|(?:pending_?)?totp_?secret|refresh_token|secret|sig|signature|x-amz-security-token|x-amz-signature|x-goog-signature)\b"?\s*:\s*")(?:\\.|[^"\\])*/gi,
  /\b((?:access_token|assertion|client_assertion|client_secret|code|code_verifier|credential|id_token|otpauth_?url|(?:pending_?)?totp_?secret|refresh_token|secret|sig|signature|x-amz-security-token|x-amz-signature|x-goog-signature)=)[^\s"'&]+/gi,
  /((?:\b|%[0-9a-f]{2})secret%3D)[^\s"'&%]+/gi, // URL-encoded otpauth URL inside another URL
  /(\b(?:pending_?)?backup_?codes(?:_?hash)?"?\s*:\s*\[)[^\]]*/gi, // JSON: backup code arrays
  /(\b)eyJ[a-zA-Z0-9_-]{5,}\.[a-zA-Z0-9_-]{5,}\.[a-zA-Z0-9_-]+/g,
  /\b((?:Proxy-)?Authorization:\s*)[^\r\n]+/gi,
  /\b((?:Cookie|Set-Cookie):\s*)[^\r\n]+/gi,
  /([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]*:[^/\s@]+(?=@)/gi,
];

const sensitiveMetadataKey =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|secret|(?:pending[-_]?)?totp[-_]?secret|otpauth[-_]?url|password|confirm[-_]?password|(?:pending[-_]?)?backup[-_]?codes?(?:[-_]?hash)?|assertion|client[-_]?assertion|client[-_]?secret|code[-_]?verifier|credential|signature|connection[-_]?string)$/i;
const errorStringProperties = new Set(['name', 'message', 'stack']);

/**
 * Redacts sensitive information from a console message and trims it to a specified length if provided.
 * @param str - The console message to be redacted.
 * @param trimLength - The optional length at which to trim the redacted message.
 * @returns The redacted and optionally trimmed console message.
 */
function redactMessage(str: string, trimLength?: number): string {
  if (!str) {
    return '';
  }

  const redacted = sensitiveKeys.reduce(
    (currentMessage, pattern) => currentMessage.replace(pattern, '$1[REDACTED]'),
    str,
  );

  if (trimLength !== undefined && redacted.length > trimLength) {
    return `${redacted.substring(0, trimLength)}...`;
  }

  return redacted;
}

function redactLogString(str: string): string {
  if (str.length <= MAX_REDACTION_STRING_LENGTH) {
    return redactMessage(str);
  }

  const redacted = redactMessage(str.substring(0, MAX_REDACTION_STRING_LENGTH));
  return `${redacted}... [truncated ${str.length - MAX_REDACTION_STRING_LENGTH} chars]`;
}

function isPlainRecord(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isSensitiveMetadataKey(key: string): boolean {
  return sensitiveMetadataKey.test(key);
}

function redactRecordValue(
  key: string,
  value: unknown,
  seen: WeakMap<object, unknown>,
  depth: number,
): unknown {
  return isSensitiveMetadataKey(key) ? REDACTED_VALUE : redactLogValue(value, seen, depth);
}

function defineRedactedErrorProperty(
  error: Error & Record<string, unknown>,
  key: 'name' | 'message' | 'stack',
  value: string | undefined,
): void {
  if (value === undefined) {
    return;
  }

  Object.defineProperty(error, key, {
    value: redactLogString(value),
    writable: true,
    enumerable: false,
    configurable: true,
  });
}

function defineRedactedDescriptor(
  target: Error & Record<string, unknown>,
  key: string | symbol,
  descriptor: PropertyDescriptor,
  seen: WeakMap<object, unknown>,
  depth: number,
): void {
  if (!('value' in descriptor)) {
    Object.defineProperty(target, key, descriptor);
    return;
  }

  Object.defineProperty(target, key, {
    ...descriptor,
    value:
      typeof key === 'string'
        ? redactRecordValue(key, descriptor.value, seen, depth)
        : redactLogValue(descriptor.value, seen, depth),
  });
}

function redactErrorValue(error: Error, seen: WeakMap<object, unknown>, depth: number): Error {
  const redacted = Object.create(Object.getPrototypeOf(error)) as Error & Record<string, unknown>;
  seen.set(error, redacted);

  defineRedactedErrorProperty(redacted, 'name', error.name);
  defineRedactedErrorProperty(redacted, 'message', error.message);
  defineRedactedErrorProperty(redacted, 'stack', error.stack);

  Reflect.ownKeys(error).forEach((key) => {
    if (typeof key === 'string' && errorStringProperties.has(key)) {
      return;
    }
    const descriptor = Object.getOwnPropertyDescriptor(error, key);
    if (descriptor === undefined) {
      return;
    }
    defineRedactedDescriptor(redacted, key, descriptor, seen, depth + 1);
  });
  return redacted;
}

function isBufferValue(value: object): value is Buffer {
  return typeof Buffer !== 'undefined' && Buffer.isBuffer(value);
}

function getJsonValue(value: object): unknown {
  const toJSON = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJSON !== 'function') {
    return undefined;
  }

  try {
    const jsonValue = toJSON.call(value);
    return jsonValue === value ? undefined : jsonValue;
  } catch {
    return undefined;
  }
}

function getCustomStringValue(value: object): string | undefined {
  const toString = (value as { toString?: unknown }).toString;
  if (typeof toString !== 'function' || toString === Object.prototype.toString) {
    return undefined;
  }

  try {
    const stringValue = toString.call(value);
    return typeof stringValue === 'string' ? stringValue : undefined;
  } catch {
    return undefined;
  }
}

function redactMapValue(
  value: Map<unknown, unknown>,
  seen: WeakMap<object, unknown>,
  depth: number,
): Map<unknown, unknown> {
  const redacted = new Map<unknown, unknown>();
  seen.set(value, redacted);
  let count = 0;
  for (const [mapKey, mapValue] of value) {
    if (count >= MAX_REDACTION_ENTRIES) {
      redacted.set(REDACTION_TRUNCATED_KEY, 'Additional map entries omitted');
      break;
    }
    redacted.set(
      mapKey,
      typeof mapKey === 'string'
        ? redactRecordValue(mapKey, mapValue, seen, depth + 1)
        : redactLogValue(mapValue, seen, depth + 1),
    );
    count += 1;
  }
  return redacted;
}

function redactSetValue(
  value: Set<unknown>,
  seen: WeakMap<object, unknown>,
  depth: number,
): Set<unknown> {
  const redacted = new Set<unknown>();
  seen.set(value, redacted);
  let count = 0;
  for (const setValue of value) {
    if (count >= MAX_REDACTION_ENTRIES) {
      redacted.add('Additional set values omitted');
      break;
    }
    redacted.add(redactLogValue(setValue, seen, depth + 1));
    count += 1;
  }
  return redacted;
}

function redactObjectEntries(
  value: object,
  seen: WeakMap<object, unknown>,
  depth: number,
): Record<string, unknown> | undefined {
  const record = value as Record<string, unknown>;
  let redacted: Record<string, unknown> | undefined;
  let count = 0;

  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) {
      continue;
    }
    if (redacted === undefined) {
      redacted = {};
      seen.set(value, redacted);
    }
    if (count >= MAX_REDACTION_ENTRIES) {
      redacted[REDACTION_TRUNCATED_KEY] = 'Additional object properties omitted';
      break;
    }
    redacted[key] = redactRecordValue(key, record[key], seen, depth + 1);
    count += 1;
  }

  return redacted;
}

function redactNonPlainValue(
  value: object,
  seen: WeakMap<object, unknown>,
  depth: number,
): unknown {
  if (isBufferValue(value)) {
    return value.length > MAX_REDACTION_BUFFER_BYTES
      ? `[REDACTED Buffer ${value.length} bytes]`
      : redactLogString(value.toString('utf8'));
  }

  if (value instanceof URL || value instanceof URLSearchParams) {
    return redactLogString(value.toString());
  }

  if (value instanceof Map) {
    return redactMapValue(value, seen, depth);
  }

  if (value instanceof Set) {
    return redactSetValue(value, seen, depth);
  }

  const jsonValue = getJsonValue(value);
  if (jsonValue !== undefined) {
    return redactLogValue(jsonValue, seen, depth + 1);
  }

  const redactedEntries = redactObjectEntries(value, seen, depth);
  if (redactedEntries !== undefined) {
    return redactedEntries;
  }

  const stringValue = getCustomStringValue(value);
  return stringValue !== undefined ? redactLogString(stringValue) : value;
}

function redactLogValue(value: unknown, seen = new WeakMap<object, unknown>(), depth = 0): unknown {
  if (typeof value === 'string') {
    return redactLogString(value);
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  const cached = seen.get(value);
  if (cached !== undefined) {
    return cached;
  }

  if (depth >= MAX_REDACTION_DEPTH) {
    return REDACTED_VALUE;
  }

  if (Array.isArray(value)) {
    const redacted: unknown[] = [];
    seen.set(value, redacted);
    const length = Math.min(value.length, MAX_REDACTION_ENTRIES);
    for (let index = 0; index < length; index++) {
      redacted.push(redactLogValue(value[index], seen, depth + 1));
    }
    if (value.length > MAX_REDACTION_ENTRIES) {
      redacted.push('Additional array values omitted');
    }
    return redacted;
  }

  if (value instanceof Error) {
    return redactErrorValue(value, seen, depth);
  }

  if (!isPlainRecord(value)) {
    return redactNonPlainValue(value, seen, depth);
  }

  return redactObjectEntries(value, seen, depth) ?? {};
}

/** Keys winston sets on `info` itself; never dropped by the entry bound. */
const WINSTON_INFO_KEYS = new Set(['stack', 'cause']);

function hasOwnKey(value: unknown, key: string): value is Record<string, unknown> {
  return (
    value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, key)
  );
}

/**
 * Winston copies the first metadata argument onto `info` before any format runs, and a record
 * logged as a single object arrives there whole; `format.splat()` only overwrites the keys the
 * bounded splat copy kept. A key still holding the metadata's own value takes the redacted copy's
 * value, or goes where the copy dropped it. Every other key gets redacted under the entry bound.
 * Transports hand formats a shallow copy of `info`, so the caller's object is left intact.
 */
function redactInfoMetadata(
  info: Record<string | symbol, unknown>,
  meta: unknown,
  redactedMeta: unknown,
  seen: WeakMap<object, unknown>,
): void {
  let count = 0;
  for (const key of Object.keys(info)) {
    if (key === 'level' || key === 'message') {
      continue;
    }
    if (hasOwnKey(meta, key) && meta[key] === info[key]) {
      if (hasOwnKey(redactedMeta, key)) {
        info[key] = redactedMeta[key];
        continue;
      }
      if (WINSTON_INFO_KEYS.has(key)) {
        info[key] = redactRecordValue(key, info[key], seen, 1);
        continue;
      }
      delete info[key];
      if (hasOwnKey(redactedMeta, REDACTION_TRUNCATED_KEY)) {
        info[REDACTION_TRUNCATED_KEY] = redactedMeta[REDACTION_TRUNCATED_KEY];
      }
      continue;
    }
    if (count >= MAX_REDACTION_ENTRIES && !WINSTON_INFO_KEYS.has(key)) {
      delete info[key];
      info[REDACTION_TRUNCATED_KEY] = 'Additional object properties omitted';
      continue;
    }
    info[key] = redactRecordValue(key, info[key], seen, 1);
    count += 1;
  }
}

const FORMAT_TOKEN = /%[scdjifoO%]/g;
const HAS_FORMAT_TOKEN = /%[scdjifoO]/;
const previewSplat = winston.format.splat();

function requiresArgumentMask(str: string): boolean {
  // Normalization may have removed the pattern already. A truncated analysis cannot prove
  // the suffix harmless either: both cases conservatively mask every argument.
  if (str.length > MAX_REDACTION_STRING_LENGTH || str.includes('[REDACTED')) {
    return true;
  }
  return sensitiveKeys.some((pattern) => {
    pattern.lastIndex = 0;
    const found = pattern.test(str);
    pattern.lastIndex = 0;
    return found;
  });
}

/**
 * Uses the same interpolation as the real formatter, on a separate record and array. Arguments
 * are already bounded/redacted copies: this also covers objects serialized by %j/%o and Buffer
 * values normalized to text. The real record and its splat stay untouched by this preview.
 */
function interpolateArguments(message: string, splat: unknown[], level: string): string {
  // The real pipeline expands Error.message/stack before splat for warn/error. Preview that
  // same representation, or %j would see {} here and miss redacted text printed later.
  // A single tokenless metadata argument already had its message appended by Winston.
  // With tokens or additional metadata, normalization can still expose a later message.
  const candidate = { level, message, [SPLAT_SYMBOL]: [...splat] };
  const strip =
    splat.length > 1 || message.match(FORMAT_TOKEN) ? stripHeavyErrorFields() : undefined;
  const prepared = strip ? strip.transform(candidate, strip.options) : candidate;
  if (typeof prepared !== 'object') {
    return REDACTED_VALUE;
  }
  const preview = previewSplat.transform(prepared, previewSplat.options);
  // Metadata can replace message with an object. Its text is not modeled by this string
  // preview, so do not treat the original template as proof that the final message is safe.
  if (typeof preview !== 'object' || typeof preview.message !== 'string') {
    return REDACTED_VALUE;
  }
  let text = preview.message;
  // debugTraverse also prints primitive arguments after the message, even without format tokens.
  for (const value of splat) {
    if (text.length >= MAX_REDACTION_STRING_LENGTH) break;
    if (typeof value === 'string' || typeof value === 'number') text += ` ${value}`;
  }
  return text;
}

/**
 * Redacts a message that `format.splat()` will interpolate. The patterns run before the
 * interpolation, so a pattern whose value is a token (`secret=%s`) would eat the token and leave
 * its argument to be spread onto `info` as metadata. Each token is swapped for a per-call probe;
 * an argument whose probe the patterns consumed is dropped with its token, since the redacted
 * text already reads `[REDACTED]` where it would have gone. With `maskArguments`, every argument's
 * token becomes `%s`, so its `[REDACTED]` replacement prints as text, including objects and errors.
 */
function redactSplatMessage(message: string, splat: unknown[], maskArguments: boolean): string {
  const nonce = Math.random().toString(36).slice(2);
  const probe = new RegExp(`LOGSPLAT${nonce}P(\\d+)X`, 'g');
  const tokens: string[] = [];
  const probed = message.replace(FORMAT_TOKEN, (token) => {
    if (token === '%%') {
      return token;
    }
    tokens.push(token);
    return `LOGSPLAT${nonce}P${tokens.length - 1}X`;
  });
  /* Probes lengthen the text; truncate by the message's own length, not the probed one. */
  const redacted =
    message.length <= MAX_REDACTION_STRING_LENGTH ? redactMessage(probed) : redactLogString(probed);
  const kept = new Set<number>();
  const restored = redacted.replace(probe, (_probe, index: string) => {
    const position = Number(index);
    kept.add(position);
    if (maskArguments && position < splat.length) {
      return '%s';
    }
    return tokens[position] ?? '';
  });
  for (let position = Math.min(tokens.length, splat.length) - 1; position >= 0; position--) {
    if (!kept.has(position)) {
      splat.splice(position, 1);
    }
  }
  return restored;
}

/**
 * Redacts sensitive information from log messages at every level.
 * A message that matches a sensitive pattern, alone or after interpolation, masks
 * every argument instead of guessing which one is the secret: an interpolated one prints
 * `[REDACTED]`, one past the tokens (printed after the message, spread onto `info` by
 * `format.splat()`) is dropped.
 * Note: Intentionally mutates the object.
 * @param info - The log information object.
 * @returns The modified log information object.
 */
const redactFormat: winston.Logform.FormatWrap = winston.format(
  (info: winston.Logform.TransformableInfo) => {
    const infoRecord = info as Record<string | symbol, unknown>;
    const seen = new WeakMap<object, unknown>();

    const symbolValue = infoRecord[MESSAGE_SYMBOL];
    if (symbolValue !== undefined) {
      infoRecord[MESSAGE_SYMBOL] = redactLogValue(symbolValue, seen);
    }

    const splat = infoRecord[SPLAT_SYMBOL];
    if (splat !== undefined) {
      infoRecord[SPLAT_SYMBOL] = redactLogValue(splat, seen);
    }

    const redactedSplat = infoRecord[SPLAT_SYMBOL];
    redactInfoMetadata(
      infoRecord,
      Array.isArray(splat) ? splat[0] : undefined,
      Array.isArray(redactedSplat) ? redactedSplat[0] : undefined,
      seen,
    );

    const originalMessage = info.message;
    if (
      typeof originalMessage !== 'string' ||
      !Array.isArray(splat) ||
      !Array.isArray(redactedSplat)
    ) {
      if (originalMessage !== undefined) {
        info.message = redactLogValue(originalMessage, seen);
      }
      return info;
    }
    let message = originalMessage;

    const maskArguments =
      requiresArgumentMask(message) ||
      requiresArgumentMask(interpolateArguments(message, redactedSplat, info.level));
    if (maskArguments) {
      // Winston already copied the first metadata argument onto info, including non-enumerable
      // Error.stack/cause. Mask those copies too, keeping their keys and the caller's object intact.
      const meta = splat[0];
      const metaObject = meta !== null && typeof meta === 'object' ? meta : undefined;
      for (const key of Object.keys(infoRecord)) {
        if (
          key !== 'level' &&
          key !== 'message' &&
          (hasOwnKey(meta, key) || (WINSTON_INFO_KEYS.has(key) && metaObject && key in metaObject))
        ) {
          infoRecord[key] = REDACTED_VALUE;
        }
      }
      // Without format tokens, Winston also appends meta.message to the original message. It is
      // an argument value, not trusted context; remove that copy before applying the text patterns.
      // The appended value can itself contain %s/%%, so tokens in info.message cannot identify it.
      if (metaObject && 'message' in metaObject && metaObject.message) {
        const suffix =
          typeof metaObject.message === 'string' ? ` ${metaObject.message}` : undefined;
        message =
          suffix && message.endsWith(suffix)
            ? `${message.slice(0, -suffix.length)} ${REDACTED_VALUE}`
            : REDACTED_VALUE;
      }
      if (symbolValue !== undefined) {
        infoRecord[MESSAGE_SYMBOL] = REDACTED_VALUE;
      }
    }
    const redactedMessage = HAS_FORMAT_TOKEN.test(message)
      ? redactSplatMessage(message, redactedSplat, maskArguments)
      : redactLogString(message);
    info.message = redactedMessage;
    if (!maskArguments) {
      return info;
    }

    const interpolated = (redactedMessage.match(FORMAT_TOKEN) ?? []).filter(
      (token) => token !== '%%',
    ).length;
    for (let index = redactedSplat.length - 1; index >= 0; index--) {
      if (index < interpolated) {
        redactedSplat[index] = REDACTED_VALUE;
      } else {
        redactedSplat.splice(index, 1);
      }
    }
    return info;
  },
);

/**
 * Redacts the message again after `format.splat()` interpolated it: a secret can be assembled
 * from arguments that are harmless one by one (`'%s=%s', 'client_secret', value`).
 * Each argument was already bounded by `redactFormat`, so the text is not truncated here.
 */
const redactInterpolatedFormat: winston.Logform.FormatWrap = winston.format(
  (info: winston.Logform.TransformableInfo) => {
    if (typeof info.message === 'string') {
      info.message = redactMessage(info.message);
    }
    return info;
  },
);

/**
 * Truncates long strings, especially base64 image data, within log messages.
 *
 * @param value - The value to be inspected and potentially truncated.
 * @param length - The length at which to truncate the value. Default: 100.
 * @returns The truncated or original value.
 */
const truncateLongStrings = (value: unknown, length = 100): unknown => {
  if (typeof value === 'string') {
    return value.length > length ? value.substring(0, length) + '... [truncated]' : value;
  }

  return value;
};

/**
 * An array mapping function that truncates long strings (objects converted to JSON strings).
 * @param item - The item to be condensed.
 * @returns The condensed item.
 */
const condenseArray = (item: unknown): string | unknown => {
  if (typeof item === 'string') {
    return truncateLongStrings(JSON.stringify(item));
  } else if (typeof item === 'object') {
    return truncateLongStrings(JSON.stringify(item));
  }
  return item;
};

/**
 * Formats log messages for debugging purposes.
 * - Truncates long strings within log messages.
 * - Condenses arrays by truncating long strings and objects as strings within array items.
 * - Message redaction is applied by redactFormat before this formatter.
 * - Converts log information object to a formatted string.
 *
 * @param options - The options for formatting log messages.
 * @returns The formatted log message.
 */
const debugTraverse: winston.Logform.Format = winston.format.printf(
  ({ level, message, timestamp, ...metadata }: Record<string, unknown>) => {
    if (!message) {
      return `${timestamp} ${level}`;
    }

    // Type-safe version of the CJS logic: !message?.trim || typeof message !== 'string'
    if (typeof message !== 'string' || !message.trim) {
      return `${timestamp} ${level}: ${JSON.stringify(message)}`;
    }

    const msgParts: string[] = [
      `${timestamp} ${level}: ${truncateLongStrings(message.trim(), DEBUG_MESSAGE_LENGTH)}`,
    ];

    try {
      if (level !== 'debug') {
        return appendLogContext(msgParts[0], metadata);
      }

      if (!metadata) {
        return msgParts[0];
      }

      // Type-safe access to SPLAT_SYMBOL using bracket notation
      const metadataRecord = metadata as Record<string | symbol, unknown>;
      const splatArray = metadataRecord[SPLAT_SYMBOL];
      const debugValue = Array.isArray(splatArray) ? splatArray[0] : undefined;

      if (!debugValue) {
        return appendLogContext(msgParts[0], metadata);
      }

      if (debugValue && Array.isArray(debugValue)) {
        msgParts.push(`\n${JSON.stringify(debugValue.map(condenseArray))}`);
        return appendLogContext(msgParts.join(''), metadata);
      }

      if (typeof debugValue !== 'object') {
        msgParts.push(` ${debugValue}`);
        return appendLogContext(msgParts.join(''), metadata);
      }

      msgParts.push('\n{');

      const copy = klona(metadata);
      if (copy.tenantId === SYSTEM_TENANT_ID) {
        delete copy.tenantId;
      }
      try {
        const traversal = traverse(copy);
        traversal.forEach(function (this: TraverseContext, value: unknown) {
          if (typeof this?.key === 'symbol') {
            return;
          }

          let _parentKey = '';
          const parent = this.parent;

          if (typeof parent?.key !== 'symbol' && parent?.key !== undefined) {
            _parentKey = String(parent.key);
          }

          const parentKey = `${parent && parent.notRoot ? _parentKey + '.' : ''}`;
          const tabs = `${parent && parent.notRoot ? '    ' : '  '}`;
          const currentKey = this?.key ?? 'unknown';

          if (this.isLeaf && typeof value === 'string') {
            const truncatedText = truncateLongStrings(value);
            msgParts.push(`\n${tabs}${parentKey}${currentKey}: ${JSON.stringify(truncatedText)},`);
          } else if (this.notLeaf && Array.isArray(value) && value.length > 0) {
            const currentMessage = `\n${tabs}// ${value.length} ${String(currentKey).replace(/s$/, '')}(s)`;
            this.update(currentMessage);
            msgParts.push(currentMessage);
            const stringifiedArray = value.map(condenseArray);
            msgParts.push(`\n${tabs}${parentKey}${currentKey}: [${stringifiedArray}],`);
          } else if (this.isLeaf && typeof value === 'function') {
            msgParts.push(`\n${tabs}${parentKey}${currentKey}: function,`);
          } else if (this.isLeaf) {
            msgParts.push(`\n${tabs}${parentKey}${currentKey}: ${value},`);
          }
        });
      } catch (e: unknown) {
        const errorMessage = e instanceof Error ? e.message : 'Unknown error';
        msgParts.push(`\n[LOGGER TRAVERSAL ERROR] ${errorMessage}`);
      }

      msgParts.push('\n}');
      return msgParts.join('');
    } catch (e: unknown) {
      const errorMessage = e instanceof Error ? e.message : 'Unknown error';
      msgParts.push(`\n[LOGGER PARSING ERROR] ${errorMessage}`);
      return msgParts.join('');
    }
  },
);

const isErrorLike = (value: object): boolean => {
  if (value instanceof Error) {
    return true;
  }
  const record = value as Record<string, unknown>;
  if (record.isAxiosError === true) {
    return true;
  }
  if (typeof record.stack === 'string') {
    return true;
  }
  return typeof record.name === 'string' && record.name.endsWith('Error');
};

const compactRequestInfo = (config: unknown): { method?: unknown; url?: unknown } | undefined => {
  if (config == null || typeof config !== 'object') {
    return undefined;
  }
  const { method, url } = config as Record<string, unknown>;
  if (method === undefined && url === undefined) {
    return undefined;
  }
  return { method, url };
};

const compactResponse = (response: unknown): Record<string, unknown> | undefined => {
  if (response == null || typeof response !== 'object') {
    return undefined;
  }
  const { status, statusText, headers, data } = response as Record<string, unknown>;
  return { status, statusText, headers, data };
};

const sanitizeErrorNode = (node: Record<string, unknown>): Record<string, unknown> => {
  const sanitized: Record<string, unknown> = {};
  const nodeIsAxios = node.isAxiosError === true;

  for (const key of Object.keys(node)) {
    if (HEAVY_ERROR_KEYS.has(key) || (nodeIsAxios && AXIOS_ONLY_HEAVY_KEYS.has(key))) {
      continue;
    }
    if (nodeIsAxios && key === 'response') {
      const response = compactResponse(node.response);
      if (response !== undefined) {
        sanitized.response = response;
      }
      continue;
    }
    sanitized[key] = node[key];
  }

  if (nodeIsAxios) {
    const requestInfo = compactRequestInfo(node.config);
    if (requestInfo !== undefined) {
      sanitized.requestInfo = requestInfo;
    }
  }

  for (const key of PRESERVED_ERROR_PROPS) {
    const value = (node as Record<string, unknown>)[key];
    if (value !== undefined) {
      sanitized[key] = value;
    }
  }

  return sanitized;
};

const stripHeavy = (value: unknown, depth: number, seen: WeakSet<object>): unknown => {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (depth > MAX_STRIP_DEPTH) {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  // Ancestor-path tracking (added on entry, removed on exit) so genuinely cyclic
  // references are caught without collapsing benign objects shared between siblings.
  seen.add(value);

  let result: unknown;
  if (Array.isArray(value)) {
    result = value.map((item) => stripHeavy(item, depth + 1, seen));
  } else if (isErrorLike(value)) {
    const working = sanitizeErrorNode(value as Record<string, unknown>);
    for (const key of Object.keys(working)) {
      working[key] = stripHeavy(working[key], depth + 1, seen);
    }
    result = working;
  } else if (Object.isFrozen(value)) {
    result = value;
  } else {
    const working = { ...(value as Record<string, unknown>) };
    for (const key of Object.keys(working)) {
      working[key] = stripHeavy(working[key], depth + 1, seen);
    }
    result = working;
  }

  seen.delete(value);
  return result;
};

/**
 * Strips heavy, non-serializable fields (e.g. AxiosError `config`/`httpsAgent`,
 * sockets, TLS internals) from error-like log nodes before serialization, while
 * preserving a compact `requestInfo`, a compact `response`, and the error's
 * message/stack/name/code. Operates on copies and never mutates caller-owned objects.
 */
const stripHeavyErrorFields: winston.Logform.FormatWrap = winston.format(
  (info: winston.Logform.TransformableInfo) => {
    if (info.level !== 'error' && info.level !== 'warn') {
      return info;
    }
    try {
      const seen = new WeakSet<object>();
      // Winston merges a logged error's enumerable props (config/httpsAgent/...) onto
      // the top-level info object when the message has no format token, so the info
      // node itself must be sanitized as an error-like node, not just its values.
      const base = isErrorLike(info)
        ? sanitizeErrorNode(info as unknown as Record<string, unknown>)
        : { ...(info as Record<string, unknown>) };
      const result = base as Record<string | symbol, unknown>;

      for (const key of Object.keys(result)) {
        result[key] = stripHeavy(result[key], 0, seen);
      }

      // sanitizeErrorNode rebuilds from enumerable string keys only; re-attach the
      // reserved winston symbols (LEVEL/MESSAGE) that downstream transports read.
      for (const sym of Object.getOwnPropertySymbols(info)) {
        result[sym] = (info as Record<string | symbol, unknown>)[sym];
      }

      const splat = (info as Record<string | symbol, unknown>)[SPLAT_SYMBOL];
      if (Array.isArray(splat)) {
        result[SPLAT_SYMBOL] = splat.map((item) => stripHeavy(item, 0, seen));
      }

      return result as winston.Logform.TransformableInfo;
    } catch {
      return info;
    }
  },
);

/**
 * Truncates long string values in JSON log objects.
 * Prevents outputting extremely long values (e.g., base64, blobs).
 */
const jsonTruncateFormat: winston.Logform.FormatWrap = winston.format(
  (info: winston.Logform.TransformableInfo) => {
    const truncateLongStrings = (str: string, maxLength: number): string =>
      str.length > maxLength ? str.substring(0, maxLength) + '...' : str;

    const seen = new WeakSet<object>();

    const truncateObject = (obj: unknown): unknown => {
      if (typeof obj !== 'object' || obj === null) {
        return obj;
      }

      // Handle circular references - now with proper object type
      if (seen.has(obj)) {
        return '[Circular]';
      }
      seen.add(obj);

      if (Array.isArray(obj)) {
        return obj.map((item) => truncateObject(item));
      }

      // We know this is an object at this point
      const objectRecord = obj as Record<string, unknown>;
      const newObj: Record<string, unknown> = {};
      Object.entries(objectRecord).forEach(([key, value]) => {
        if (typeof value === 'string') {
          newObj[key] = truncateLongStrings(value, CONSOLE_JSON_STRING_LENGTH);
        } else {
          newObj[key] = truncateObject(value);
        }
      });
      return newObj;
    };

    return truncateObject(info) as winston.Logform.TransformableInfo;
  },
);

export {
  redactFormat,
  redactInterpolatedFormat,
  redactMessage,
  debugTraverse,
  jsonTruncateFormat,
  stripHeavyErrorFields,
};
