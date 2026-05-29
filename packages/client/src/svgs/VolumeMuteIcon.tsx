import { VolumeOff } from 'lucide-react';
import { cn } from '~/utils';

export default function VolumeMuteIcon({ className = '', size = '1em' }) {
  return <VolumeOff size={size} aria-hidden="true" className={cn(className)} />;
}
