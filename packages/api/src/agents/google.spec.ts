import { Providers } from '@librechat/agents';
import type { AgentInputs, GenericTool } from '@librechat/agents';
import { finalizeGoogleTools } from './google';

function input(model = 'gemini-2.5-flash'): AgentInputs {
  return {
    agentId: 'source',
    provider: Providers.GOOGLE,
    clientOptions: { model },
    tools: [{ googleSearch: {} }] as unknown as GenericTool[],
    toolDefinitions: [{ name: 'lookup', description: 'Lookup', parameters: { type: 'object' } }],
  };
}

describe('finalizeGoogleTools', () => {
  it.each([
    'gemini-2.5-flash',
    'gemini-3',
    'gemini-3.1',
    'gemini-3-pro-image-preview',
    'gemini-3.1-flash-image',
    'gemini-3.5-flash-live',
    'gemini-4-pro-tts',
  ])('drops search for restricted model %s', (model) => {
    const agent = input(model);
    finalizeGoogleTools(agent);
    expect(agent.tools).toEqual([]);
    expect(agent.toolDefinitions).toHaveLength(1);
  });

  it.each([
    'gemini-3-flash-preview',
    'gemini-3-pro-preview',
    'gemini-3.1-pro-preview',
    'gemini-3.1-flash-lite',
    'gemini-3.5-flash',
    'google/gemini-3.7-pro',
    'models/gemini-4-pro',
  ])('preserves supported model %s', (model) => {
    const agent = input(model);
    finalizeGoogleTools(agent);
    expect(agent.tools).toEqual([{ googleSearch: {} }]);
    expect(agent.clientOptions).toHaveProperty('includeServerSideToolInvocations', true);
  });

  it('applies the same restriction on Vertex AI', () => {
    const agent = { ...input(), provider: Providers.VERTEXAI };
    finalizeGoogleTools(agent);
    expect(agent.tools).toEqual([]);
  });

  it('leaves other providers unchanged', () => {
    const agent = { ...input(), provider: Providers.OPENAI };
    finalizeGoogleTools(agent);
    expect(agent.tools).toEqual([{ googleSearch: {} }]);
  });

  it('still rejects other unsupported native tools', () => {
    const agent = input();
    agent.tools = [{ googleSearch: {} }, { urlContext: {} }] as unknown as GenericTool[];
    expect(() => finalizeGoogleTools(agent)).toThrow(/google_tool_conflict/);
  });

  it('counts retained in-graph function tools', () => {
    const agent = input();
    agent.toolDefinitions = [];
    agent.graphTools = [{ name: 'ask_user_question' }] as unknown as GenericTool[];
    finalizeGoogleTools(agent);
    expect(agent.tools).toEqual([]);
  });

  it('does not count direct edges as tools', () => {
    const agent = input();
    agent.toolDefinitions = [];
    finalizeGoogleTools(agent, [{ from: 'source', to: 'target', edgeType: 'direct' }]);
    expect(agent.tools).toEqual([{ googleSearch: {} }]);
  });
});

describe('finalizeGoogleTools generated tool surfaces', () => {
  it.each([
    { edges: [{ from: 'source', to: 'target' }] },
    { edges: [{ from: ['source', 'peer'], to: 'target', edgeType: 'handoff' as const }] },
    { configs: [{ self: true, type: 'self', name: 'Self', description: 'Spawn self' }] },
  ])('drops search for a generated function tool: %j', ({ edges, configs }) => {
    const agent = input();
    agent.toolDefinitions = [];
    agent.subagentConfigs = configs;
    finalizeGoogleTools(agent, edges);
    expect(agent.tools).toEqual([]);
  });

  it('conservatively removes search from a sanitized self child whose graph tools the SDK drops', () => {
    const child = input();
    child.toolDefinitions = [];
    child.graphTools = [{ name: 'ask_user_question' }] as unknown as GenericTool[];
    const agent = input();
    agent.toolDefinitions = [];
    agent.subagentConfigs = [
      { self: true, type: 'self', name: 'Self', description: 'Spawn self', agentInputs: child },
    ];
    finalizeGoogleTools(agent);
    expect(agent.tools).toEqual([]);
    expect(child.tools).toEqual([]);
    expect(child.graphTools).toHaveLength(1);
  });

  it('keeps search with no retained function tools', () => {
    const agent = input();
    agent.toolDefinitions = [];
    finalizeGoogleTools(agent);
    expect(agent.tools).toEqual([{ googleSearch: {} }]);
  });

  it('preserves the SDK default for direct fan-out edges', () => {
    const agent = input();
    agent.toolDefinitions = [];
    finalizeGoogleTools(agent, [{ from: 'source', to: ['a', 'b'] }]);
    expect(agent.tools).toEqual([{ googleSearch: {} }]);
  });

  it('finalizes nested child inputs', () => {
    const child = input();
    const agent = input();
    agent.subagentConfigs = [
      { type: 'child', name: 'Child', description: 'Child', agentInputs: child },
    ];
    finalizeGoogleTools(agent);
    expect(child.tools).toEqual([]);
  });

  it('retains search and enables mixed invocations for supported handoff models', () => {
    const agent = input('gemini-3.5-flash');
    agent.toolDefinitions = [];
    finalizeGoogleTools(agent, [{ from: 'source', to: 'target' }]);
    expect(agent.tools).toEqual([{ googleSearch: {} }]);
    expect(agent.clientOptions).toHaveProperty('includeServerSideToolInvocations', true);
  });

  it('retains structured function tools when removing native search', () => {
    const agent = input();
    agent.toolDefinitions = [];
    agent.tools = [
      { name: 'weather' },
      { googleSearch: {} },
      { googleSearchRetrieval: {} },
    ] as unknown as GenericTool[];
    finalizeGoogleTools(agent);
    expect(agent.tools).toEqual([{ name: 'weather' }]);
  });
});
