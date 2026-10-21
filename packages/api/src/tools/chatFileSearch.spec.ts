import {
  Tools,
  Constants,
  EToolResources,
  EModelEndpoint,
  AgentCapabilities,
} from 'librechat-data-provider';
import {
  applyChatFileSearchPolicy,
  isChatFileSearchUploadAllowed,
  isChatFileSearchAgentUploadAllowed,
} from './chatFileSearch';

const FLAGS = [
  ['absent', {}],
  ['true', { chatFileSearch: true }],
  ['false', { chatFileSearch: false }],
] as const;

const AGENT_IDS: ReadonlyArray<readonly [string, string | undefined]> = [
  ['no id', undefined],
  ['ephemeral', Constants.EPHEMERAL_AGENT_ID as string],
  ['saved', 'agent_x'],
];

/** Only the one cell that is both off and ephemeral loses file search. */
const isNarrowed = (flag: string, agent: string) => flag === 'false' && agent !== 'saved';

const off = { chatFileSearch: false };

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
      applyChatFileSearchPolicy(capabilities, { agentId: 'agent_x', interfaceConfig: off }),
    ).toBe(capabilities);
  });
});

describe('isChatFileSearchUploadAllowed', () => {
  describe.each(FLAGS)('flag %s', (flag, interfaceConfig) => {
    it.each(AGENT_IDS)('%s agent', (agent, agentId) => {
      const upload = (tool_resource: string) => ({
        metadata: { endpoint: EModelEndpoint.agents, agent_id: agentId, tool_resource },
        interfaceConfig,
      });

      expect(isChatFileSearchUploadAllowed(upload(EToolResources.file_search))).toBe(
        !isNarrowed(flag, agent),
      );
      expect(isChatFileSearchUploadAllowed(upload(EToolResources.execute_code))).toBe(true);
    });
  });

  it('allows uploads with no tool resource', () => {
    expect(isChatFileSearchUploadAllowed({ metadata: {}, interfaceConfig: off })).toBe(true);
  });

  /** Assistants uploads name an assistant, never an agent; the flag is about agents. */
  it.each([EModelEndpoint.assistants, EModelEndpoint.azureAssistants])(
    'leaves %s uploads alone',
    (endpoint) => {
      expect(
        isChatFileSearchUploadAllowed({
          metadata: { endpoint, tool_resource: EToolResources.file_search },
          interfaceConfig: off,
        }),
      ).toBe(true);
    },
  );
});

describe('isChatFileSearchAgentUploadAllowed', () => {
  const searchUpload = {
    endpoint: EModelEndpoint.agents,
    tool_resource: EToolResources.file_search,
    agent_id: 'agent_public',
  };
  const check = (
    metadata: Record<string, unknown>,
    agentTools?: string[],
    interfaceConfig: { chatFileSearch?: boolean } = off,
  ) =>
    isChatFileSearchAgentUploadAllowed({
      metadata: { ...searchUpload, ...metadata },
      interfaceConfig,
      agentTools,
    });

  /** A chat attachment needs only VIEW, so any visible agent could otherwise be
   *  named to embed chat files while chat file search is off. */
  it('refuses a chat attachment naming a saved agent without file_search', () => {
    expect(check({ message_file: 'true' }, [Tools.web_search])).toBe(false);
    expect(check({ message_file: true })).toBe(false);
  });

  it('accepts a chat attachment naming a saved agent with file_search', () => {
    expect(check({ message_file: true }, [Tools.file_search])).toBe(true);
  });

  /** Not an attachment: the agent's own resource, which the upload auth held to EDIT. */
  it('accepts an agent resource upload whatever the tools', () => {
    expect(check({ message_file: false }, [])).toBe(true);
  });

  it('still refuses what the config-only check refuses', () => {
    expect(check({ agent_id: undefined, message_file: true }, [Tools.file_search])).toBe(false);
  });

  it.each([{}, { chatFileSearch: true }])("keeps today's behavior with interface %j", (config) => {
    expect(check({ message_file: true }, [], config)).toBe(true);
  });

  it('leaves Assistants uploads alone', () => {
    expect(
      check({ endpoint: EModelEndpoint.assistants, agent_id: undefined, message_file: true }),
    ).toBe(true);
  });
});
