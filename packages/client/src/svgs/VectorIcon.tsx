import { JSX } from 'react/jsx-runtime';
import { FileSearch } from 'lucide-react';

export default function VectorIcon({ className }: { className?: string }): JSX.Element {
  return <FileSearch aria-hidden="true" size={20} className={className} />;
}
