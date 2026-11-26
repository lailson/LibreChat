import { JSX } from 'react/jsx-runtime';
import { Blocks as BlocksGlyph } from 'lucide-react';

export default function Blocks({ className = '' }: { className?: string }): JSX.Element {
  return <BlocksGlyph aria-hidden="true" className={className} />;
}
