import React from 'react';
import type { Agent } from 'librechat-data-provider';
import { getDefaultAgentFormValues, processAgentOption } from './forms';

describe('getDefaultAgentFormValues', () => {
  it('uses the scalable user workspace by default', () => {
    expect(getDefaultAgentFormValues().stateful_code_environment).toBe('user');
  });

  it('seeds a new agent with the user workspace preference', () => {
    expect(getDefaultAgentFormValues('agent-user').stateful_code_environment).toBe('agent-user');
  });

  it('uses the semantic success marker for public agent options', () => {
    const option = processAgentOption({
      agent: { id: 'public-agent', name: 'Public agent', isPublic: true } as Agent,
    });

    expect(React.isValidElement(option.icon)).toBe(true);
    expect((option.icon as React.ReactElement<{ className: string }>).props.className).toContain(
      'text-status-success',
    );
  });
});

describe('processAgentOption context files', () => {
  it('merges legacy ocr ids without growing the agent stored context ids', () => {
    const agent = {
      id: 'agent_legacy',
      tool_resources: {
        context: { file_ids: ['ctx-1'] },
        ocr: { file_ids: ['ocr-1'] },
      },
    } as unknown as Agent;

    processAgentOption({ agent, fileMap: {} });
    const option = processAgentOption({ agent, fileMap: {} });

    expect(option.context_files?.map(([id]) => id)).toEqual(['ctx-1', 'ocr-1']);
    expect(agent.tool_resources?.context?.file_ids).toEqual(['ctx-1']);
  });
});
