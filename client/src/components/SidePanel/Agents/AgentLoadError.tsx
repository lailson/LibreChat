import { Button } from '@librechat/client';
import { useLocalize } from '~/hooks';

type AgentLoadErrorProps = {
  onRetry: () => void;
};

/** The agent's full configuration did not load: the editor stays closed instead of showing a partial form. */
export default function AgentLoadError({ onRetry }: AgentLoadErrorProps) {
  const localize = useLocalize();
  return (
    <div role="alert" className="flex h-[30vh] w-full items-center justify-center">
      <div className="text-center">
        <h2 className="text-token-text-primary m-2 text-xl font-semibold">
          {localize('com_agents_load_error')}
        </h2>
        <p className="text-token-text-secondary">{localize('com_agents_load_error_info')}</p>
        <Button type="button" variant="outline" className="mt-4" onClick={onRetry}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    </div>
  );
}
