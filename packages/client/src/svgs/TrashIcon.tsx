import { Trash2 } from 'lucide-react';
import type { JSX } from 'react/jsx-runtime';
import { cn } from '~/utils';

type TrashIconProps = {
  className?: string;
};

export default function TrashIcon({ className = '' }: TrashIconProps): JSX.Element {
  return (
    <Trash2
      aria-hidden="true"
      size="1em"
      style={{ strokeWidth: 2 }}
      className={cn('icon-md h-4 w-4', className)}
    />
  );
}
