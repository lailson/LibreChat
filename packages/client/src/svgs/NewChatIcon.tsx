import { MessageSquare } from 'lucide-react';
import { cn } from '~/utils';

export default function NewChatIcon({ className = '' }: { className?: string }): JSX.Element {
  return <MessageSquare aria-hidden="true" className={cn('text-text-primary', className)} />;
}
