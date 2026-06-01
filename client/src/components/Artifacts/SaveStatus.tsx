import { useEffect } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import { useMutationState } from '~/Providers';
import { useLocalize } from '~/hooks';

const SAVED_INDICATOR_MS = 2000;

export default function SaveStatus() {
  const localize = useLocalize();
  const { isMutating, justSaved, setJustSaved } = useMutationState();

  useEffect(() => {
    if (!justSaved) {
      return;
    }
    const timer = setTimeout(() => setJustSaved(false), SAVED_INDICATOR_MS);
    return () => clearTimeout(timer);
  }, [justSaved, setJustSaved]);

  if (isMutating) {
    return (
      <span className="flex items-center gap-1 text-xs text-text-secondary" role="status">
        <RefreshCw size={14} className="animate-spin" aria-hidden="true" />
        {localize('com_ui_saving')}
      </span>
    );
  }

  if (justSaved) {
    return (
      <span className="flex items-center gap-1 text-xs text-text-secondary" role="status">
        <Check size={14} aria-hidden="true" />
        {localize('com_ui_saved')}
      </span>
    );
  }

  return null;
}
