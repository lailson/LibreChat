import { useCallback } from 'react';
import { useRecoilCallback, useSetRecoilState } from 'recoil';
import type { EToolResources, TEphemeralAgent } from 'librechat-data-provider';
import { ephemeralAgentByConvoId } from '~/store';

/**
 * Returns a function that turns a conversation's tool toggle on for an upload filed under it.
 * `enabledToolToggle` says whether this call is what turned it on, read from the atom at call
 * time rather than from a render, so a refused upload restores only a toggle it changed.
 */
export default function useEnableUploadTool(conversationId: string) {
  const setEphemeralAgent = useSetRecoilState(ephemeralAgentByConvoId(conversationId));

  const isToolEnabled = useRecoilCallback(
    ({ snapshot }) =>
      (toolResource: EToolResources): boolean =>
        snapshot.getLoadable(ephemeralAgentByConvoId(conversationId)).getValue()?.[
          toolResource as keyof TEphemeralAgent
        ] === true,
    [conversationId],
  );

  return useCallback(
    (toolResource: EToolResources): { enabledToolToggle: boolean } => {
      const enabledToolToggle = !isToolEnabled(toolResource);
      setEphemeralAgent((prev) => ({
        ...prev,
        [toolResource]: true,
      }));
      return { enabledToolToggle };
    },
    [isToolEnabled, setEphemeralAgent],
  );
}
