import { renderHook } from '@testing-library/react';
import { EModelEndpoint } from 'librechat-data-provider';
import useModelName from '../useModelName';

const mockGetSender = jest.fn();
let mockConversation: Record<string, unknown> | null = null;
let mockAgentsMap: Record<string, { id: string; name?: string }> = {};
let mockAssistantMap: Record<string, unknown> = {};

jest.mock('~/Providers/ChatContext', () => ({
  useChatContext: () => ({ conversation: mockConversation }),
}));
jest.mock('~/Providers/AgentsMapContext', () => ({
  useAgentsMapContext: () => mockAgentsMap,
}));
jest.mock('~/Providers/AssistantsMapContext', () => ({
  useAssistantsMapContext: () => mockAssistantMap,
}));
jest.mock('../useGetSender', () => ({
  __esModule: true,
  default: () => mockGetSender,
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

describe('useModelName', () => {
  beforeEach(() => {
    mockConversation = null;
    mockAgentsMap = {};
    mockAssistantMap = {};
    mockGetSender.mockReset();
  });

  it('returns the sender label for a standard model endpoint', () => {
    mockConversation = { endpoint: EModelEndpoint.openAI, model: 'gpt-4o' };
    mockGetSender.mockReturnValue('GPT-4o');
    const { result } = renderHook(() => useModelName());
    expect(result.current).toBe('GPT-4o');
  });

  it('falls back to the generic AI label when no sender resolves', () => {
    mockConversation = { endpoint: EModelEndpoint.openAI };
    mockGetSender.mockReturnValue('');
    const { result } = renderHook(() => useModelName());
    expect(result.current).toBe('com_endpoint_ai');
  });

  it('returns the agent name for an agents endpoint', () => {
    mockConversation = { endpoint: EModelEndpoint.agents, agent_id: 'a1' };
    mockAgentsMap = { a1: { id: 'a1', name: 'Research Agent' } };
    const { result } = renderHook(() => useModelName());
    expect(result.current).toBe('Research Agent');
  });
});
