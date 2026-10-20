import { Constants, EToolResources, AgentCapabilities } from 'librechat-data-provider';
import {
  isChatFileSearchEnabled,
  applyChatFileSearchPolicy,
  isChatFileSearchUploadAllowed,
} from './chatFileSearch';

const FLAGS = [
  ['absent', {}],
  ['true', { chatFileSearch: true }],
  ['false', { chatFileSearch: false }],
] as const;

const AGENT_IDS = [
  ['no id', undefined],
  ['ephemeral', Constants.EPHEMERAL_AGENT_ID],
  ['saved', 'agent_x'],
] as const;

/** Only the one cell that is both off and ephemeral loses file search. */
const isNarrowed = (flag: string, agent: string) => flag === 'false' && agent !== 'saved';

describe('isChatFileSearchEnabled', () => {
  it('stays on unless the flag is explicitly false', () => {
    expect(isChatFileSearchEnabled(undefined)).toBe(true);
    expect(isChatFileSearchEnabled(null)).toBe(true);
    expect(isChatFileSearchEnabled({})).toBe(true);
    expect(isChatFileSearchEnabled({ chatFileSearch: true })).toBe(true);
    expect(isChatFileSearchEnabled({ chatFileSearch: false })).toBe(false);
  });
});

describe('applyChatFileSearchPolicy', () => {
  describe.each(FLAGS)('flag %s', (flag, interfaceConfig) => {
    it.each(AGENT_IDS)('%s agent', (agent, agentId) => {
      const capabilities = new Set<string>([
        AgentCapabilities.file_search,
        AgentCapabilities.execute_code,
      ]);

      const result = applyChatFileSearchPolicy(capabilities, { agentId, interfaceConfig });

      expect(result.has(AgentCapabilities.file_search)).toBe(!isNarrowed(flag, agent));
      expect(result.has(AgentCapabilities.execute_code)).toBe(true);
      expect(capabilities.has(AgentCapabilities.file_search)).toBe(true);
    });
  });

  it('never adds file search to a set that lacks it', () => {
    const capabilities = new Set<string>([AgentCapabilities.execute_code]);

    for (const [, interfaceConfig] of FLAGS) {
      for (const [, agentId] of AGENT_IDS) {
        const result = applyChatFileSearchPolicy(capabilities, { agentId, interfaceConfig });
        expect([...result]).toEqual([AgentCapabilities.execute_code]);
      }
    }
  });

  it('returns the input set when nothing is removed', () => {
    const capabilities = new Set<string>([AgentCapabilities.file_search]);

    expect(
      applyChatFileSearchPolicy(capabilities, {
        agentId: 'agent_x',
        interfaceConfig: { chatFileSearch: false },
      }),
    ).toBe(capabilities);
  });
});

describe('isChatFileSearchUploadAllowed', () => {
  describe.each(FLAGS)('flag %s', (flag, interfaceConfig) => {
    it.each(AGENT_IDS)('%s agent', (agent, agentId) => {
      expect(
        isChatFileSearchUploadAllowed({
          toolResource: EToolResources.file_search,
          agentId,
          interfaceConfig,
        }),
      ).toBe(!isNarrowed(flag, agent));
      expect(
        isChatFileSearchUploadAllowed({
          toolResource: EToolResources.execute_code,
          agentId,
          interfaceConfig,
        }),
      ).toBe(true);
    });
  });

  it('allows uploads with no tool resource', () => {
    expect(isChatFileSearchUploadAllowed({ interfaceConfig: { chatFileSearch: false } })).toBe(
      true,
    );
  });

  it('treats a non-string agent id as no saved agent', () => {
    expect(
      isChatFileSearchUploadAllowed({
        toolResource: EToolResources.file_search,
        agentId: ['agent_x'],
        interfaceConfig: { chatFileSearch: false },
      }),
    ).toBe(false);
  });
});
