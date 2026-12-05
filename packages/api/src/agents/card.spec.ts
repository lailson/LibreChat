import { Tools } from 'librechat-data-provider';
import { projectAgentCardTools } from './card';

describe('projectAgentCardTools', () => {
  it('keeps only the upload-target tools, in stored order', () => {
    const tools = [
      Tools.execute_code,
      'lookup_mcp_docs',
      Tools.web_search,
      'action_abc_domain',
      Tools.file_search,
    ];

    expect(projectAgentCardTools(tools)).toEqual([Tools.execute_code, Tools.file_search]);
  });

  it('returns an empty list for missing or malformed tools', () => {
    expect(projectAgentCardTools(undefined)).toEqual([]);
    expect(projectAgentCardTools(null)).toEqual([]);
    expect(projectAgentCardTools('file_search')).toEqual([]);
    expect(projectAgentCardTools([{ name: Tools.file_search }, 7])).toEqual([]);
  });
});
