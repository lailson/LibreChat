const { MongoClient } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { auditAgentResponses, auditDatabaseName } = require('../audit-agent-responses');

describe('read-only agent Responses audit', () => {
  let server;
  let client;
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    client = await MongoClient.connect(server.getUri());
  });
  afterAll(async () => {
    await client?.close();
    await server?.stop();
  });
  it('rejects missing and empty agent collections', async () => {
    const db = client.db('empty');
    await expect(auditAgentResponses(db, [])).rejects.toThrow();
    await db.createCollection('agents');
    await expect(auditAgentResponses(db, [])).rejects.toThrow();
  });
  it('lists only catalog matches with explicit false across tenants without writing', async () => {
    const db = client.db('audit');
    const agents = db.collection('agents');
    await agents.insertMany([
      {
        id: 'affected',
        tenantId: 'a',
        model: 'gpt-5.6-luna',
        provider: 'openAI',
        model_parameters: { useResponsesApi: false },
      },
      {
        id: 'enabled',
        tenantId: 'a',
        model: 'gpt-5.6-luna',
        provider: 'openAI',
        model_parameters: { useResponsesApi: true },
      },
      {
        id: 'ordinary',
        tenantId: 'b',
        model: 'gpt-5.4-mini',
        provider: 'openAI',
        model_parameters: { useResponsesApi: false },
      },
      {
        id: 'other-provider',
        tenantId: 'b',
        model: 'gpt-5.6-luna',
        provider: 'anthropic',
        model_parameters: { useResponsesApi: false },
      },
      {
        id: 'second-tenant',
        tenantId: 'b',
        model: 'gpt-5.6-luna',
        provider: 'openAI',
        model_parameters: { useResponsesApi: false },
      },
    ]);
    const before = await agents.find().toArray();
    const result = await auditAgentResponses(db, [
      { preset: { model: 'gpt-5.6-luna', endpoint: 'openAI', useResponsesApi: true } },
    ]);
    expect(result.map((agent) => agent.id)).toEqual(['affected', 'second-tenant']);
    expect(await agents.find().toArray()).toEqual(before);
  });
});

describe('explicit audit database', () => {
  it.each(['mongodb://localhost', 'mongodb://localhost/', 'mongodb://localhost/?authSource=admin'])(
    'rejects missing database: %s',
    (uri) => {
      expect(() => auditDatabaseName(uri)).toThrow('explicit database');
    },
  );
  it('accepts an explicit database with multiple hosts and authSource', () => {
    expect(auditDatabaseName('mongodb://host1,host2/agents-db?authSource=admin')).toBe('agents-db');
  });
});
