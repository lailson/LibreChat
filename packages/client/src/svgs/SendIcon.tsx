import { SendHorizontal } from 'lucide-react';
import { cn } from '~/utils';

export default function SendIcon({
  size = 24,
  className = '',
}: {
  size?: number;
  className?: string;
}): JSX.Element {
  return (
    <SendHorizontal
      size={size}
      aria-hidden="true"
      className={cn('text-surface-primary', className)}
    />
  );
}
