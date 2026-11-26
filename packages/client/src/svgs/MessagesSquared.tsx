import { JSX } from 'react/jsx-runtime';
import { MessagesSquare } from 'lucide-react';
import { cn } from '~/utils/';

export default function MessagesSquared({ className }: { className?: string }): JSX.Element {
  return <MessagesSquare aria-hidden="true" className={cn(className)} />;
}
