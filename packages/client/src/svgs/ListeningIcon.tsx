import { Mic } from 'lucide-react';
import { JSX } from 'react/jsx-runtime';
import { cn } from '~/utils/';

type ListeningIconProps = {
  className?: string;
};

export default function ListeningIcon({ className }: ListeningIconProps): JSX.Element {
  return <Mic aria-hidden="true" className={cn(className)} />;
}
