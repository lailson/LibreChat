import React, { memo } from 'react';
import { CheckboxButton } from '@librechat/client';
import { Calculator as CalculatorIcon } from 'lucide-react';
import { AgentCapabilities, defaultAgentCapabilities } from 'librechat-data-provider';
import { useBadgeRowContext } from '~/Providers';
import { badgeAccents } from './accents';
import { useLocalize } from '~/hooks';

function Calculator() {
  const localize = useLocalize();
  const context = useBadgeRowContext();
  const { toggleState: calculatorActive, debouncedChange, isPinned } = context?.calculator ?? {};
  /** The server drops built-in tools without the `tools` capability (ToolService). */
  const capabilities = context?.agentsConfig?.capabilities ?? defaultAgentCapabilities;
  const toolsEnabled = capabilities.includes(AgentCapabilities.tools);

  return (
    toolsEnabled &&
    (calculatorActive || isPinned) && (
      <CheckboxButton
        checked={calculatorActive}
        setValue={debouncedChange}
        label={localize('com_ui_calculator')}
        isCheckedClassName={badgeAccents.amber}
        icon={<CalculatorIcon className="icon-md" aria-hidden="true" />}
      />
    )
  );
}

export default memo(Calculator);
