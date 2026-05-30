import type { TEndpointOption } from 'librechat-data-provider';
import { useAssistantsMapContext } from '~/Providers/AssistantsMapContext';
import { useAgentsMapContext } from '~/Providers/AgentsMapContext';
import { useChatContext } from '~/Providers/ChatContext';
import { getEntity, getEntityName } from '~/utils';
import useGetSender from './useGetSender';
import { useLocalize } from '~/hooks';

/** Resolves the active model/agent/assistant display name for the current conversation. */
export default function useModelName(): string {
  const localize = useLocalize();
  const getSender = useGetSender();
  const agentsMap = useAgentsMapContext();
  const assistantMap = useAssistantsMapContext();
  const { conversation } = useChatContext();

  const endpoint = conversation?.endpoint ?? '';
  const { entity, isAgent, isAssistant } = getEntity({
    endpoint,
    agentsMap,
    assistantMap,
    agent_id: conversation?.agent_id,
    assistant_id: conversation?.assistant_id,
  });

  if (isAgent || isAssistant) {
    return getEntityName({ name: entity?.name ?? '', isAgent, localize });
  }

  return getSender(conversation as TEndpointOption) || localize('com_endpoint_ai');
}
