import { cn } from '~/utils';

/** Full-width labeled row used by controls living inside the message actions (⋯) menu. */
export function menuRowClasses(isActive: boolean) {
  return cn(
    'flex w-full items-center gap-3 whitespace-nowrap rounded-xl p-2 text-text-secondary transition-colors duration-200 hover:bg-surface-hover hover:text-text-primary',
    isActive && 'bg-surface-hover text-text-primary',
  );
}
