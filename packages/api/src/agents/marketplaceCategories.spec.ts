import type { Response } from 'express';
import {
  createMarketplaceTabHandlers,
  slugifyTabValue,
  type MarketplaceTabsDeps,
} from './marketplaceCategories';

/** The handlers receive only what they use: a fake db per case, a fake
 * req/res pair — no express app for unit-level rules (the balanceAdjustments
 * mould). The route wiring (auth, capability) is covered by the client spec
 * and the CI's route-level suites. */

function makeDb(over: Partial<MarketplaceTabsDeps> = {}): MarketplaceTabsDeps & {
  created: Array<Record<string, unknown>>;
  updated: Array<{ value: string; update: Record<string, unknown> }>;
  deleted: string[];
  reassigned: Array<{ from: string; to: string }>;
} {
  const state = {
    created: [] as Array<Record<string, unknown>>,
    updated: [] as Array<{ value: string; update: Record<string, unknown> }>,
    deleted: [] as string[],
    reassigned: [] as Array<{ from: string; to: string }>,
  };
  return {
    findCategoryByValue: async (value) =>
      over.findCategoryByValue ? over.findCategoryByValue(value) : null,
    getAllCategories: async () => over.getAllCategories?.() ?? [{ order: 3 }, { order: 7 }],
    createCategory: async (data) => {
      if (over.createCategory) {
        return over.createCategory(data);
      }
      state.created.push(data);
      return data;
    },
    updateCategory: async (value, update) => {
      if (over.updateCategory) {
        return over.updateCategory(value, update);
      }
      state.updated.push({ value, update });
      return { value, ...update };
    },
    deleteCategory: async (value) => {
      if (over.deleteCategory) {
        return over.deleteCategory(value);
      }
      state.deleted.push(value);
      return true;
    },
    countAgentsByCategory: async (value) => over.countAgentsByCategory?.(value) ?? 0,
    reassignOrphanAgents: async (fromValue, toValue) => {
      state.reassigned.push({ from: fromValue, to: toValue });
      return over.reassignOrphanAgents?.(fromValue, toValue) ?? 1;
    },
    ...state,
  };
}

function makeRes(): Response & { body: unknown; statusCode: number } {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res as unknown as Response & { body: unknown; statusCode: number };
}

function makeReq(body?: unknown, params?: Record<string, string>) {
  return { body, params } as unknown as Parameters<
    ReturnType<typeof createMarketplaceTabHandlers>['createTab']
  >[0];
}

describe('slugifyTabValue', () => {
  it('slugs a label with diacritics and spaces', () => {
    expect(slugifyTabValue('  Atendimento Jurídico ')).toBe('atendimento-juridico');
  });
});

describe('createMarketplaceTabHandlers.createTab', () => {
  it('refuses a missing or oversized label (400 TAB_NAME_REQUIRED)', async () => {
    const handlers = createMarketplaceTabHandlers(makeDb());
    for (const label of [undefined, '', '   ', 'x'.repeat(61)]) {
      const res = makeRes();
      await handlers.createTab(makeReq({ label }), res);
      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({ code: 'TAB_NAME_REQUIRED' });
    }
  });

  it('refuses a reserved value (409 TAB_RESERVED)', async () => {
    const handlers = createMarketplaceTabHandlers(makeDb());
    for (const value of ['all', 'promoted']) {
      const res = makeRes();
      await handlers.createTab(makeReq({ label: 'Nova aba', value }), res);
      expect(res.statusCode).toBe(409);
      expect(res.body).toMatchObject({ code: 'TAB_RESERVED' });
    }
  });

  it('refuses an invalid value (400 TAB_VALUE_INVALID)', async () => {
    const handlers = createMarketplaceTabHandlers(makeDb());
    const res = makeRes();
    await handlers.createTab(makeReq({ label: 'Aba', value: 'Invalid Value!' }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'TAB_VALUE_INVALID' });
  });

  it('lowercases a provided value on the happy path', async () => {
    const db = makeDb();
    const res = makeRes();
    await createMarketplaceTabHandlers(db).createTab(
      makeReq({ label: 'Jurídico', value: 'Juridico' }),
      res,
    );
    expect(res.statusCode).toBe(201);
    expect(db.created[0]).toMatchObject({ value: 'juridico' });
  });

  it('maps an unexpected db failure to 500 INTERNAL (not a 400)', async () => {
    const handlers = createMarketplaceTabHandlers(
      makeDb({
        findCategoryByValue: async () => {
          throw new Error('connection lost');
        },
      }),
    );
    const res = makeRes();
    await handlers.createTab(makeReq({ label: 'Aba' }), res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ code: 'INTERNAL' });
  });

  it('refuses an oversized description on create (400)', async () => {
    const handlers = createMarketplaceTabHandlers(makeDb());
    const res = makeRes();
    await handlers.createTab(makeReq({ label: 'Aba', description: 'x'.repeat(281) }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('refuses a duplicate value (409 TAB_EXISTS)', async () => {
    const handlers = createMarketplaceTabHandlers(
      makeDb({ findCategoryByValue: async () => ({ value: 'juridico', custom: true }) }),
    );
    const res = makeRes();
    await handlers.createTab(makeReq({ label: 'Jurídico' }), res);
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: 'TAB_EXISTS' });
  });

  it('maps a unique-index race to the same 409', async () => {
    const handlers = createMarketplaceTabHandlers(
      makeDb({
        createCategory: async () => {
          throw Object.assign(new Error('E11000'), { code: 11000 });
        },
      }),
    );
    const res = makeRes();
    await handlers.createTab(makeReq({ label: 'Jurídico' }), res);
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: 'TAB_EXISTS' });
  });

  it('creates the tab slugged from the label, after the last order', async () => {
    const db = makeDb();
    const res = makeRes();
    await createMarketplaceTabHandlers(db).createTab(
      makeReq({ label: 'Atendimento Jurídico', description: ' Contracts and suits' }),
      res,
    );
    expect(res.statusCode).toBe(201);
    expect(db.created[0]).toMatchObject({
      value: 'atendimento-juridico',
      label: 'Atendimento Jurídico',
      description: 'Contracts and suits',
      order: 8,
      isActive: true,
      custom: true,
    });
  });
});

describe('createMarketplaceTabHandlers.updateTab', () => {
  it('404s an unknown tab and lowercases the param', async () => {
    const handlers = createMarketplaceTabHandlers(makeDb());
    const res = makeRes();
    await handlers.updateTab(makeReq({ label: 'X' }, { value: 'Juridico' }), res);
    expect(res.statusCode).toBe(404);
    expect(res.body).toMatchObject({ code: 'TAB_NOT_FOUND' });
  });

  it('403s a built-in tab (TAB_BUILTIN)', async () => {
    const handlers = createMarketplaceTabHandlers(
      makeDb({ findCategoryByValue: async () => ({ value: 'hr', custom: false }) }),
    );
    const res = makeRes();
    await handlers.updateTab(makeReq({ label: 'X' }, { value: 'hr' }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ code: 'TAB_BUILTIN' });
  });

  it('updates a custom tab', async () => {
    const db = makeDb({
      findCategoryByValue: async () => ({ value: 'juridico', custom: true }),
    });
    const res = makeRes();
    await createMarketplaceTabHandlers(db).updateTab(
      makeReq({ description: ' Nova descrição ' }, { value: 'JURIDICO' }),
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(db.updated[0]).toEqual({ value: 'juridico', update: { description: 'Nova descrição' } });
  });
});

describe('createMarketplaceTabHandlers.deleteTab', () => {
  const custom = { findCategoryByValue: async () => ({ value: 'juridico', custom: true }) };

  it('409s while the tab still groups agents (TAB_HAS_AGENTS)', async () => {
    const res = makeRes();
    await createMarketplaceTabHandlers(
      makeDb({ ...custom, countAgentsByCategory: async () => 2 }),
    ).deleteTab(makeReq(undefined, { value: 'juridico' }), res);
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: 'TAB_HAS_AGENTS' });
  });

  it('deletes an empty custom tab', async () => {
    const db = makeDb(custom);
    const res = makeRes();
    await createMarketplaceTabHandlers(db).deleteTab(
      makeReq(undefined, { value: 'juridico' }),
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(db.deleted).toEqual(['juridico']);
  });

  it('moves raced agents to general instead of orphaning them', async () => {
    // The race: the guard's count sees an empty tab, the post-delete
    // count sees the agent that landed in between.
    let counts = 0;
    const db = makeDb({
      ...custom,
      countAgentsByCategory: async () => (counts++ === 0 ? 0 : 1),
    });
    const res = makeRes();
    await createMarketplaceTabHandlers(db).deleteTab(
      makeReq(undefined, { value: 'juridico' }),
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(db.reassigned).toEqual([{ from: 'juridico', to: 'general' }]);
  });
});
