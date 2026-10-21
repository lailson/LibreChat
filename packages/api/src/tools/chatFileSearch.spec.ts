import { Tools, Constants, EToolResources, AgentCapabilities } from 'librechat-data-provider';
import {
  applyChatFileSearchPolicy,
  ChatFileSearchDisabledError,
  isChatFileSearchUploadAllowed,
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
      const upload = (toolResource: string) => ({
        toolResource,
        agentId,
        messageFile: false,
        interfaceConfig,
      });

      expect(isChatFileSearchUploadAllowed(upload(EToolResources.file_search))).toBe(
        !isNarrowed(flag, agent),
      );
      expect(isChatFileSearchUploadAllowed(upload(EToolResources.execute_code))).toBe(true);
    });
  });

  it('allows uploads with no tool resource', () => {
    expect(isChatFileSearchUploadAllowed({ interfaceConfig: off })).toBe(true);
  });

  const searchUpload = {
    toolResource: EToolResources.file_search,
    agentId: 'agent_public',
    interfaceConfig: off,
  };

  /** A chat attachment needs only VIEW, so any visible agent could otherwise be
   *  named to embed chat files while chat file search is off. */
  it('refuses a chat attachment naming a saved agent without file_search', () => {
    expect(
      isChatFileSearchUploadAllowed({
        ...searchUpload,
        messageFile: 'true',
        agentTools: [Tools.web_search],
      }),
    ).toBe(false);
    expect(isChatFileSearchUploadAllowed({ ...searchUpload, messageFile: true })).toBe(false);
  });

  it('accepts a chat attachment naming a saved agent with file_search', () => {
    expect(
      isChatFileSearchUploadAllowed({
        ...searchUpload,
        messageFile: true,
        agentTools: [Tools.file_search],
      }),
    ).toBe(true);
  });

  /** Not an attachment: the agent's own resource, which the upload auth held to EDIT. */
  it('accepts an agent resource upload whatever the tools', () => {
    expect(
      isChatFileSearchUploadAllowed({ ...searchUpload, messageFile: false, agentTools: [] }),
    ).toBe(true);
  });

  it.each([{}, { chatFileSearch: true }])("keeps today's behavior with interface %j", (config) => {
    expect(
      isChatFileSearchUploadAllowed({
        ...searchUpload,
        interfaceConfig: config,
        messageFile: true,
        agentTools: [],
      }),
    ).toBe(true);
  });
});

describe('ChatFileSearchDisabledError', () => {
  it('is answered as 403', () => {
    expect(new ChatFileSearchDisabledError().userErrorStatusCode).toBe(403);
  });
});
