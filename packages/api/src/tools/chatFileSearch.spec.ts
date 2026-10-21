import {
  Tools,
  Constants,
  EToolResources,
  EModelEndpoint,
  AgentCapabilities,
} from 'librechat-data-provider';
import {
  agentMayReachFileSearch,
  applyChatFileSearchPolicy,
  ChatFileSearchDisabledError,
  isChatFileSearchUploadAllowed,
} from './chatFileSearch';
import { resolveUploadErrorMessage } from '~/utils/files';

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

/** An upload with no agent is ordinary chat, so it is narrowed with the flag off. */
const isNarrowed = (flag: string, agent: string) => flag === 'false' && agent !== 'saved';
/** Capabilities narrow only an id known to be ephemeral: no id is unknown, not chat. */
const isCapabilityNarrowed = (flag: string, agent: string) =>
  flag === 'false' && agent === 'ephemeral';

const off = { chatFileSearch: false };

describe('applyChatFileSearchPolicy', () => {
  describe.each(FLAGS)('flag %s', (flag, interfaceConfig) => {
    it.each(AGENT_IDS)('%s agent', (agent, agentId) => {
      const capabilities = new Set<string>([
        AgentCapabilities.file_search,
        AgentCapabilities.execute_code,
      ]);

      const result = applyChatFileSearchPolicy(capabilities, { agentId, interfaceConfig });

      expect(result.has(AgentCapabilities.file_search)).toBe(!isCapabilityNarrowed(flag, agent));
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
        metadata: { endpoint: EModelEndpoint.agents, agent_id: agentId, message_file: false },
        toolResource,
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
          metadata: { endpoint },
          toolResource: EToolResources.file_search,
          interfaceConfig: off,
        }),
      ).toBe(true);
    },
  );

  const attach = (
    agent?: { tools?: string[] } | null,
    config: { chatFileSearch?: boolean } = off,
  ) =>
    isChatFileSearchUploadAllowed({
      metadata: { endpoint: EModelEndpoint.agents, agent_id: 'agent_public', message_file: 'true' },
      toolResource: EToolResources.file_search,
      agent,
      interfaceConfig: config,
    });

  /** A chat attachment needs only VIEW, so any visible agent could otherwise be
   *  named to embed chat files while chat file search is off. */
  it('refuses a chat attachment naming a saved agent that cannot use file search', () => {
    expect(attach({ tools: [Tools.web_search] })).toBe(false);
    expect(attach(null)).toBe(false);
  });

  it('accepts a chat attachment naming a saved agent that lists file_search', () => {
    expect(attach({ tools: [Tools.file_search] })).toBe(true);
  });

  /** A skill's file_search still searches on its turn; it just does not receive chat
   *  attachments as search files while the flag is off. */
  it('refuses a chat attachment naming a saved agent whose file_search comes only from skills', () => {
    expect(attach({ tools: [] })).toBe(false);
  });

  /** Not an attachment: the agent's own resource, which the upload auth held to EDIT. */
  it('accepts an agent resource upload whatever the tools', () => {
    expect(
      isChatFileSearchUploadAllowed({
        metadata: {
          endpoint: EModelEndpoint.agents,
          agent_id: 'agent_public',
          message_file: false,
        },
        toolResource: EToolResources.file_search,
        agent: { tools: [] },
        interfaceConfig: off,
      }),
    ).toBe(true);
  });

  it.each([{}, { chatFileSearch: true }])("keeps today's behavior with interface %j", (config) => {
    expect(attach({ tools: [] }, config)).toBe(true);
  });
});

describe('agentMayReachFileSearch', () => {
  it.each([
    [{ tools: [Tools.file_search] }, true],
    [{ tools: [] }, false],
    [{ tools: [], skillsActive: true }, true],
    [{ tools: [], skillsActive: false }, false],
    [null, false],
  ])('%j -> %s', (agent, expected) => {
    expect(agentMayReachFileSearch(agent)).toBe(expected);
  });
});

describe('ChatFileSearchDisabledError', () => {
  it('is answered as 403 with the user-facing reason', () => {
    const error = new ChatFileSearchDisabledError();
    expect(error.userErrorStatusCode).toBe(403);
    expect(resolveUploadErrorMessage(error, 'Error processing file', true)).toBe(
      'com_error_files_chat_file_search_disabled',
    );
  });
});
