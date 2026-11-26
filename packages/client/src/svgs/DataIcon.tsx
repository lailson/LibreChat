import { Database } from 'lucide-react';
import { JSX } from 'react/jsx-runtime';

export default function DataIcon({ className = 'icon-sm' }: { className?: string }): JSX.Element {
  return <Database aria-hidden="true" size={18} className={className} />;
}
