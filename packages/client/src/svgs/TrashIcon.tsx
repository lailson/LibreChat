import { Trash2 } from 'lucide-react';
import { JSX } from 'react/jsx-runtime';
import { cn } from '~/utils';

type TrashIconProps = {
  className?: string;
};

export default function TrashIcon({ className = '' }: TrashIconProps): JSX.Element {
  return <Trash2 aria-hidden="true" size="1em" className={cn('icon-md h-4 w-4', className)} />;
}
