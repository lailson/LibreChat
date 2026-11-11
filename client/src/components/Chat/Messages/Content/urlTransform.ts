import { defaultUrlTransform } from 'react-markdown';

/**
 * react-markdown's default transform, except that a `sandbox:` LINK survives.
 * The default blanks every scheme outside http/https/irc/mailto/xmpp, and a
 * blank `href` under `<base href="/">` navigates to the app root. Kept, the
 * anchor component can resolve it to the attachment or render it as text; it
 * never reaches the DOM as an `href`. Image sources keep the default.
 *
 * Every renderer that uses the markdown `a` component passes this, so a
 * message offers the same link whichever of them renders it.
 */
export function markdownUrlTransform(url: string, key: string): string {
  if (key === 'href' && /^sandbox:/i.test(url)) {
    return url;
  }
  return defaultUrlTransform(url);
}
