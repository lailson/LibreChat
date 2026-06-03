import { useModelName } from '~/hooks';
import { cn } from '~/utils';

export default function ModelLabel({ className }: { className?: string }) {
  const modelName = useModelName();

  if (!modelName) {
    return null;
  }

  return (
    <span
      data-testid="model-label"
      title={modelName}
      className={cn(
        'inline-flex max-w-[40vw] items-center truncate text-xs font-medium text-text-secondary sm:max-w-[16rem]',
        className,
      )}
    >
      {modelName}
    </span>
  );
}
