import { CircleQuestionMark } from 'lucide-react';
import type { JSX } from 'react/jsx-runtime';
import { cn } from '~/utils/';

export default function CircleHelpIcon({
  className = 'icon-md-heavy',
  size = '1em',
}: {
  className?: string | undefined;
  size?: string | undefined;
}): JSX.Element {
  return <CircleQuestionMark aria-hidden="true" size={size} className={cn(className)} />;
}
