import React from 'react';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { renderHook, act } from '@testing-library/react';
import { Constants, EModelEndpoint, LocalStorageKeys } from 'librechat-data-provider';
import type { TEphemeralAgent, TStartupConfig, TModelSpec } from 'librechat-data-provider';
import { useApplyModelSpecEffects, useApplyAgentTemplate } from '../useApplyModelSpecAgents';
import { ephemeralAgentByConvoId, useUpdateEphemeralAgent } from '~/store/agents';

const NEW_CONVO = Constants.NEW_CONVO as string;

const Wrapper = ({ children }: { children: React.ReactNode }) => (
  <RecoilRoot>{children}</RecoilRoot>
);

const createModelSpec = (name: string): TModelSpec =>
  ({
    name,
    label: name,
    preset: {
      endpoint: EModelEndpoint.openAI,
      model: name,
    },
  }) as TModelSpec;

const createStartupConfig = (list: TModelSpec[]): TStartupConfig =>
  ({
    modelSpecs: {
      list,
      prioritize: false,
    },
  }) as TStartupConfig;

const specsConfig = () => createStartupConfig([createModelSpec('test-spec')]);

const useHarness = (conversationId: string) => {
  const applyModelSpecEffects = useApplyModelSpecEffects();
  const updateEphemeralAgent = useUpdateEphemeralAgent();
  const ephemeralAgent = useRecoilValue(ephemeralAgentByConvoId(conversationId));
  return { applyModelSpecEffects, updateEphemeralAgent, ephemeralAgent };
};

describe('useApplyModelSpecEffects', () => {
  it('preserves an existing conversation ephemeral agent on an in-place model switch', () => {
    const conversationId = 'convo-123';
    const agent: TEphemeralAgent = { mcp: ['clickhouse'] };
    const { result } = renderHook(() => useHarness(conversationId), { wrapper: Wrapper });

    act(() => {
      result.current.updateEphemeralAgent(conversationId, agent);
    });
    expect(result.current.ephemeralAgent).toEqual(agent);

    act(() => {
      result.current.applyModelSpecEffects({
        convoId: conversationId,
        specName: null,
        prevConvoId: conversationId,
        prevSpecName: null,
        startupConfig: specsConfig(),
      });
    });

    expect(result.current.ephemeralAgent).toEqual(agent);
  });

  it('preserves a new conversation ephemeral agent on an in-place model switch', () => {
    const agent: TEphemeralAgent = { mcp: ['clickhouse'] };
    const { result } = renderHook(() => useHarness(NEW_CONVO), { wrapper: Wrapper });

    act(() => {
      result.current.updateEphemeralAgent(NEW_CONVO, agent);
    });

    act(() => {
      result.current.applyModelSpecEffects({
        convoId: NEW_CONVO,
        specName: null,
        prevConvoId: NEW_CONVO,
        prevSpecName: null,
        startupConfig: specsConfig(),
      });
    });

    expect(result.current.ephemeralAgent).toEqual(agent);
  });

  it('resets the ephemeral agent when switching away from a spec', () => {
    const { result } = renderHook(() => useHarness(NEW_CONVO), { wrapper: Wrapper });

    act(() => {
      result.current.updateEphemeralAgent(NEW_CONVO, { mcp: ['clickhouse'] });
    });

    act(() => {
      result.current.applyModelSpecEffects({
        convoId: NEW_CONVO,
        specName: null,
        prevConvoId: NEW_CONVO,
        prevSpecName: 'test-spec',
        startupConfig: specsConfig(),
      });
    });

    expect(result.current.ephemeralAgent).toBeNull();
  });

  it('resets the new conversation ephemeral agent when leaving an existing conversation', () => {
    const { result } = renderHook(() => useHarness(NEW_CONVO), { wrapper: Wrapper });

    act(() => {
      result.current.updateEphemeralAgent(NEW_CONVO, { mcp: ['clickhouse'] });
    });

    act(() => {
      result.current.applyModelSpecEffects({
        convoId: NEW_CONVO,
        specName: null,
        prevConvoId: 'convo-123',
        prevSpecName: null,
        startupConfig: specsConfig(),
      });
    });

    expect(result.current.ephemeralAgent).toBeNull();
  });

  it('leaves the ephemeral agent untouched when no specs are configured', () => {
    const agent: TEphemeralAgent = { mcp: ['clickhouse'] };
    const { result } = renderHook(() => useHarness(NEW_CONVO), { wrapper: Wrapper });

    act(() => {
      result.current.updateEphemeralAgent(NEW_CONVO, agent);
    });

    act(() => {
      result.current.applyModelSpecEffects({
        convoId: NEW_CONVO,
        specName: null,
        prevConvoId: 'convo-123',
        prevSpecName: 'test-spec',
        startupConfig: {} as TStartupConfig,
      });
    });

    expect(result.current.ephemeralAgent).toEqual(agent);
  });
});

describe('useApplyAgentTemplate', () => {
  const useTemplateHarness = (conversationId: string) => {
    const applyAgentTemplateWithSpec = useApplyAgentTemplate();
    const ephemeralAgent = useRecoilValue(ephemeralAgentByConvoId(conversationId));
    return { applyAgentTemplateWithSpec, ephemeralAgent };
  };

  it('does not freeze the spec calculator default into the conversation', () => {
    const spec = { ...createModelSpec('calc-spec'), calculator: true } as TModelSpec;
    const { result } = renderHook(() => useTemplateHarness(NEW_CONVO), { wrapper: Wrapper });

    act(() => {
      result.current.applyAgentTemplateWithSpec({
        targetId: NEW_CONVO,
        ephemeralAgent: {},
        specName: 'calc-spec',
        startupConfig: createStartupConfig([spec]),
      });
    });

    expect(result.current.ephemeralAgent).not.toHaveProperty('calculator');
  });

  it("keeps the source chat's calculator opt-out over the spec default", () => {
    const spec = { ...createModelSpec('calc-spec'), calculator: true } as TModelSpec;
    const { result } = renderHook(() => useTemplateHarness(NEW_CONVO), { wrapper: Wrapper });

    act(() => {
      result.current.applyAgentTemplateWithSpec({
        targetId: NEW_CONVO,
        ephemeralAgent: { calculator: false } as TEphemeralAgent,
        specName: 'calc-spec',
        startupConfig: createStartupConfig([spec]),
      });
    });

    expect(result.current.ephemeralAgent?.calculator).toBe(false);
  });

  it("clears the draft's calculator choice once the draft becomes a conversation", () => {
    const draftKey = `${LocalStorageKeys.LAST_CALCULATOR_TOGGLE_}${NEW_CONVO}`;
    localStorage.setItem(draftKey, JSON.stringify(false));
    const spec = { ...createModelSpec('calc-spec'), calculator: true } as TModelSpec;
    const { result } = renderHook(() => useTemplateHarness('convo-sent'), { wrapper: Wrapper });

    act(() => {
      result.current.applyAgentTemplateWithSpec({
        targetId: 'convo-sent',
        sourceId: NEW_CONVO,
        ephemeralAgent: { calculator: false } as TEphemeralAgent,
        specName: 'calc-spec',
        startupConfig: createStartupConfig([spec]),
      });
    });

    expect(result.current.ephemeralAgent?.calculator).toBe(false);
    expect(localStorage.getItem(draftKey)).toBeNull();
  });

  it.each([
    ['without a spec', undefined],
    ['with a spec that no longer resolves', 'removed-spec'],
  ])("clears the draft's calculator choice when it is sent %s", (_label, specName) => {
    const draftKey = `${LocalStorageKeys.LAST_CALCULATOR_TOGGLE_}${NEW_CONVO}`;
    const spec = { ...createModelSpec('calc-spec'), calculator: true } as TModelSpec;
    const startupConfig = createStartupConfig([spec]);
    /** The user turned the calculator off in a spec draft, then moved to a model without one. */
    localStorage.setItem(draftKey, JSON.stringify(false));
    const sent = renderHook(() => useTemplateHarness('convo-sent'), { wrapper: Wrapper });

    act(() => {
      sent.result.current.applyAgentTemplateWithSpec({
        targetId: 'convo-sent',
        sourceId: NEW_CONVO,
        ephemeralAgent: {},
        specName,
        startupConfig,
      });
    });

    expect(localStorage.getItem(draftKey)).toBeNull();

    /** The next new chat on the calculator spec starts from the spec default. */
    const next = renderHook(() => useHarness(NEW_CONVO), { wrapper: Wrapper });
    act(() => {
      next.result.current.applyModelSpecEffects({
        convoId: NEW_CONVO,
        specName: 'calc-spec',
        startupConfig,
      });
    });

    expect(next.result.current.ephemeralAgent).not.toHaveProperty('calculator');
  });

  it("keeps the draft's calculator choice when an existing conversation is resent", () => {
    const draftKey = `${LocalStorageKeys.LAST_CALCULATOR_TOGGLE_}${NEW_CONVO}`;
    localStorage.setItem(draftKey, JSON.stringify(false));
    const { result } = renderHook(() => useTemplateHarness('convo-b'), { wrapper: Wrapper });

    act(() => {
      result.current.applyAgentTemplateWithSpec({
        targetId: 'convo-b',
        sourceId: 'convo-a',
        ephemeralAgent: {},
        startupConfig: specsConfig(),
      });
    });

    expect(localStorage.getItem(draftKey)).toBe(JSON.stringify(false));
    localStorage.removeItem(draftKey);
  });
});
