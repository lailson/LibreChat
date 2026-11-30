import { useCallback } from 'react';
import { Constants, LocalStorageKeys } from 'librechat-data-provider';
import type { TStartupConfig, TSubmission } from 'librechat-data-provider';
import { useUpdateEphemeralAgent, useApplyNewAgentTemplate } from '~/store/agents';
import { getModelSpec, applyModelSpecEphemeralAgent } from '~/utils';

/**
 * Hook that applies a model spec from a preset to an ephemeral agent.
 * This is used when initializing a new conversation with a preset that has a spec.
 *
 * When a spec is provided, its tool settings are applied to the ephemeral agent.
 * When no spec is provided but specs are configured, the ephemeral agent is reset
 * to null on context transitions (leaving a spec, or moving to a different
 * conversation key) so BadgeRowContext refills values from localStorage — both
 * transitions re-trigger its init effect. In-place switches (same conversation,
 * non-spec → non-spec) keep the ephemeral agent state (e.g. MCP selections),
 * since no refill would follow the reset.
 */
export function useApplyModelSpecEffects() {
  const updateEphemeralAgent = useUpdateEphemeralAgent();
  const applyModelSpecEffects = useCallback(
    ({
      convoId,
      specName,
      prevConvoId,
      prevSpecName,
      startupConfig,
    }: {
      convoId: string | null;
      specName?: string | null;
      prevConvoId?: string | null;
      prevSpecName?: string | null;
      startupConfig?: TStartupConfig;
    }) => {
      if (specName == null || !specName) {
        if (!startupConfig?.modelSpecs?.list?.length) {
          return;
        }
        const targetId = (convoId ?? Constants.NEW_CONVO) || Constants.NEW_CONVO;
        const sourceId = (prevConvoId ?? Constants.NEW_CONVO) || Constants.NEW_CONVO;
        const isContextSwitch = Boolean(prevSpecName) || targetId !== sourceId;
        if (isContextSwitch) {
          updateEphemeralAgent(targetId, null);
        }
        return;
      }

      const modelSpec = getModelSpec({
        specName,
        startupConfig,
      });

      applyModelSpecEphemeralAgent({
        convoId,
        modelSpec,
        updateEphemeralAgent,
      });
    },
    [updateEphemeralAgent],
  );

  return applyModelSpecEffects;
}

export function useApplyAgentTemplate() {
  const applyAgentTemplate = useApplyNewAgentTemplate();
  /**
   * Helper function to apply agent template with model spec merged into ephemeral agent
   */
  const applyAgentTemplateWithSpec = useCallback(
    ({
      targetId,
      sourceId,
      ephemeralAgent,
      specName,
      startupConfig,
    }: {
      targetId: string;
      sourceId?: TSubmission['conversation']['conversationId'] | null;
      ephemeralAgent: TSubmission['ephemeralAgent'];
      specName?: string | null;
      startupConfig?: TStartupConfig;
    }) => {
      /** The draft's calculator choice now belongs to the created conversation; clear it,
       *  with or without a spec, so the next new chat starts from its spec default. */
      if ((sourceId || Constants.NEW_CONVO) === Constants.NEW_CONVO) {
        localStorage.removeItem(
          `${LocalStorageKeys.LAST_CALCULATOR_TOGGLE_}${Constants.NEW_CONVO}`,
        );
      }

      if (!specName) {
        applyAgentTemplate(targetId, sourceId, ephemeralAgent);
        return;
      }

      const modelSpec = getModelSpec({
        specName,
        startupConfig,
      });

      if (!modelSpec) {
        applyAgentTemplate(targetId, sourceId, ephemeralAgent);
        return;
      }

      const mergedAgent = {
        ...ephemeralAgent,
        mcp: [...(ephemeralAgent?.mcp ?? []), ...(modelSpec.mcpServers ?? [])],
        web_search:
          modelSpec.webSearch === false
            ? false
            : (ephemeralAgent?.web_search ?? modelSpec.webSearch ?? false),
        file_search: ephemeralAgent?.file_search ?? modelSpec.fileSearch ?? false,
        execute_code: ephemeralAgent?.execute_code ?? modelSpec.executeCode ?? false,
        artifacts:
          ephemeralAgent?.artifacts ??
          (modelSpec.artifacts === true ? 'default' : modelSpec.artifacts || ''),
      };

      mergedAgent.mcp = [...new Set(mergedAgent.mcp)];

      applyAgentTemplate(targetId, sourceId, mergedAgent);
    },
    [applyAgentTemplate],
  );

  return applyAgentTemplateWithSpec;
}
