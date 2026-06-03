import { Clipboard as ClipboardIcon } from 'lucide-react';
import { cn } from '~/utils/';

export default function Clipboard({ className = 'icon-md-heavy', size = '1em' }) {
  return <ClipboardIcon size={size} aria-hidden="true" className={cn(className)} />;
}
