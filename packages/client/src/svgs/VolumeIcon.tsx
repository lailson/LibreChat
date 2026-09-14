import { Volume2 } from 'lucide-react';
import { cn } from '~/utils';

export default function VolumeIcon({
  className = '',
  size = '1em',
}: {
  className?: string;
  size?: string | number;
}): JSX.Element {
  return <Volume2 size={size} aria-hidden="true" className={cn(className)} />;
}
