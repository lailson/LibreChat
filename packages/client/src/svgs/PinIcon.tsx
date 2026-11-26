import { JSX } from 'react/jsx-runtime';
import { Pin, PinOff } from 'lucide-react';

/** `unpin` draws the action the click performs: a pinned item offers PinOff. */
export default function PinIcon({ unpin = false }: { unpin?: boolean }): JSX.Element {
  const Glyph = unpin ? PinOff : Pin;
  return <Glyph aria-hidden="true" className="icon-sm" />;
}
