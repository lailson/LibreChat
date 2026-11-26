import { JSX } from 'react/jsx-runtime';
import { CircleHelp } from 'lucide-react';
import { cn } from '~/utils/';

export default function CircleHelpIcon({
  className = 'icon-md-heavy',
  size = '1em',
}: {
  className?: string | undefined;
  size?: string | undefined;
}): JSX.Element {
  return <CircleHelp aria-hidden="true" size={size} className={cn(className)} />;
}
