import { Tools, Constants, configSchema, residencySchema } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { Response } from 'express';
import {
  resolveRegion,
  resolveRegionPolicy,
  createResidencyTurn,
  filterResidencyTools,
  isResidencyAgentAllowed,
  buildResidencyMetadata,
  assertResidencySpeechAllowed,
  assertResidencyUploadResourceAllowed,
  residencySpeechGate,
  residencyToolDecisions,
  withBaseResidency,
} from './index';

const config = {
  config: {
    residency: residencySchema.parse({
      enabled: true,
      regions: { eu: { endpoints: ['eu-endpoint'] } },
    }),
  },
};

describe('residency deployment policy', () => {
  it.each([
    ['eu-endpoint', 'eu'],
    ['global', 'outro'],
    [undefined, 'outro'],
  ])('resolves %s as %s', (endpoint, region) => {
    expect(resolveRegion(config, endpoint)).toBe(region);
  });

  it('is opt-in and tolerates absent configuration', () => {
    expect(configSchema.parse({ version: '1.0.0' }).residency).toBeUndefined();
    expect(residencySchema.parse({}).enabled).toBe(false);
    expect(resolveRegion(undefined, 'eu-endpoint')).toBe('outro');
    expect(resolveRegionPolicy(undefined, 'eu-endpoint')).toBeUndefined();
  });

  it('classifies every registered built-in tool', () => {
    expect(Object.keys(residencyToolDecisions).sort()).toEqual(
      [...Object.values(Tools), 'ask_user_question'].sort(),
    );
  });

  const blocked: string[] = [
    Tools.web_search,
    Tools.execute_code,
    Tools.code_interpreter,
    Tools.bash_tool,
    Tools.file_search,
    Tools.retrieval,
    String(Constants.mcp_all),
    'tool_mcp_server',
    'get_action_example.com',
    'new_external_integration',
    '__proto__',
    'toString',
  ];
  it('removes external tools and reports only safe categories', () => {
    const turn = createResidencyTurn(config, 'eu-endpoint');
    expect(
      filterResidencyTools(config, turn, [
        ...blocked,
        Tools.skill,
        Tools.memory,
        'ask_user_question',
      ]),
    ).toEqual([Tools.skill, Tools.memory, 'ask_user_question']);
    expect(isResidencyAgentAllowed(config, turn, 'global')).toBe(false);
    expect(isResidencyAgentAllowed(config, turn, 'eu-endpoint')).toBe(true);
    expect(() => assertResidencySpeechAllowed(config, 'eu-endpoint')).toThrow(
      'residency_speech_blocked',
    );
    expect(buildResidencyMetadata(turn)).toEqual({
      residency: {
        region: 'eu',
        warnings: [
          {
            code: 'residency_tools_blocked',
            capabilities: expect.arrayContaining([
              'web_search',
              'execute_code',
              'file_search',
              'mcp',
              'actions',
              'outsideAgents',
            ]),
          },
        ],
      },
    });
    expect(JSON.stringify(buildResidencyMetadata(turn))).not.toContain('new_external_integration');
  });

  it.each(['global', 'eu-endpoint'])('keeps disabled turns untouched (%s)', (endpoint) => {
    const disabled = { config: { residency: { ...config.config.residency, enabled: false } } };
    const turn = createResidencyTurn(disabled, endpoint);
    expect(turn).toBeUndefined();
    expect(filterResidencyTools(disabled, turn, blocked)).toBe(blocked);
    expect(buildResidencyMetadata(turn)).toEqual({});
    expect(isResidencyAgentAllowed(disabled, turn, 'global')).toBe(true);
    expect(() => assertResidencySpeechAllowed(disabled, endpoint)).not.toThrow();
  });

  it('keeps non-EU turns untouched when enforcement is enabled', () => {
    const turn = createResidencyTurn(config, 'global');
    expect(filterResidencyTools(config, turn, blocked)).toBe(blocked);
    expect(buildResidencyMetadata(turn)).toEqual({});
    expect(() => assertResidencySpeechAllowed(config, 'global')).not.toThrow();
  });

  it.each(['execute_code', 'file_search'])(
    'blocks external upload resource %s before provisioning',
    (resource) => {
      expect(() =>
        assertResidencyUploadResourceAllowed(config, 'eu-endpoint', resource, 'text/plain'),
      ).toThrow();
      expect(() =>
        assertResidencyUploadResourceAllowed(config, 'global', resource, 'text/plain'),
      ).not.toThrow();
    },
  );

  it('allows only explicitly listed MCP servers', () => {
    const allowed = {
      config: {
        residency: residencySchema.parse({
          enabled: true,
          regions: { eu: { endpoints: ['eu-endpoint'], tools: { mcpServers: ['approved'] } } },
        }),
      },
    };
    const turn = createResidencyTurn(allowed, 'eu-endpoint');
    expect(
      filterResidencyTools(allowed, turn, [
        'read_mcp_approved',
        'read_mcp_other',
        String(Constants.mcp_all),
      ]),
    ).toEqual(['read_mcp_approved']);
  });

  it('prevents principal overrides replacing or introducing residency', () => {
    const base = config as AppConfig;
    const override = { config: { residency: { enabled: false } } } as AppConfig;
    expect(withBaseResidency(override, base).config.residency).toBe(base.config.residency);
    expect(withBaseResidency(base, { config: {} } as AppConfig).config.residency).toBeUndefined();
  });

  it.each([
    ['eu-endpoint', 403, 'residency_speech_blocked'],
    [undefined, 400, 'residency_endpoint_required'],
  ])('rejects external speech before execution (%s)', async (endpoint, status, error) => {
    const next = jest.fn();
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await residencySpeechGate({ config, body: { endpoint } }, res as unknown as Response, next);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith({ error });
    expect(next).not.toHaveBeenCalled();
  });
});
