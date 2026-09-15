import { PlusCircle } from 'lucide-react';
import { TooltipAnchor } from '@librechat/client';
import useMultiConvo from '~/hooks/Chat/useMultiConvo';
import { useLocalize } from '~/hooks';

function AddMultiConvo() {
  const localize = useLocalize();
  const { show, addConversation } = useMultiConvo();

  if (!show) {
    return null;
  }

  return (
    <TooltipAnchor
      description={localize('com_ui_add_multi_conversation')}
      role="button"
      tabIndex={0}
      aria-label={localize('com_ui_add_multi_conversation')}
      onClick={addConversation}
      data-testid="add-multi-convo-button"
      className="inline-flex size-10 flex-shrink-0 items-center justify-center rounded-md border-0 bg-surface-tertiary text-text-primary transition-all ease-in-out hover:bg-surface-active disabled:pointer-events-none disabled:opacity-50 radix-state-open:bg-surface-active"
    >
      <PlusCircle className="icon-lg" aria-hidden="true" />
    </TooltipAnchor>
  );
}

export default AddMultiConvo;
