import { Paperclip } from 'lucide-react';

export default function AttachmentIcon({ className = '' }: { className?: string }) {
  return <Paperclip aria-hidden="true" className={className} />;
}
