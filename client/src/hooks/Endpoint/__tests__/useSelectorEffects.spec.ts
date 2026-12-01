import { useState } from 'react';
import { act, renderHook } from '@testing-library/react';
import { EModelEndpoint } from 'librechat-data-provider';
import type { TConversation } from 'librechat-data-provider';
import type { SelectedValues } from '~/common';
import useSelectorEffects from '../useSelectorEffects';

jest.mock('~/hooks/Conversations/useSetIndexOptions', () => ({
  __esModule: true,
  default: () => ({ setOption: () => () => {} }),
}));

const EMPTY: SelectedValues = { endpoint: '', model: '', modelSpec: '' };
const luna = {
  endpoint: EModelEndpoint.openAI,
  model: 'gpt-6-luna',
  spec: 'gpt-6-luna',
} as TConversation;
const terra = {
  endpoint: EModelEndpoint.openAI,
  model: 'gpt-6-1-terra',
  spec: 'gpt-6-1-terra',
} as TConversation;

function setup(initial: SelectedValues, conversation: TConversation | null) {
  return renderHook(
    ({ convo }: { convo: TConversation | null }) => {
      const [selectedValues, setSelectedValues] = useState<SelectedValues>(initial);
      const shown = useSelectorEffects({
        agentsMap: undefined,
        assistantsMap: undefined,
        conversation: convo,
        selectedValues,
        setSelectedValues,
      });
      return { shown, selectedValues };
    },
    { initialProps: { convo: conversation } },
  );
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('useSelectorEffects', () => {
  /** #625: the pill mounts with the new-chat draft one commit before the default spec lands.
   * Syncing through an effect (debounced or not) left a commit with the composer on screen and
   * the pill on 'Select a model', which the smoke gate's race pass caught. The conversation's
   * selection is shown in the same render that receives it. */
  it("shows the conversation's selection in the render a selector without one receives it", () => {
    const { result, rerender } = setup(EMPTY, null);
    expect(result.current.shown).toEqual(EMPTY);

    rerender({ convo: luna });

    expect(result.current.shown).toEqual({
      endpoint: EModelEndpoint.openAI,
      model: 'gpt-6-luna',
      modelSpec: 'gpt-6-luna',
    });
  });

  /** A tenant without a default spec drafts the new chat with an endpoint and no model. An
   * endpoint alone is not a selection: the pill would still read 'Select a model', so the
   * conversation's model shows in the same render too. */
  it('treats an endpoint without a model or spec as no selection', () => {
    const endpointOnly = { endpoint: EModelEndpoint.openAI, model: '', modelSpec: '' };
    const { result, rerender } = setup(endpointOnly, null);
    expect(result.current.shown).toEqual(endpointOnly);

    rerender({ convo: luna });

    expect(result.current.shown).toEqual({
      endpoint: EModelEndpoint.openAI,
      model: 'gpt-6-luna',
      modelSpec: 'gpt-6-luna',
    });
  });

  it('still debounces a change from one selection to another', () => {
    const selected = {
      endpoint: EModelEndpoint.openAI,
      model: 'gpt-6-luna',
      modelSpec: 'gpt-6-luna',
    };
    const { result, rerender } = setup(selected, luna);

    rerender({ convo: terra });
    expect(result.current.shown).toEqual(selected);

    act(() => {
      jest.advanceTimersByTime(150);
    });
    expect(result.current.shown).toEqual({
      endpoint: EModelEndpoint.openAI,
      model: 'gpt-6-1-terra',
      modelSpec: 'gpt-6-1-terra',
    });
  });

  it('settles on the last of several quick changes', () => {
    const { result, rerender } = setup(EMPTY, null);

    rerender({ convo: luna });
    rerender({ convo: terra });
    act(() => {
      jest.advanceTimersByTime(150);
    });

    expect(result.current.shown.modelSpec).toBe('gpt-6-1-terra');
    expect(result.current.selectedValues.modelSpec).toBe('gpt-6-1-terra');
  });

  /** An agent chat selects its agent, not the model behind it. */
  it('selects the agent of an agent conversation', () => {
    const agentChat = {
      endpoint: EModelEndpoint.agents,
      model: 'gpt-6-luna',
      agent_id: 'agent_1',
    } as TConversation;
    const { result, rerender } = setup(EMPTY, null);

    rerender({ convo: agentChat });

    expect(result.current.shown).toEqual({
      endpoint: EModelEndpoint.agents,
      model: 'agent_1',
      modelSpec: '',
    });
  });
});
