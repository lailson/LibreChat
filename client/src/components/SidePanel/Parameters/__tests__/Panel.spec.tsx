import React, { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  ReasoningEffort,
  QueryKeys,
  EModelEndpoint,
  tConvoUpdateSchema,
} from 'librechat-data-provider';
import type { TConversation, TStartupConfig, TEndpointsConfig } from 'librechat-data-provider';
import { render, screen, fireEvent, waitFor } from 'test/layout-test-utils';
import { startupConfigKey } from '~/data-provider/Endpoints/queries';
import AnnouncerContext from '~/Providers/AnnouncerContext';
import { ChatContext } from '~/Providers';
import Parameters from '../Panel';

const announcePolite = jest.fn();
const saved = { thinking: false, thinkingBudget: 4096, temperature: 0.7, topP: 0.9, topK: 40 };

function setup(
  endpoint: string,
  model: string,
  startupConfig: Partial<TStartupConfig> = {},
  restored?: TConversation,
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const endpoints: TEndpointsConfig = {
    'custom-anthropic': {
      order: 0,
      type: EModelEndpoint.custom,
      customParams: { defaultParamsEndpoint: EModelEndpoint.anthropic },
    },
  };
  queryClient.setQueryData([QueryKeys.endpoints], endpoints);
  queryClient.setQueryData(startupConfigKey(false), startupConfig);

  function Conversation() {
    const [conversation, setConversation] = useState<TConversation | null>(
      restored ??
        ({
          ...saved,
          reasoning_effort: ReasoningEffort.medium,
          endpoint,
          model,
          conversationId: 'saved-conversation',
        } as TConversation),
    );
    const value = { conversation, setConversation, preset: null } as React.ContextType<
      typeof ChatContext
    >;
    return (
      <QueryClientProvider client={queryClient}>
        <ChatContext.Provider value={value}>
          <button
            onClick={() =>
              setConversation((prev) => ({ ...prev, model: `${model}-5` }) as TConversation)
            }
          >
            {'Select Opus 5.5'}
          </button>
          <button onClick={() => setConversation((prev) => ({ ...prev, model }) as TConversation)}>
            {'Select Opus 5'}
          </button>
          <button
            onClick={() =>
              setConversation((prev) => ({ ...prev, model: 'gpt-5.4-mini' }) as TConversation)
            }
          >
            {'Select mini'}
          </button>
          <button
            onClick={() =>
              setConversation(
                (prev) => ({ ...prev, reasoning_effort: ReasoningEffort.high }) as TConversation,
              )
            }
          >
            {'Enable reasoning'}
          </button>
          <output data-testid="conversation">{JSON.stringify(conversation)}</output>
          <AnnouncerContext.Provider value={{ announcePolite, announceAssertive: jest.fn() }}>
            <Parameters />
          </AnnouncerContext.Provider>
        </ChatContext.Provider>
      </QueryClientProvider>
    );
  }
  return render(<Conversation />);
}

const readConversation = (): TConversation =>
  JSON.parse(screen.getByTestId('conversation').textContent ?? '{}');

it.each(['gpt-5.4-mini', 'gpt-5.6-luna'])(
  'hides rejected sampling for %s without deleting saved values',
  (model) => {
    setup(EModelEndpoint.openAI, model);
    expect(screen.getByRole('slider', { name: 'Reasoning Effort' })).toHaveAttribute(
      'aria-valuemax',
      model === 'gpt-5.4-mini' ? '5' : '6',
    );
    expect(screen.queryByRole('slider', { name: 'Temperature' })).not.toBeInTheDocument();
    if (model === 'gpt-5.6-luna') {
      expect(screen.queryByRole('slider', { name: 'Top P' })).not.toBeInTheDocument();
    }
    expect(readConversation()).toHaveProperty('temperature', 0.7);
  },
);

describe.each([
  [EModelEndpoint.anthropic, 'claude-opus-5'],
  [EModelEndpoint.bedrock, 'global.anthropic.claude-opus-5'],
  ['custom-anthropic', 'claude-opus-5'],
])('%s conversation parameters', (endpoint, model) => {
  it('preserves hidden settings through the pruning effect and preset serialization', async () => {
    const { unmount } = setup(endpoint, model);
    expect(screen.getByRole('switch', { name: 'Thinking' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Select Opus 5.5' }));
    expect(screen.queryByRole('switch', { name: 'Thinking' })).not.toBeInTheDocument();
    for (const label of ['Thinking Budget', 'Temperature', 'Top P', 'Top K']) {
      expect(screen.queryAllByLabelText(label)).toHaveLength(0);
    }
    await waitFor(() => expect(readConversation()).toMatchObject(saved));
    const restored = tConvoUpdateSchema.parse(
      JSON.parse(JSON.stringify(readConversation())),
    ) as TConversation;
    expect(restored).toMatchObject(saved);
    unmount();
    setup(endpoint, model, {}, restored);
    expect(screen.queryByRole('switch', { name: 'Thinking' })).not.toBeInTheDocument();
    expect(readConversation()).toMatchObject(saved);

    fireEvent.click(screen.getByRole('button', { name: 'Select Opus 5' }));
    expect(screen.getByRole('switch', { name: 'Thinking' })).not.toBeChecked();
    expect(screen.getByRole('slider', { name: 'Temperature' })).toHaveAttribute(
      'aria-valuenow',
      '0.7',
    );
    expect(readConversation()).toMatchObject(saved);
  });

  it('still clears hidden values on an explicit reset', () => {
    setup(endpoint, model);
    fireEvent.click(screen.getByRole('button', { name: 'Select Opus 5.5' }));
    fireEvent.click(screen.getByRole('button', { name: /Reset Model Parameters/i }));
    for (const key of Object.keys(saved)) {
      expect(readConversation()).not.toHaveProperty(key);
    }
    expect(readConversation()).toMatchObject({ endpoint, model: `${model}-5` });
  });

  it('still removes a hidden setting explicitly dropped by the administrator', async () => {
    setup(endpoint, model, {
      endpointsDropParamsMap: { [endpoint]: { [`${model}-5`]: ['temperature'] } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Select Opus 5.5' }));
    await waitFor(() => expect(readConversation()).not.toHaveProperty('temperature'));
    expect(readConversation()).toMatchObject({
      thinking: false,
      thinkingBudget: 4096,
      topP: 0.9,
      topK: 40,
    });
  });
});

it('displays Luna max as effective mini xhigh without saving until Home selects Auto', async () => {
  setup('openAI', 'gpt-5.6-luna', {}, {
    conversationId: 'new',
    model: 'gpt-5.6-luna',
    endpoint: EModelEndpoint.openAI,
    reasoning_effort: ReasoningEffort.max,
    temperature: 0.7,
  } as TConversation);
  fireEvent.click(screen.getByRole('button', { name: 'Select mini' }));
  const slider = screen.getByRole('slider', { name: 'Reasoning Effort' });
  expect(slider).toHaveAttribute('aria-valuenow', '5');
  expect(slider).toHaveAttribute('aria-valuetext', 'Extra High');
  expect(slider).toHaveAccessibleDescription(
    'Max is not supported by this model; Extra High will be used',
  );
  expect(readConversation().reasoning_effort).toBe('max');
  expect(readConversation().temperature).toBe(0.7);
  fireEvent.keyDown(slider, { key: 'Home' });
  await waitFor(() => expect(readConversation().reasoning_effort).toBe(''));
  expect(screen.getByRole('slider', { name: 'Temperature' })).toBeInTheDocument();
});
it('explains and announces when a saved temperature becomes hidden', () => {
  announcePolite.mockClear();
  setup('openAI', 'gpt-5.4-mini', {}, {
    model: 'gpt-5.4-mini',
    endpoint: EModelEndpoint.openAI,
    reasoning_effort: ReasoningEffort.none,
    temperature: 0.7,
  } as TConversation);
  expect(screen.getByRole('slider', { name: 'Temperature' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Enable reasoning' }));
  expect(screen.queryByRole('slider', { name: 'Temperature' })).not.toBeInTheDocument();
  const message = 'Temperature is not supported by this model with reasoning enabled';
  expect(screen.getByText(message)).toHaveClass('text-text-secondary');
  expect(announcePolite).toHaveBeenCalledWith({ message, isStatus: true });
  expect(readConversation().temperature).toBe(0.7);
});
