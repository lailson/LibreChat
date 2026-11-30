import React, { memo } from 'react';
import { CheckboxButton } from '@librechat/client';
import { Calculator as CalculatorIcon } from 'lucide-react';
import { useBadgeRowContext } from '~/Providers';
import { badgeAccents } from './accents';
import { useLocalize } from '~/hooks';

function Calculator() {
  const localize = useLocalize();
  const context = useBadgeRowContext();
  const { toggleState: calculatorActive, debouncedChange, isPinned } = context?.calculator ?? {};

  return (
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
