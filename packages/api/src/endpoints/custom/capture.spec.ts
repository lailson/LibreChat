import http from 'http';
import { HumanMessage } from '@langchain/core/messages';
import { Providers, getChatModelClass } from '@librechat/agents';
import type { TEndpoint } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { AddressInfo } from 'net';
import type { ProviderInitializeParams } from '~/types';
import { getProviderConfig } from '~/endpoints/config/providers';

interface CapturedRequest {
  url?: string;
  authorization?: string;
  body: Record<string, unknown>;
}

/**
 * Drives the agent provider path for a direct-Mistral custom endpoint —
 * `getProviderConfig` → `initializeCustom` → the real OpenAI-compatible client —
 * against a local capture server, and asserts what leaves the process.
 *
 * It documents the production `mistral-direct` failure: the configured
 * `${MISTRAL_API_KEY}` does reach `Authorization`; what Mistral rejects (422) is
 * the default `user` body field, which only the endpoint's `dropParams` removes.
 */
describe('custom endpoint outgoing request (capture server)', () => {
  const ENV_KEY = 'MISTRAL_CAPTURE_TEST_API_KEY';
  const API_KEY = 'capture-test-key';
  const captured: CapturedRequest[] = [];
  let server: http.Server;
  let baseURL: string;

  beforeAll(async () => {
    process.env[ENV_KEY] = API_KEY;
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        captured.push({ url: req.url, authorization: req.headers.authorization, body });
        if (body.stream === true) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          const chunk = (delta: Record<string, string>, finish_reason: string | null) =>
            `data: ${JSON.stringify({
              id: 'chatcmpl-capture',
              object: 'chat.completion.chunk',
              created: 0,
              model: 'mistral-large-4',
              choices: [{ index: 0, delta, finish_reason }],
            })}\n\n`;
          res.write(chunk({ role: 'assistant', content: 'capture-ok' }, null));
          res.write(chunk({}, 'stop'));
          res.end('data: [DONE]\n\n');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-capture',
            object: 'chat.completion',
            created: 0,
            model: 'mistral-large-4',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'capture-ok' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });

  afterAll(async () => {
    delete process.env[ENV_KEY];
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    captured.length = 0;
  });

  async function sendThroughAgentProvider(
    endpoint: Partial<TEndpoint>,
    modelParameters: Record<string, unknown> = {},
  ): Promise<CapturedRequest> {
    const appConfig = {
      endpoints: {
        custom: [
          {
            name: 'mistral-direct',
            apiKey: `\${${ENV_KEY}}`,
            baseURL,
            models: { default: ['mistral-large-4'], fetch: false },
            tokenConfig: {
              'mistral-large-4': { prompt: 0.68, completion: 2.09, context: 1048576 },
            },
            ...endpoint,
          },
        ],
      },
    } as unknown as AppConfig;

    const { getOptions, overrideProvider } = getProviderConfig({
      provider: 'mistral-direct',
      appConfig,
    });
    expect(overrideProvider).toBe(Providers.OPENAI);

    const params = {
      runtime: { appConfig, user: { id: 'user-1' }, requestBody: {} },
      endpoint: 'mistral-direct',
      model_parameters: { model: 'mistral-large-4', ...modelParameters },
      db: {},
    } as unknown as ProviderInitializeParams;
    const { llmConfig, configOptions } = await getOptions(params);

    const ChatOpenAI = getChatModelClass(Providers.OPENAI);
    /** `getOptions` returns the union of every provider's llmConfig; this one is OpenAI's. */
    const clientOptions = {
      ...llmConfig,
      configuration: configOptions,
      maxRetries: 0,
    } as ConstructorParameters<typeof ChatOpenAI>[0];
    const client = new ChatOpenAI(clientOptions);
    await client.invoke([new HumanMessage('hello')]);

    expect(captured).toHaveLength(1);
    return captured[0];
  }

  it('sends the interpolated endpoint apiKey as the bearer token', async () => {
    const request = await sendThroughAgentProvider({});

    expect(request.url).toBe('/v1/chat/completions');
    expect(request.authorization).toBe(`Bearer ${API_KEY}`);
    expect(request.body.model).toBe('mistral-large-4');
  });

  it('includes the `user` field by default, which direct Mistral rejects', async () => {
    const request = await sendThroughAgentProvider({});

    expect(request.body.user).toBe('user-1');
  });

  /** Supplied on input, so their absence below is the drop and not a missing default. */
  const mistralIncompatible = {
    stop: ['<END>'],
    frequency_penalty: 0.5,
    presence_penalty: 0.25,
  };

  it('sends stop and the penalties it is given while the endpoint keeps them', async () => {
    const request = await sendThroughAgentProvider({}, mistralIncompatible);

    expect(request.body).toMatchObject(mistralIncompatible);
  });

  it('omits the Mistral-incompatible fields once the endpoint drops them', async () => {
    const request = await sendThroughAgentProvider(
      { dropParams: ['stop', 'user', 'frequency_penalty', 'presence_penalty'] },
      mistralIncompatible,
    );

    expect(request.authorization).toBe(`Bearer ${API_KEY}`);
    expect(request.body).not.toHaveProperty('user');
    expect(request.body).not.toHaveProperty('stop');
    expect(request.body).not.toHaveProperty('frequency_penalty');
    expect(request.body).not.toHaveProperty('presence_penalty');
  });
});
