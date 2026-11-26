import { JSX } from 'react/jsx-runtime';
import { PanelLeft } from 'lucide-react';

export default function Sidebar({ className }: { className?: string }): JSX.Element {
  return <PanelLeft aria-hidden="true" className={className} />;
}
