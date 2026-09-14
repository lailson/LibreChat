import { Repeat } from 'lucide-react';
import { cn } from '~/utils';

export default function RegenerateIcon({
  className = '',
  size = '1em',
}: {
  className?: string;
  size?: string;
}): JSX.Element {
  return <Repeat size={size} aria-hidden="true" className={cn('icon-md-heavy', className)} />;
}
