import { JSX } from 'react/jsx-runtime';
import { FastForward } from 'lucide-react';
import { cn } from '~/utils';

export default function ContinueIcon({ className = '' }: { className?: string }): JSX.Element {
  return <FastForward aria-hidden="true" size={19} className={cn('h-3 w-3', className)} />;
}
