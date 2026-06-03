import { useMemo } from 'react';
import { useRecoilValue } from 'recoil';
import { EModelEndpoint, isAgentsEndpoint, isAssistantsEndpoint } from 'librechat-data-provider';
import type { SelectedValues } from '~/common';
import { useGetEndpointsQuery, useGetStartupConfig, useListAgentsQuery } from '~/data-provider';
import { useAgentsMapContext, useAssistantsMapContext } from '~/Providers';
import { useAgentDefaultPermissionLevel, useEndpoints, useLocalize } from '~/hooks';
import { getDisplayValue } from '~/components/Chat/Menus/Endpoints/utils';
import store from '~/store';

/**
 * Resolves the active model/agent/assistant display name for the main conversation,
 * using the exact same resolver and Recoil source (index 0) as the header model selector,
 * so the label always agrees with the selection. Returns '' when nothing is selected
 * (the selector would read "Select a model"), letting the caller hide the label.
 */
export default function useModelName(): string {
  const localize = useLocalize();
  const agentsMap = useAgentsMapContext();
  const assistantsMap = useAssistantsMapContext();
  const { data: startupConfig } = useGetStartupConfig();
  const { data: endpointsConfig } = useGetEndpointsQuery();

  const spec = useRecoilValue(store.conversationSpecByIndex(0));
  const model = useRecoilValue(store.conversationModelByIndex(0));
  const endpoint = useRecoilValue(store.conversationEndpointByIndex(0));
  const agent_id = useRecoilValue(store.conversationAgentIdByIndex(0));
  const assistant_id = useRecoilValue(store.conversationAssistantIdByIndex(0));

  const permissionLevel = useAgentDefaultPermissionLevel();
  const { data: agents = null } = useListAgentsQuery(
    { requiredPermission: permissionLevel },
    { select: (data) => data?.data },
  );

  const { mappedEndpoints } = useEndpoints({
    agents,
    assistantsMap,
    startupConfig,
    endpointsConfig,
  });

  const modelSpecs = useMemo(() => {
    const specs = startupConfig?.modelSpecs?.list ?? [];
    if (!agentsMap) {
      return specs;
    }
    return specs.filter((s) => {
      if (s.preset?.endpoint === EModelEndpoint.agents && s.preset?.agent_id) {
        return s.preset.agent_id in agentsMap;
      }
      return true;
    });
  }, [startupConfig, agentsMap]);

  const selectedValues = useMemo<SelectedValues>(() => {
    let selectedModel = model || '';
    if (isAgentsEndpoint(endpoint) && agent_id) {
      selectedModel = agent_id;
    } else if (isAssistantsEndpoint(endpoint) && assistant_id) {
      selectedModel = assistant_id;
    }
    return { endpoint: endpoint || '', model: selectedModel, modelSpec: spec || '' };
  }, [endpoint, model, spec, agent_id, assistant_id]);

  const displayValue = getDisplayValue({
    localize,
    agentsMap,
    modelSpecs,
    mappedEndpoints,
    selectedValues,
  });

  return displayValue === localize('com_ui_select_model') ? '' : displayValue;
}
