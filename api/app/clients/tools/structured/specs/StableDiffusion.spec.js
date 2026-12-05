const axios = require('axios');

const mockApplySSRFSafeAgentIfDirect = jest.fn();
/* Counts loads of the mocked ~/config/paths; a plain counter, so clearMocks leaves it alone. */
let mockPathsLoads = 0;

jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('sharp', () => jest.fn());
jest.mock('uuid', () => ({ v4: jest.fn() }));
jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn() },
}));
jest.mock('@librechat/agents/langchain/tools', () => ({
  Tool: class {},
}));
jest.mock('librechat-data-provider', () => ({
  ContentTypes: {},
  FileContext: {},
}));
jest.mock('@librechat/api', () => ({
  applySSRFSafeAgentIfDirect: (...args) => mockApplySSRFSafeAgentIfDirect(...args),
  getBasePath: jest.fn(),
}));
/*
 * Not `virtual`: `~/config/paths` is a real file through moduleNameMapper. A virtual mock is keyed
 * by the bare name, so once an earlier suite in the same worker resolved the name from
 * StableDiffusion.js the mock stopped applying and the real module loaded (see test/order).
 */
jest.mock('~/config/paths', () => {
  mockPathsLoads += 1;
  return {};
});

const StableDiffusionAPI = require('../StableDiffusion');

describe('StableDiffusionAPI', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('loads the mocked ~/config/paths whatever ran earlier in the worker', () => {
    expect(mockPathsLoads).toBe(1);
  });

  it('uses a connect-time SSRF guard for a user-provided endpoint', async () => {
    const error = new Error('SSRF protection: blocked address');
    mockApplySSRFSafeAgentIfDirect.mockImplementation(() => {
      throw error;
    });
    const tool = new StableDiffusionAPI({
      SD_WEBUI_URL: 'http://127.0.0.1:9000',
      userProvidedAuthFields: new Set(['SD_WEBUI_URL']),
    });

    const result = await tool._call({
      prompt: 'test prompt',
      negative_prompt: 'test negative',
    });

    expect(mockApplySSRFSafeAgentIfDirect).toHaveBeenCalledWith(
      {},
      'http://127.0.0.1:9000/sdapi/v1/txt2img',
    );
    expect(axios.post).not.toHaveBeenCalled();
    expect(result).toBe('Error making API request.');
  });
});
