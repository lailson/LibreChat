import { ThumbsDown } from 'lucide-react';

export default function ThumbDownIcon({
  className = '',
  size = '1em',
  bold = false,
}: {
  className?: string;
  size?: string | number;
  bold?: boolean;
}): JSX.Element {
  return (
    <ThumbsDown
      size={size}
      fill={bold ? 'currentColor' : 'none'}
      aria-hidden="true"
      className={className}
    />
  );
}
