import React, { memo } from 'react';
import { Constants } from 'librechat-data-provider';
import { CheckboxButton, VectorIcon } from '@librechat/client';
import { useLocalize, useFileSearchAvailable } from '~/hooks';
import { useBadgeRowContext } from '~/Providers';
import { badgeAccents } from './accents';

function FileSearch() {
  const localize = useLocalize();
  const context = useBadgeRowContext();
  const { toggleState: fileSearchEnabled, debouncedChange, isPinned } = context?.fileSearch ?? {};

  /** The badge only shows in ordinary chat, so the ephemeral rule applies. */
  const canUseFileSearch = useFileSearchAvailable(Constants.EPHEMERAL_AGENT_ID) === true;

  if (!canUseFileSearch) {
    return null;
  }

  return (
    <>
      {(fileSearchEnabled || isPinned) && (
        <CheckboxButton
          checked={fileSearchEnabled}
          setValue={debouncedChange}
          label={localize('com_assistants_file_search')}
          isCheckedClassName={badgeAccents.green}
          icon={<VectorIcon className="icon-md" />}
        />
      )}
    </>
  );
}

export default memo(FileSearch);
