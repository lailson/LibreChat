import { Paperclip } from 'lucide-react';

export default function AttachmentIcon({ className = '' }: { className?: string }): JSX.Element {
  return <Paperclip aria-hidden="true" className={className} />;
}
