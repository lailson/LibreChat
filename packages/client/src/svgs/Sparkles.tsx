import { JSX } from 'react/jsx-runtime';
import { Sparkles as SparklesGlyph } from 'lucide-react';
import { cn } from '~/utils';

export default function Sparkles({
  className = '',
  size = 24,
}: {
  className?: string | undefined;
  size?: number | undefined;
}): JSX.Element {
  return (
    <SparklesGlyph aria-hidden="true" size={size} className={cn('icon-md shrink-0', className)} />
  );
}
