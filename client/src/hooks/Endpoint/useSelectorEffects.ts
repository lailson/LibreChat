import React, { useMemo, useEffect, useRef, useCallback } from 'react';
import {
  isAgentsEndpoint,
  LocalStorageKeys,
  isEphemeralAgentId,
  isAssistantsEndpoint,
} from 'librechat-data-provider';
import type * as t from 'librechat-data-provider';
import type { SelectedValues } from '~/common';
import useSetIndexOptions from '~/hooks/Conversations/useSetIndexOptions';

/** An endpoint alone is not a selection: a draft without a default spec (`{ endpoint, model: '' }`)
 * still renders 'Select a model'. */
const hasSelection = ({ model, modelSpec }: SelectedValues) => Boolean(model || modelSpec);

/** The selector's values for a conversation, or `null` when it selects nothing yet. */
function conversationSelection(conversation: t.TConversation | null): SelectedValues | null {
  if (!conversation?.endpoint) {
    return null;
  }
  const { endpoint, spec, model, agent_id, assistant_id } = conversation;
  if (!assistant_id && !agent_id && !model && !spec) {
    return null;
  }
  let selected = model || '';
  if (isAgentsEndpoint(endpoint)) {
    selected = agent_id ?? '';
  } else if (isAssistantsEndpoint(endpoint)) {
    selected = assistant_id || '';
  }
  return { endpoint, model: selected, modelSpec: spec || '' };
}

/**
 * Keeps the selector's values in step with the conversation and returns the values to show.
 * Changes from one selection to another reach `selectedValues` debounced. A selector with no
 * selection of its own shows the conversation's during render: it mounts with a "New chat"
 * draft one commit before the default spec lands, and any effect-driven sync left a commit
 * with the composer on screen and the pill on 'Select a model' (#625).
 */
export default function useSelectorEffects({
  index = 0,
  agentsMap,
  conversation,
  assistantsMap,
  selectedValues,
  setSelectedValues,
}: {
  index?: number;
  agentsMap: t.TAgentsMap | undefined;
  assistantsMap: t.TAssistantsMap | undefined;
  conversation: t.TConversation | null;
  selectedValues: SelectedValues;
  setSelectedValues: React.Dispatch<React.SetStateAction<SelectedValues>>;
}): SelectedValues {
  const { setOption } = useSetIndexOptions();
  const agents: t.Agent[] = useMemo(() => {
    return Object.values(agentsMap ?? {}) as t.Agent[];
  }, [agentsMap]);
  const {
    agent_id: selectedAgentId = null,
    assistant_id: selectedAssistantId = null,
    endpoint,
  } = conversation ?? {};
  const assistants: t.Assistant[] = useMemo(() => {
    if (!isAssistantsEndpoint(endpoint)) {
      return [];
    }
    return Object.values(assistantsMap?.[endpoint ?? ''] ?? {}) as t.Assistant[];
  }, [assistantsMap, endpoint]);

  useEffect(() => {
    if (!isAgentsEndpoint(endpoint as string)) {
      return;
    }
    if (selectedAgentId == null && agents.length > 0) {
      let agent_id = localStorage.getItem(`${LocalStorageKeys.AGENT_ID_PREFIX}${index}`);
      if (agent_id == null || isEphemeralAgentId(agent_id)) {
        agent_id = agents[0]?.id;
      }
      const agent = agentsMap?.[agent_id];

      if (agent !== undefined) {
        setOption('model')('');
        setOption('agent_id')(agent_id);
      }
    }
  }, [index, agents, selectedAgentId, agentsMap, endpoint, setOption]);
  useEffect(() => {
    if (!isAssistantsEndpoint(endpoint as string)) {
      return;
    }
    if (selectedAssistantId == null && assistants.length > 0) {
      let assistant_id = localStorage.getItem(`${LocalStorageKeys.ASST_ID_PREFIX}${index}`);
      if (assistant_id == null) {
        assistant_id = assistants[0]?.id;
      }
      const assistant = assistantsMap?.[endpoint ?? '']?.[assistant_id];
      if (assistant !== undefined) {
        setOption('model')(assistant.model);
        setOption('assistant_id')(assistant_id);
      }
    }
  }, [index, assistants, selectedAssistantId, assistantsMap, endpoint, setOption]);

  const debounceTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const debouncedSetSelectedValues = useCallback(
    (values: SelectedValues) => {
      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current);
      }

      debounceTimeoutRef.current = setTimeout(() => {
        setSelectedValues(values);
      }, 150);
    },
    [setSelectedValues],
  );

  const conversationValues = useMemo(
    () => conversationSelection(conversation),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the fields, not the object
    [
      conversation?.spec,
      conversation?.model,
      conversation?.endpoint,
      conversation?.agent_id,
      conversation?.assistant_id,
    ],
  );

  useEffect(() => {
    if (!conversationValues) {
      return;
    }
    debouncedSetSelectedValues(conversationValues);
    return () => {
      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current);
      }
    };
  }, [conversationValues, debouncedSetSelectedValues]);

  return hasSelection(selectedValues) || !conversationValues ? selectedValues : conversationValues;
}
