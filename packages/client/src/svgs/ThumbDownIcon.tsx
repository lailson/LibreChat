import { ThumbsDown } from 'lucide-react';

export default function ThumbDownIcon({ className = '', size = '1em', bold = false }) {
  return (
    <ThumbsDown
      size={size}
      fill={bold ? 'currentColor' : 'none'}
      aria-hidden="true"
      className={className}
    />
  );
}
