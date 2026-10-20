import type { AppConfig } from '@librechat/data-schemas';
import type { EndpointDbMethods, ServerRequest } from '~/types';
import { resolveTitleConfig } from './titleConfig';

const mockGetOptions = jest.fn();
jest.mock('./config', () => ({
  getProviderConfig: jest.fn(() => ({
    getOptions: (params: unknown) => mockGetOptions(params),
    customEndpointConfig: undefined,
  })),
}));

const resolve = () =>
  resolveTitleConfig({
    req: { user: { id: 'user-1' }, body: {} } as unknown as ServerRequest,
    appConfig: { endpoints: {} } as unknown as AppConfig,
    endpoint: 'anthropic',
    model: 'claude-x',
    provider: 'anthropic',
    db: {} as EndpointDbMethods,
  });

describe('resolveTitleConfig Anthropic carrier', () => {
  /** The carrier holds client CONSTRUCTION options — for user-provided base URLs
   *  the SSRF-safe fetch dispatcher — so it survives the strip without headers
   *  too, and by the SAME reference. */
  it('keeps the carrier even without defaultHeaders', async () => {
    const carrier = { fetchOptions: { dispatcher: { kind: 'guarded' }, redirect: 'error' } };
    mockGetOptions.mockResolvedValueOnce({
      llmConfig: { model: 'claude-x', thinking: { type: 'enabled' }, clientOptions: carrier },
      provider: 'anthropic',
    });

    const cfg = await resolve();
    const clientOptions = cfg?.clientOptions as Record<string, unknown>;

    expect(clientOptions.thinking).toBeUndefined();
    expect(clientOptions.clientOptions).toBe(carrier);
  });

  it('leaves the configured title prompt unset for each caller to default', async () => {
    mockGetOptions.mockResolvedValueOnce({ llmConfig: { model: 'claude-x' } });

    const cfg = await resolve();

    expect(cfg?.titlePrompt).toBeUndefined();
  });
});
