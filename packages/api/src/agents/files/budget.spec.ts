import { resolveFileContextBudget } from './budget';

const countChars = (text: string) => text.length;

describe('resolveFileContextBudget', () => {
  it('sizes the shared text for the primary agent and passes the smallest other window apart', async () => {
    const budget = await resolveFileContextBudget({
      maxContextTokens: 1_000_000,
      agent: { maxContextTokens: 1_000_000 },
      agents: [{ maxContextTokens: 30_400 }, { maxContextTokens: 180_000 }, {}],
      tokenCountFn: countChars,
    });

    expect(budget).toMatchObject({ maxContextTokens: 1_000_000, recipientContextTokens: 30_400 });
  });

  it("falls back to the primary agent's own window when the client has none", async () => {
    const budget = await resolveFileContextBudget({
      agent: { maxContextTokens: 200_000 },
      tokenCountFn: countChars,
    });

    expect(budget).toMatchObject({ maxContextTokens: 200_000, recipientContextTokens: undefined });
  });
});
