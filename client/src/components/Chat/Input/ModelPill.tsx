import ModelSelector from '~/components/Chat/Menus/Endpoints/ModelSelector';
import { useGetStartupConfig } from '~/data-provider';
import { cn } from '~/utils';

/** Composer-footer model picker rendered as a pill, reusing the full ModelSelector. */
export default function ModelPill({ className }: { className?: string }) {
  const { data: startupConfig } = useGetStartupConfig();

  return (
    <div className={cn('flex items-center', className)}>
      <ModelSelector startupConfig={startupConfig} variant="pill" />
    </div>
  );
}
