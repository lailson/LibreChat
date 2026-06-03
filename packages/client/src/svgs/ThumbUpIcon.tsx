import { ThumbsUp } from 'lucide-react';

export default function ThumbUpIcon({ className = '', size = '1em', bold = false }) {
  return (
    <ThumbsUp
      size={size}
      fill={bold ? 'currentColor' : 'none'}
      aria-hidden="true"
      className={className}
    />
  );
}
