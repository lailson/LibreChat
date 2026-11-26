import { X } from 'lucide-react';
import { JSX } from 'react/jsx-runtime';
import { cn } from '~/utils/';

export default function CrossIcon({
  className = '',
}: {
  className?: string | undefined;
}): JSX.Element {
  return <X aria-hidden="true" size="1em" className={cn(className, 'h-4 w-4')} />;
}
