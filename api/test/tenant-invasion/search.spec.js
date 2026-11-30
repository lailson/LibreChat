// The shared setup replaces ~/config with a logger stub; these suites boot the real routes.
jest.unmock('~/config');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.SEARCH = 'true';
process.env.USE_REDIS = 'false';

const { MeiliSearch } = require('meilisearch');
const { createHarness } = require('./harness');

/** A cold Meili container can take longer than the client's 5 s default on its first task. */
const TASK_TIMEOUT = { timeOutMs: 30000 };

/** Index both tenants' rows the way indexSync does: one shared index per collection. */
async function seedIndex(client, name, primaryKey, documents) {
  const index = client.index(name);
  const settings = await index.updateFilterableAttributes(['user']);
  await client.waitForTask(settings.taskUid, TASK_TIMEOUT);
  const added = await client.waitForTask(
    (await index.addDocuments(documents, { primaryKey })).taskUid,
    TASK_TIMEOUT,
  );
  if (added.status !== 'succeeded') {
    throw new Error(`Meili fixture indexing failed for ${name}`);
  }
}

describe('real Meili cross-tenant search', () => {
  let harness;

  beforeAll(async () => {
    if (!process.env.MEILI_HOST || !process.env.MEILI_MASTER_KEY) {
      throw new Error('This suite requires the isolated CI Meili service');
    }
    const client = new MeiliSearch({
      host: process.env.MEILI_HOST,
      apiKey: process.env.MEILI_MASTER_KEY,
    });
    if ((await client.health()).status !== 'available') {
      throw new Error('Meili service unavailable');
    }
    harness = await createHarness();
    const actors = [harness.a, harness.b];
    await seedIndex(
      client,
      'messages',
      'messageId',
      actors.map((actor) => ({
        messageId: actor.messageId,
        conversationId: actor.conversationId,
        user: actor.userId,
        text: actor.marker,
      })),
    );
    await seedIndex(
      client,
      'convos',
      'conversationId',
      actors.map((actor) => ({
        conversationId: actor.conversationId,
        user: actor.userId,
        title: actor.marker,
      })),
    );
  }, 120000);

  afterAll(async () => {
    await harness?.close();
  });

  describe.each([
    ['messages', (term) => `/api/messages?search=${encodeURIComponent(term)}`],
    ['conversations', (term) => `/api/convos?search=${encodeURIComponent(term)}`],
  ])('%s search', (_name, url) => {
    it.each(['', '"'])('never returns B to A, exact-term delimiter %s', async (quote) => {
      const { a, b, call } = harness;
      const term = `${quote}${b.marker}${quote}`;
      const own = await call(b, 'get', url(term));
      expect(own.status).toBe(200);
      expect(own.text).toContain(b.conversationId);
      // Search works for A too, so an empty attack result is not a broken search.
      expect((await call(a, 'get', url(`${quote}${a.marker}${quote}`))).text).toContain(
        a.conversationId,
      );
      for (const actor of [harness.plain, a]) {
        const attack = await call(actor, 'get', url(term));
        expect(attack.status).toBe(200);
        expect(attack.text).not.toContain(b.marker);
        expect(attack.text).not.toContain(b.conversationId);
      }
    });
  });
});
