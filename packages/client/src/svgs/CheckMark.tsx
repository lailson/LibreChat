import { Check } from 'lucide-react';
import { JSX } from 'react/jsx-runtime';
import { cn } from '~/utils';

export default function CheckMark({ className = '' }: { className?: string }): JSX.Element {
  return <Check aria-hidden="true" className={cn('h-4 w-4', className)} />;
}
