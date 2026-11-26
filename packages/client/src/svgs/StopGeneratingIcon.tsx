import { Square } from 'lucide-react';
import { JSX } from 'react/jsx-runtime';
import { cn } from '~/utils';

export default function StopGeneratingIcon({
  className = '',
}: {
  className?: string;
}): JSX.Element {
  return (
    <Square
      aria-hidden="true"
      size="1em"
      strokeWidth={2.5}
      className={cn('h-3 w-3 text-text-secondary', className)}
    />
  );
}
