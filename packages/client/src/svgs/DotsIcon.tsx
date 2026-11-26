import { Ellipsis } from 'lucide-react';
import { JSX } from 'react/jsx-runtime';

export default function DotsIcon({
  className = 'h-4 w-4 flex-shrink-0 text-text-secondary',
}: {
  className?: string;
}): JSX.Element {
  return <Ellipsis aria-hidden="true" size="1em" className={className} />;
}
