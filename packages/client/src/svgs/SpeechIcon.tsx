import { JSX } from 'react/jsx-runtime';
import { AudioLines } from 'lucide-react';
import { cn } from '~/utils/';

type SpeechIconProps = {
  className?: string;
};

export default function SpeechIcon({ className }: SpeechIconProps): JSX.Element {
  return <AudioLines aria-hidden="true" className={cn(className)} />;
}
