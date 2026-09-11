import { CheckboxButton } from '@librechat/client';
import { ToolCase } from 'lucide-react';
import { useRecoilValue } from 'recoil';
import { memo, useCallback, useMemo } from 'react';
import { useLocalize } from '~/hooks';
import { useBadgeRowContext } from '~/Providers';
import store from '~/store';

function Artifacts() {
  const localize = useLocalize();
  const context = useBadgeRowContext();
  const { toggleState, debouncedChange, isPinned } = context?.artifacts ?? {};
  const artifactsMode = useRecoilValue(store.artifactsMode);

  const isEnabled = useMemo(
    () => typeof toggleState === 'string' && toggleState !== '',
    [toggleState],
  );

  const handleToggle = useCallback(() => {
    if (!debouncedChange) return;
    debouncedChange({ value: isEnabled ? '' : artifactsMode });
  }, [isEnabled, artifactsMode, debouncedChange]);

  if (!isEnabled && !isPinned) {
    return null;
  }

  return (
    <CheckboxButton
      className="max-w-fit"
      checked={isEnabled}
      setValue={handleToggle}
      label={localize('com_ui_artifacts')}
      isCheckedClassName="border-amber-600/40 bg-amber-500/10 hover:bg-amber-700/10"
      icon={<ToolCase className="icon-md" aria-hidden="true" />}
    />
  );
}

export default memo(Artifacts);
