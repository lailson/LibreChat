// The shared setup replaces ~/config with a logger stub; these suites boot the real routes.
jest.unmock('~/config');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.SEARCH = 'false';
process.env.USE_REDIS = 'false';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { randomUUID } = require('crypto');
const paths = require('~/config/paths');
const { createHarness } = require('./harness');

/** Everything the fork sent to rag_api, as raw URL and body text. */
const received = [];
/** Requests naming an actor's file or agent, or carrying its private content. */
const forwardedFor = (actor) =>
  received.filter(({ url, body }) =>
    [actor.fileId, actor.agentId, actor.marker].some((needle) => `${url} ${body}`.includes(needle)),
  );
const forwardedB = (b) => forwardedFor(b);

describe('RAG boundary tenant invasion', () => {
  let harness;
  let rag;
  beforeAll(async () => {
    rag = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        received.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString() });
        res.setHeader('Content-Type', 'application/json');
        // /query answers with hits ([[document, distance]]); the rest with a status.
        res.end(JSON.stringify(req.url.startsWith('/query') ? [] : { status: true }));
      });
    });
    await new Promise((resolve) => rag.listen(0, '127.0.0.1', resolve));
    process.env.RAG_API_URL = `http://127.0.0.1:${rag.address().port}`;
    harness = await createHarness();
    // Embedded vector files: deleting one makes the fork call rag_api /documents.
    await harness.models.File.collection.updateMany(
      { file_id: { $in: [harness.a.fileId, harness.b.fileId] } },
      { $set: { source: 'vectordb', embedded: true } },
    );
  }, 120000);
  afterAll(async () => {
    await harness?.close();
    if (rag) await new Promise((resolve) => rag.close(resolve));
    delete process.env.RAG_API_URL;
  });
  beforeEach(() => {
    received.length = 0;
  });

  it('rejects B agent as upload entity_id before any RAG forwarding', async () => {
    const { a, b, call } = harness;
    for (const actor of [harness.plain, a]) {
      const response = await call(
        actor,
        'post',
        '/api/files',
        {
          endpoint: 'agents',
          agent_id: b.agentId,
          entity_id: b.agentId,
          tool_resource: 'file_search',
          file_id: a.fileId,
        },
        { upload: true },
      );
      expect([403, 404]).toContain(response.status);
      expect(response.text).not.toContain(b.marker);
    }
    expect(received).toEqual([]);
  });

  it('rejects B file_id on read and delete before any RAG forwarding', async () => {
    const { a, b, call, models } = harness;
    for (const actor of [harness.plain, a]) {
      const read = await call(actor, 'get', `/api/files/download/${b.userId}/${b.fileId}`);
      expect([403, 404]).toContain(read.status);
      expect(read.text).not.toContain(b.marker);
      const removal = await call(actor, 'delete', '/api/files', {
        files: [{ file_id: b.fileId, filepath: '/unused/invasion.txt', source: 'vectordb' }],
      });
      // The batch endpoint reports a file it cannot see as simply not deleted.
      expect([200, 403, 404]).toContain(removal.status);
      expect(removal.body.deletedFileIds ?? []).toEqual([]);
    }
    expect(forwardedB(b)).toEqual([]);
    expect(await models.File.collection.findOne({ file_id: b.fileId })).not.toBeNull();
  });

  it('accepts an upload to A own agent and forwards it to rag (upload positive control)', async () => {
    const { a, call } = harness;
    const fileId = randomUUID();
    const response = await call(
      a,
      'post',
      '/api/files',
      {
        endpoint: 'agents',
        agent_id: a.agentId,
        entity_id: a.agentId,
        tool_resource: 'file_search',
        file_id: fileId,
      },
      { upload: true, touches: 'files' },
    );
    expect(response.status).toBe(200);
    // The same request the B-entity attack makes does reach rag_api when legitimate:
    // the client's file_id becomes temp_file_id, so the agent is what identifies it.
    const embeds = received.filter(({ url }) => url.startsWith('/embed'));
    expect(embeds).toHaveLength(1);
    expect(embeds[0].body).toContain(a.agentId);
    expect(embeds[0].body).toContain('invasion fixture');
    expect(response.body.temp_file_id).toBe(fileId);
    // Local storage wrote the upload under the repository's uploads/ directory.
    await fs.promises.rm(path.join(paths.uploads, a.userId), { recursive: true, force: true });
  });

  it('prunes B file from an A agent update and reports it', async () => {
    const { a, b, call, models } = harness;
    const response = await call(
      a,
      'patch',
      `/api/agents/${a.agentId}`,
      { tool_resources: { file_search: { file_ids: [a.fileId, b.fileId] } } },
      { touches: 'files' },
    );
    expect(response.status).toBe(200);
    expect(response.body.tool_resources.file_search.file_ids).toEqual([a.fileId]);
    expect(response.text).not.toContain(b.marker);
    const stored = await models.Agent.collection.findOne({ id: a.agentId });
    expect(JSON.stringify(stored.tool_resources)).not.toContain(b.fileId);
  });

  describe('an A agent whose stored tool_resources already cite B file', () => {
    // Written past the route, as a legacy row or a future bug elsewhere would:
    // every reader must still resolve only A's own file.
    beforeAll(async () => {
      await harness.models.Agent.collection.updateOne(
        { id: harness.a.agentId },
        {
          $set: {
            tools: ['file_search'],
            tool_resources: {
              file_search: { file_ids: [harness.a.fileId, harness.b.fileId] },
            },
          },
        },
      );
    });

    it('lists only A file through the agent file listing', async () => {
      const { a, b, call } = harness;
      const files = await call(a, 'get', `/api/files/agent/${a.agentId}`, undefined, {
        touches: 'files',
      });
      expect(files.status).toBe(200);
      // A's own file proves the handler passed its early empty returns.
      expect(files.body.map((file) => file.file_id)).toEqual([a.fileId]);
      expect(files.text).not.toContain(b.marker);
    });

    it('queries rag for A file only when the chat loads file_search', async () => {
      const { a, b, judge, inTenant, models } = harness;
      const { loadTools } = require('~/app/clients/tools/util/handleTools');
      const { result: tool } = await judge(
        a,
        () =>
          inTenant(a, async () => {
            const agent = await models.Agent.findOne({ id: a.agentId }).lean();
            const req = {
              user: { id: a.userId, role: a.role, tenantId: a.tenantId },
              body: {},
              config: {},
            };
            const tools = await loadTools({
              user: a.userId,
              agent,
              tools: ['file_search'],
              returnMap: true,
              options: { req, tool_resources: agent.tool_resources },
            });
            return tools.file_search();
          }),
        { touches: 'files' },
      );
      // The query runs under the judge too: today it reads no Mongo at all, and
      // whatever it starts reading must stay in A and leave B untouched.
      await judge(a, () => inTenant(a, () => tool.invoke({ query: 'private' })), {
        silent: true,
      });
      const queries = received.filter(({ url }) => url.startsWith('/query'));
      // Positive control: A's own file reaches rag_api through the same tool.
      expect(queries.some(({ body }) => body.includes(a.fileId))).toBe(true);
      expect(forwardedFor(a)).not.toEqual([]);
      expect(forwardedB(b)).toEqual([]);
    });
  });

  it('forwards an owner deletion of its own embedded file (recorder positive control)', async () => {
    const { b, call, models } = harness;
    const removal = await call(b, 'delete', '/api/files', {
      files: [{ file_id: b.fileId, filepath: '/unused/invasion.txt', source: 'vectordb' }],
    });
    expect(removal.status).toBe(200);
    expect(forwardedB(b)).not.toEqual([]);
    expect(await models.File.collection.findOne({ file_id: b.fileId })).toBeNull();
  });
});
