import { sanitizeFilenameSegment } from './filenames';

describe('sanitizeFilenameSegment', () => {
  it('keeps letters of any script and the safe ASCII set', () => {
    expect(sanitizeFilenameSegment('relatório-2026_v1.pdf')).toBe('relatório-2026_v1.pdf');
  });

  it('replaces unsafe ASCII and Unicode with an underscore', () => {
    expect(sanitizeFilenameSegment('relatório final@v1.pdf')).toBe('relatório_final_v1.pdf');
    expect(sanitizeFilenameSegment('a b.txt')).toBe('a_b.txt');
  });

  it('composes to NFC before checking characters', () => {
    expect(sanitizeFilenameSegment('relatório.pdf')).toBe('relatório.pdf');
  });
});
