import React from 'react';
import { render } from '@testing-library/react';
import { RecoilRoot } from 'recoil';
import Landing from '../Landing';

const mockConversation = { endpoint: 'openAI', conversationId: 'new' };

jest.mock('~/Providers', () => ({
  useChatContext: () => ({ conversation: mockConversation }),
  useAgentsMapContext: () => ({}),
  useAssistantsMapContext: () => ({}),
}));

jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({ data: {} }),
  useGetStartupConfig: () => ({ data: { appTitle: 'LabsChat' } }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: { name: 'Ada' } }),
  useGreeting: () => 'Hello',
}));

jest.mock('~/components/Endpoints/ConvoIcon', () => () => <div data-testid="convo-icon" />);

beforeAll(() => {
  Object.defineProperty(global, 'IntersectionObserver', {
    writable: true,
    value: jest.fn().mockImplementation(() => ({
      observe: jest.fn(),
      unobserve: jest.fn(),
      disconnect: jest.fn(),
    })),
  });
});

describe('Landing greeting typography', () => {
  it('renders the greeting headline with font-serif and never font-medium', () => {
    const { container } = render(
      <RecoilRoot>
        <Landing centerFormOnLanding={false} />
      </RecoilRoot>,
    );

    const headline = container.querySelector('p.split-parent');
    expect(headline).not.toBeNull();
    expect(headline?.className).toContain('font-serif');
    expect(headline?.className).not.toContain('font-medium');
  });
});
