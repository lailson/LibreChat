import { markdownUrlTransform } from '../urlTransform';

describe('markdownUrlTransform', () => {
  it('keeps a sandbox: link so the anchor can resolve it', () => {
    expect(markdownUrlTransform('sandbox:/mnt/data/a.pdf', 'href')).toBe('sandbox:/mnt/data/a.pdf');
  });

  it('leaves image sources and every other scheme on the default', () => {
    expect(markdownUrlTransform('sandbox:/mnt/data/a.png', 'src')).toBe('');
    expect(markdownUrlTransform('javascript:alert(1)', 'href')).toBe('');
    expect(markdownUrlTransform('https://example.com/a', 'href')).toBe('https://example.com/a');
  });
});
