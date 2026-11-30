// The shared setup replaces ~/config with a logger stub; these suites boot the real routes.
jest.unmock('~/config');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.SEARCH = 'false';
process.env.USE_REDIS = 'false';

const http = require('http');
const { createHarness } = require('./harness');

/** Everything the fork sent to rag_api, as raw URL and body text. */
const received = [];
const forwardedB = (b) =>
  received.filter(
    (entry) => `${entry.url} ${entry.body}`.includes(b.fileId) || entry.body.includes(b.agentId),
  );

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
        res.end(JSON.stringify({ status: true }));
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
        true,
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

  it('never resolves B file cited as context on an A agent', async () => {
    const { a, b, call } = harness;
    await call(a, 'patch', `/api/agents/${a.agentId}`, {
      tool_resources: { file_search: { file_ids: [b.fileId] } },
    });
    const files = await call(a, 'get', `/api/files/agent/${a.agentId}`);
    expect(files.text).not.toContain(b.marker);
    expect(forwardedB(b)).toEqual([]);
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
