/** ASCII characters a stored filename keeps; every other ASCII character becomes `_`. */
const ASCII_FILENAME_SAFE_PATTERN = /^[a-zA-Z0-9._-]$/;
/** Built from a string because this package targets ES5, which rejects a `u` regex literal. */
const UNSAFE_UNICODE_FILENAME_PATTERN = new RegExp(
  '[^\\p{L}\\p{M}\\p{N}\\p{Emoji}\\u200d._-]',
  'gu',
);

/**
 * The character-level form the server stores one filename segment under: letters and digits
 * of any script are kept, unsafe ASCII and Unicode become `_`. Shared so the client can match
 * a name the model wrote (`relatório final.pdf`) to the attachment saved for it.
 */
export function sanitizeFilenameSegment(segment: string): string {
  const asciiSanitized = Array.from(segment.normalize('NFC'), (char) => {
    if (char.charCodeAt(0) > 0x7f) {
      return char;
    }
    return ASCII_FILENAME_SAFE_PATTERN.test(char) ? char : '_';
  }).join('');

  return asciiSanitized.replace(UNSAFE_UNICODE_FILENAME_PATTERN, '_');
}
