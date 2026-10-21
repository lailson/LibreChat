import React, { memo, useEffect } from 'react';
import { Tools } from 'librechat-data-provider';
import { CheckboxButton, VectorIcon } from '@librechat/client';
import { useLocalize, useChatFileSearchAccess, useChatFileSearchTurnedOff } from '~/hooks';
import { useBadgeRowContext } from '~/Providers';
import { badgeAccents } from './accents';

function FileSearch() {
  const localize = useLocalize();
  const context = useBadgeRowContext();
  const {
    toggleState: fileSearchEnabled,
    debouncedChange,
    setEphemeralAgent,
    isPinned,
  } = context?.fileSearch ?? {};

  const canUseFileSearch = useChatFileSearchAccess();
  const chatFileSearchTurnedOff = useChatFileSearchTurnedOff();

  /** A toggle stored on before `interface.chatFileSearch` closed chat search would stay on,
   *  hidden, and keep asking for a tool the server drops. Clear it in this conversation once
   *  the config says so, without touching the user's default for new chats: the toggle's
   *  own setter would also write that default. */
  useEffect(() => {
    if (chatFileSearchTurnedOff && fileSearchEnabled === true) {
      setEphemeralAgent?.((prev) => ({ ...(prev ?? {}), [Tools.file_search]: false }));
    }
  }, [chatFileSearchTurnedOff, fileSearchEnabled, setEphemeralAgent]);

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
