import type React from 'react';

/** Single-color brand SVGs painted through currentColor so they inherit text
 * color like inline icons. Multicolor logos are excluded — they stay <img>. */
const MONOCHROME_ICON_FILES = new Set([
  'xai.svg',
  'openai.svg',
  'digitalocean.svg',
  'moonshot.svg',
]);

export const resolveAssetURL = (iconURL: string): string =>
  iconURL.startsWith('assets/') ? `/${iconURL}` : iconURL;

export const isMonochromeIconAsset = (iconURL?: string | null): boolean => {
  if (!iconURL) {
    return false;
  }
  const file = iconURL.split('?')[0].split('/').pop() ?? '';
  return MONOCHROME_ICON_FILES.has(file);
};

export const monochromeMaskStyle = (resolvedURL: string): React.CSSProperties => ({
  display: 'inline-block',
  backgroundColor: 'currentColor',
  WebkitMaskImage: `url(${resolvedURL})`,
  maskImage: `url(${resolvedURL})`,
  WebkitMaskRepeat: 'no-repeat',
  maskRepeat: 'no-repeat',
  WebkitMaskPosition: 'center',
  maskPosition: 'center',
  WebkitMaskSize: 'contain',
  maskSize: 'contain',
});
