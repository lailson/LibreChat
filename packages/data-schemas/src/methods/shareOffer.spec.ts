import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createShareOfferMethods, ShareOfferRollbackError } from './shareOffer';
import { tenantStorage } from '~/config/tenantContext';
import { createAclEntryMethods } from './aclEntry';
import { createModels } from '~/models';
import { createMethods } from './index';

let server: MongoMemoryServer;
let models: ReturnType<typeof createModels>;
let methods: ReturnType<typeof createShareOfferMethods>;
const tenant = <T>(id: string, run: () => Promise<T>) => tenantStorage.run({ tenantId: id }, run);

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  models = createModels(mongoose);
  await Promise.all([models.ShareOffer.init(), models.ShareGrant.init()]);
  methods = createShareOfferMethods(mongoose);
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

async function offer() {
  return tenant('a', () =>
    new models.ShareOffer({
      resourceType: 'agent',
      resourceId: new mongoose.Types.ObjectId(),
      recipientId: new mongoose.Types.ObjectId(),
      senderId: new mongoose.Types.ObjectId(),
      requestedRoleId: new mongoose.Types.ObjectId(),
      status: 'pending',
    }).save(),
  );
}

it('limits inbox reads to pending offers for the recipient and tenant', async () => {
  const doc = await offer();
  const recipientId = String(doc.recipientId);
  const id = String(doc._id);
  expect(await tenant('a', () => methods.findShareOffer(id))).toMatchObject({
    id,
    recipientId,
    status: 'pending',
    version: 0,
  });
  expect(await tenant('b', () => methods.findShareOffer(id))).toBeNull();
  expect(await tenant('b', () => methods.listShareOfferInbox({ recipientId, limit: 10 }))).toEqual(
    [],
  );
  expect(await tenant('a', () => methods.listShareOfferInbox({ recipientId, limit: 10 }))).toEqual([
    expect.objectContaining({ id }),
  ]);
  await tenant('a', () =>
    methods.decideShareOffer({ offerId: id, recipientId, version: 0, decision: 'declined' }),
  );
  expect(await tenant('a', () => methods.listShareOfferInbox({ recipientId, limit: 10 }))).toEqual(
    [],
  );
  await expect(
    tenant('a', () => methods.listShareOfferInbox({ recipientId, limit: 0 })),
  ).rejects.toThrow();
});

it('pages the inbox newest first by creation time and id, without skipping ties', async () => {
  const recipientId = new mongoose.Types.ObjectId();
  const createdAt = new Date('2030-01-01T00:00:00Z');
  const docs = await tenant('a', () =>
    models.ShareOffer.insertMany(
      [0, 0, 0, 1, 2].map((offset) => ({
        resourceType: 'agent',
        resourceId: new mongoose.Types.ObjectId(),
        recipientId,
        senderId: new mongoose.Types.ObjectId(),
        requestedRoleId: new mongoose.Types.ObjectId(),
        status: 'pending',
        createdAt: new Date(createdAt.getTime() - offset * 1000),
      })),
    ),
  );
  const expected = [...docs]
    .sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() || String(b._id).localeCompare(String(a._id)),
    )
    .map((doc) => String(doc._id));
  const seen: string[] = [];
  let before: { createdAt: Date; id: string } | undefined;
  for (;;) {
    const page = await tenant('a', () =>
      methods.listShareOfferInbox({ recipientId: String(recipientId), limit: 2, before }),
    );
    seen.push(...page.map((item) => item.id));
    if (page.length < 2) break;
    const last = page[page.length - 1];
    before = { createdAt: last.createdAt, id: last.id };
  }
  expect(seen).toEqual(expected);
});

it('invalidates prompt access after accepting and revoking, including retries', async () => {
  const invalidate = jest.fn().mockResolvedValue(undefined);
  const withInvalidation = createShareOfferMethods(mongoose, invalidate);
  const doc = await tenant('a', () =>
    new models.ShareOffer({
      resourceType: 'promptGroup',
      resourceId: new mongoose.Types.ObjectId(),
      recipientId: new mongoose.Types.ObjectId(),
      senderId: new mongoose.Types.ObjectId(),
      requestedRoleId: new mongoose.Types.ObjectId(),
      status: 'pending',
    }).save(),
  );
  const accept = {
    offerId: String(doc._id),
    recipientId: String(doc.recipientId),
    version: 0,
    permBits: 1 as const,
  };
  await tenant('a', () => withInvalidation.acceptShareOffer(accept));
  await tenant('a', () => withInvalidation.acceptShareOffer(accept));
  await tenant('a', () =>
    withInvalidation.revokeShareOffer({ offerId: accept.offerId, version: 1 }),
  );
  await tenant('a', () =>
    withInvalidation.revokeShareOffer({ offerId: accept.offerId, version: 1 }),
  );
  expect(invalidate).toHaveBeenCalledTimes(4);
});

it('accepts once on standalone and recovers an interrupted grant upsert', async () => {
  const doc = await offer();
  const args = {
    offerId: String(doc._id),
    recipientId: String(doc.recipientId),
    version: 0,
    permBits: 3 as const,
  };
  await tenant('a', () =>
    models.ShareOffer.updateOne(
      { _id: doc._id, version: 0, status: 'pending' },
      { $set: { status: 'accepted', grantedPermBits: 3 }, $inc: { version: 1 } },
    ).exec(),
  );
  expect(await tenant('a', () => methods.acceptShareOffer(args))).toEqual({
    ok: true,
    status: 'accepted',
  });
  expect(await tenant('a', () => methods.acceptShareOffer(args))).toEqual({
    ok: true,
    status: 'accepted',
  });
  expect(
    await tenant('a', () => models.ShareGrant.countDocuments({ offerId: doc._id }).exec()),
  ).toBe(2);
  expect(
    await tenant('a', () =>
      methods.findActiveShareGrants({
        recipientId: args.recipientId,
        resourceType: 'agent',
        resourceIds: [String(doc.resourceId)],
      }),
    ),
  ).toEqual([{ resourceId: String(doc.resourceId), permBits: 3 }]);
  expect(
    await tenant('b', () =>
      methods.findActiveShareGrants({
        recipientId: args.recipientId,
        resourceType: 'agent',
        resourceIds: [String(doc.resourceId)],
      }),
    ),
  ).toEqual([]);
});

it('never treats a grant as authority after revocation even when cleanup was interrupted', async () => {
  const doc = await offer();
  const args = {
    offerId: String(doc._id),
    recipientId: String(doc.recipientId),
    version: 0,
    permBits: 1 as const,
  };
  await tenant('a', () => methods.acceptShareOffer(args));
  await tenant('a', () =>
    models.ShareOffer.updateOne(
      { _id: doc._id, version: 1 },
      { $set: { status: 'revoked' }, $inc: { version: 1 } },
    ).exec(),
  );
  const query = {
    recipientId: args.recipientId,
    resourceType: 'agent' as const,
    resourceIds: [String(doc.resourceId)],
  };
  expect(await tenant('a', () => methods.findActiveShareGrants(query))).toEqual([]);
  expect(
    await tenant('a', () => methods.revokeShareOffer({ offerId: args.offerId, version: 1 })),
  ).toEqual({ ok: true, status: 'revoked' });
  expect(
    (await tenant('a', () => models.ShareGrant.findOne({ offerId: doc._id }).lean().exec()))
      ?.revokedAt,
  ).toBeDefined();
});

it('uses the observed version to resolve competing decisions', async () => {
  const doc = await offer();
  const args = {
    offerId: String(doc._id),
    recipientId: String(doc.recipientId),
    version: 0,
    permBits: 1 as const,
  };
  const results = await Promise.all([
    tenant('a', () => methods.acceptShareOffer(args)),
    tenant('a', () => methods.revokeShareOffer({ offerId: args.offerId, version: 0 })),
  ]);
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  const current = await tenant('a', () => models.ShareOffer.findById(doc._id).lean().exec());
  const grants = await tenant('a', () =>
    methods.findActiveShareGrants({
      recipientId: args.recipientId,
      resourceType: 'agent',
      resourceIds: [String(doc.resourceId)],
    }),
  );
  expect(grants.length).toBe(current?.status === 'accepted' ? 1 : 0);
});

it('reconciles a late grant after revocation without restoring access', async () => {
  const doc = await offer();
  const id = String(doc._id);
  await tenant('a', () =>
    models.ShareOffer.updateOne(
      { _id: doc._id },
      { $set: { status: 'revoked', grantedPermBits: 1 }, $inc: { version: 2 } },
    ).exec(),
  );
  await tenant('a', () =>
    new models.ShareGrant({
      offerId: doc._id,
      resourceType: doc.resourceType,
      resourceId: doc.resourceId,
      recipientId: doc.recipientId,
      senderId: doc.senderId,
      permBits: 1,
    }).save(),
  );
  const query = {
    recipientId: String(doc.recipientId),
    resourceType: 'agent' as const,
    resourceIds: [String(doc.resourceId)],
  };
  expect(await tenant('a', () => methods.findActiveShareGrants(query))).toEqual([]);
  await tenant('a', () => methods.reconcileShareOffer(id));
  expect(
    (await tenant('a', () => models.ShareGrant.findOne({ offerId: doc._id }).lean().exec()))
      ?.revokedAt,
  ).toBeDefined();
});

it('recovers accepted offers in bounded batches after a restart', async () => {
  const doc = await offer();
  await tenant('a', () =>
    models.ShareOffer.updateOne(
      { _id: doc._id },
      { $set: { status: 'accepted', grantedPermBits: 1 }, $inc: { version: 1 } },
    ).exec(),
  );
  let cursor: string | null = null;
  do {
    cursor = await tenant('a', () =>
      methods.recoverShareOffers({ afterId: cursor ?? undefined, limit: 2 }),
    );
  } while (cursor);
  expect(
    await tenant('a', () => models.ShareGrant.countDocuments({ offerId: doc._id }).exec()),
  ).toBe(2);
  expect(await mongoose.connection.db!.admin().command({ hello: 1 })).not.toHaveProperty('setName');
});

it('does not grant access from a concurrent idempotent accept in another tenant', async () => {
  const doc = await offer();
  const args = {
    offerId: String(doc._id),
    recipientId: String(doc.recipientId),
    version: 0,
    permBits: 1 as const,
  };
  const outcomes = await Promise.all(
    Array.from({ length: 8 }, () => tenant('a', () => methods.acceptShareOffer(args))),
  );
  expect(outcomes.every((result) => result.ok)).toBe(true);
  expect(
    await tenant('a', () => models.ShareGrant.countDocuments({ offerId: doc._id }).exec()),
  ).toBe(2);
  expect(await tenant('b', () => methods.acceptShareOffer(args))).toEqual({
    ok: false,
    error: { code: 'NOT_FOUND' },
  });
});

it('unions independent legacy rights and both agent grant types without deleting legacy access', async () => {
  const doc = await offer();
  const acl = createAclEntryMethods(mongoose);
  const principals = [{ principalType: 'user', principalId: doc.recipientId }];
  const resource = String(doc.resourceId);
  await tenant('a', () =>
    acl.grantPermission('user', doc.recipientId, 'agent', doc.resourceId, 16),
  );
  expect(await tenant('a', () => acl.hasPermission(principals, 'agent', resource, 1))).toBe(false);
  const args = {
    offerId: String(doc._id),
    recipientId: String(doc.recipientId),
    version: 0,
    permBits: 3 as const,
  };
  await tenant('a', () => methods.acceptShareOffer(args));
  for (const type of ['agent', 'remoteAgent']) {
    expect(await tenant('a', () => acl.hasPermission(principals, type, resource, 3))).toBe(true);
    expect(
      await tenant('a', () => acl.findAccessibleResources(principals, type, 1, [doc.resourceId])),
    ).toEqual([doc.resourceId]);
    expect(
      (
        await tenant('a', () =>
          acl.getEffectivePermissionsForResources(principals, type, [resource]),
        )
      ).get(resource),
    ).toBe(type === 'agent' ? 19 : 3);
  }
  expect(await tenant('a', () => acl.getEffectivePermissions(principals, 'agent', resource))).toBe(
    19,
  );
  expect(await tenant('a', () => acl.hasPermission(principals, 'agent', resource, 17))).toBe(false);
  await tenant('a', () => methods.revokeShareOffer({ offerId: args.offerId, version: 1 }));
  expect(await tenant('a', () => acl.hasPermission(principals, 'remoteAgent', resource, 1))).toBe(
    false,
  );
  expect(await tenant('a', () => acl.getEffectivePermissions(principals, 'agent', resource))).toBe(
    16,
  );
});

it('stops counting accepted grants while the flag is off and restores them when it is on', async () => {
  const doc = await offer();
  let enabled = true;
  const acl = createAclEntryMethods(mongoose, { isShareGrantsEnabled: async () => enabled });
  const principals = [{ principalType: 'user', principalId: doc.recipientId }];
  const resource = String(doc.resourceId);
  await tenant('a', () =>
    methods.acceptShareOffer({
      offerId: String(doc._id),
      recipientId: String(doc.recipientId),
      version: 0,
      permBits: 1,
    }),
  );
  const access = () =>
    tenant('a', async () => [
      await acl.hasPermission(principals, 'agent', resource, 1),
      await acl.getEffectivePermissions(principals, 'remoteAgent', resource),
      (await acl.getEffectivePermissionsForResources(principals, 'agent', [resource])).get(
        resource,
      ) ?? 0,
      (await acl.findAccessibleResources(principals, 'agent', 1, [doc.resourceId])).length,
    ]);
  expect(await access()).toEqual([true, 1, 1, 1]);
  enabled = false;
  expect(await access()).toEqual([false, 0, 0, 0]);
  enabled = true;
  expect(await access()).toEqual([true, 1, 1, 1]);
  const failing = createAclEntryMethods(mongoose, {
    isShareGrantsEnabled: () => Promise.reject(new Error('config unavailable')),
  });
  expect(await tenant('a', () => failing.hasPermission(principals, 'agent', resource, 1))).toBe(
    false,
  );
});

it('treats duplicate offers as conflicts and supports defer and decline without a grant', async () => {
  const data = {
    resourceType: 'promptGroup' as const,
    resourceId: String(new mongoose.Types.ObjectId()),
    recipientId: String(new mongoose.Types.ObjectId()),
    senderId: String(new mongoose.Types.ObjectId()),
    requestedRoleId: String(new mongoose.Types.ObjectId()),
  };
  const first = await tenant('a', () => methods.createShareOffer(data));
  expect(first.ok).toBe(true);
  if (!first.ok) throw new Error('Offer creation failed');
  expect(await tenant('a', () => methods.createShareOffer(data))).toEqual({
    ok: false,
    error: { code: 'CONFLICT' },
  });
  const remindAt = new Date('2030-01-02T00:00:00Z');
  const defer = {
    offerId: first.offerId,
    recipientId: data.recipientId,
    version: 0,
    decision: 'deferred' as const,
    remindAt,
  };
  expect(await tenant('a', () => methods.decideShareOffer(defer))).toEqual({
    ok: true,
    status: 'deferred',
  });
  expect(await tenant('a', () => methods.decideShareOffer(defer))).toEqual({
    ok: true,
    status: 'deferred',
  });
  expect(
    await tenant('a', () =>
      methods.decideShareOffer({ ...defer, version: 1, decision: 'declined' }),
    ),
  ).toEqual({ ok: true, status: 'declined' });
  expect(
    await tenant('a', () => models.ShareGrant.countDocuments({ offerId: first.offerId }).exec()),
  ).toBe(0);
  expect((await tenant('a', () => methods.createShareOffer(data))).ok).toBe(true);
});

it('records direct grants with an unread notice and rejects silent role changes', async () => {
  const data = {
    resourceType: 'agent' as const,
    resourceId: String(new mongoose.Types.ObjectId()),
    recipientId: String(new mongoose.Types.ObjectId()),
    senderId: String(new mongoose.Types.ObjectId()),
    requestedRoleId: String(new mongoose.Types.ObjectId()),
    permBits: 1 as const,
  };
  const direct = await tenant('a', () => methods.createAdminDirectShareOffer(data));
  expect(direct.ok).toBe(true);
  if (!direct.ok) throw new Error('Direct grant creation failed');
  const stored = await tenant('a', () => models.ShareOffer.findById(direct.offerId).lean().exec());
  expect(stored?.status).toBe('admin_direct');
  expect(stored?.notificationReadAt).toBeUndefined();
  expect(
    await tenant('a', () => methods.createAdminDirectShareOffer({ ...data, permBits: 3 })),
  ).toEqual({ ok: false, error: { code: 'CONFLICT' } });
  expect(
    await tenant('a', () => methods.revokeShareOffer({ offerId: direct.offerId, version: 0 })),
  ).toEqual({ ok: true, status: 'revoked' });
  expect(
    (await tenant('a', () => methods.createAdminDirectShareOffer({ ...data, permBits: 3 }))).ok,
  ).toBe(true);
});

describe('direct grants that fail part way', () => {
  const input = () => ({
    resourceType: 'agent' as const,
    resourceId: String(new mongoose.Types.ObjectId()),
    recipientId: String(new mongoose.Types.ObjectId()),
    senderId: String(new mongoose.Types.ObjectId()),
    requestedRoleId: String(new mongoose.Types.ObjectId()),
    permBits: 1 as const,
  });

  it('writes nothing when the hook before the grant throws', async () => {
    const data = input();
    let hookedId: string | undefined;
    await expect(
      tenant('a', () =>
        methods.createAdminDirectShareOffer({
          ...data,
          beforeGrant: async (offerId) => {
            hookedId = offerId;
            throw new Error('audit down');
          },
        }),
      ),
    ).rejects.toThrow('audit down');
    expect(hookedId).toMatch(/^[a-f0-9]{24}$/);
    expect(
      await tenant('a', () => models.ShareOffer.countDocuments({ _id: hookedId }).exec()),
    ).toBe(0);
    expect(
      await tenant('a', () => models.ShareGrant.countDocuments({ offerId: hookedId }).exec()),
    ).toBe(0);
  });

  it('withdraws the offer and the grant rows already written, whatever the version', async () => {
    const data = input();
    let offerId = '';
    const original = models.ShareGrant.updateOne.bind(models.ShareGrant);
    const spy = jest.spyOn(models.ShareGrant, 'updateOne').mockImplementation(((
      filter: { resourceType?: string },
      ...rest: unknown[]
    ) => {
      if (filter?.resourceType === 'remoteAgent') {
        return Promise.reject(new Error('partial grant'));
      }
      return (original as (...args: unknown[]) => unknown)(filter, ...rest);
    }) as unknown as typeof models.ShareGrant.updateOne);
    await expect(
      tenant('a', () =>
        methods.createAdminDirectShareOffer({
          ...data,
          beforeGrant: async (id) => {
            offerId = id;
          },
        }),
      ),
    ).rejects.toThrow('partial grant');
    spy.mockRestore();
    const stored = await tenant('a', () => models.ShareOffer.findById(offerId).lean().exec());
    expect(stored).toMatchObject({ status: 'revoked', version: 1 });
    const grants = await tenant('a', () => models.ShareGrant.find({ offerId }).lean().exec());
    expect(grants.length).toBeGreaterThan(0);
    expect(grants.every((grant) => grant.revokedAt instanceof Date)).toBe(true);
  });

  it('says so when the partial grant cannot be withdrawn either', async () => {
    const data = input();
    let offerId = '';
    const original = models.ShareGrant.updateOne.bind(models.ShareGrant);
    const grantSpy = jest.spyOn(models.ShareGrant, 'updateOne').mockImplementation(((
      filter: { resourceType?: string },
      ...rest: unknown[]
    ) => {
      if (filter?.resourceType === 'remoteAgent') {
        return Promise.reject(new Error('partial grant'));
      }
      return (original as (...args: unknown[]) => unknown)(filter, ...rest);
    }) as unknown as typeof models.ShareGrant.updateOne);
    const offerSpy = jest
      .spyOn(models.ShareOffer, 'updateOne')
      .mockImplementation((() =>
        Promise.reject(new Error('db down'))) as unknown as typeof models.ShareOffer.updateOne);
    const result = tenant('a', () =>
      methods.createAdminDirectShareOffer({
        ...data,
        beforeGrant: async (id) => {
          offerId = id;
        },
      }),
    );
    await expect(result).rejects.toBeInstanceOf(ShareOfferRollbackError);
    await expect(result).rejects.toMatchObject({ offerId });
    grantSpy.mockRestore();
    offerSpy.mockRestore();
    const stored = await tenant('a', () => models.ShareOffer.findById(offerId).lean().exec());
    expect(stored).toMatchObject({ status: 'admin_direct' });
  });

  describe('when the prompt access cache cannot be invalidated', () => {
    const failingCache = () =>
      createShareOfferMethods(mongoose, async () => {
        throw new Error('cache down');
      });
    const promptInput = () => ({ ...input(), resourceType: 'promptGroup' as const });

    it('still reports a direct grant that is live as created', async () => {
      const result = await tenant('a', () =>
        failingCache().createAdminDirectShareOffer(promptInput()),
      );
      expect(result.ok).toBe(true);
      const offerId = result.ok ? result.offerId : '';
      const grant = await tenant('a', () => models.ShareGrant.findOne({ offerId }).lean().exec());
      expect(grant).toMatchObject({ permBits: 1 });
      expect(grant?.revokedAt).toBeUndefined();
    });

    it('lets a failed rollback win over the cache error', async () => {
      const grantSpy = jest
        .spyOn(models.ShareGrant, 'updateOne')
        .mockImplementation((() =>
          Promise.reject(
            new Error('grant down'),
          )) as unknown as typeof models.ShareGrant.updateOne);
      const offerSpy = jest
        .spyOn(models.ShareOffer, 'updateOne')
        .mockImplementation((() =>
          Promise.reject(new Error('db down'))) as unknown as typeof models.ShareOffer.updateOne);
      const result = tenant('a', () => failingCache().createAdminDirectShareOffer(promptInput()));
      await expect(result).rejects.toBeInstanceOf(ShareOfferRollbackError);
      grantSpy.mockRestore();
      offerSpy.mockRestore();
    });

    it('keeps the grant error when the rollback succeeds', async () => {
      const grantSpy = jest
        .spyOn(models.ShareGrant, 'updateOne')
        .mockImplementation((() =>
          Promise.reject(
            new Error('grant down'),
          )) as unknown as typeof models.ShareGrant.updateOne);
      const result = tenant('a', () => failingCache().createAdminDirectShareOffer(promptInput()));
      await expect(result).rejects.toThrow('grant down');
      grantSpy.mockRestore();
    });
  });
});

it.each([1, 3] as const)(
  'retains unscoped legacy compatibility for agent grant bits %i',
  async (permBits) => {
    const doc = await new models.ShareOffer({
      resourceType: 'agent',
      resourceId: new mongoose.Types.ObjectId(),
      recipientId: new mongoose.Types.ObjectId(),
      senderId: new mongoose.Types.ObjectId(),
      requestedRoleId: new mongoose.Types.ObjectId(),
      status: 'pending',
    }).save();
    const args = {
      offerId: String(doc._id),
      recipientId: String(doc.recipientId),
      version: 0,
      permBits,
    };
    expect(await methods.acceptShareOffer(args)).toEqual({ ok: true, status: 'accepted' });
    const query = {
      recipientId: args.recipientId,
      resourceType: 'remoteAgent' as const,
      resourceIds: [String(doc.resourceId)],
    };
    expect(await methods.findActiveShareGrants(query)).toEqual([
      { resourceId: String(doc.resourceId), permBits },
    ]);
    await methods.revokeShareOffer({ offerId: args.offerId, version: 1 });
    expect(await methods.findActiveShareGrants(query)).toEqual([]);
  },
);

it('refuses cross-tenant recovery rather than creating an unscoped grant', async () => {
  const doc = await offer();
  await tenant('a', () =>
    models.ShareOffer.updateOne(
      { _id: doc._id },
      { $set: { status: 'accepted', grantedPermBits: 1 }, $inc: { version: 1 } },
    ).exec(),
  );
  await expect(methods.reconcileShareOffer(String(doc._id))).rejects.toThrow(
    'requires its tenant context',
  );
  expect(
    await tenant('a', () => models.ShareGrant.countDocuments({ offerId: doc._id }).exec()),
  ).toBe(0);
  await tenant('a', () => methods.reconcileShareOffer(String(doc._id)));
  expect(
    await tenant('a', () => models.ShareGrant.countDocuments({ offerId: doc._id }).exec()),
  ).toBe(2);
});

it('stamps the current tenant and ignores untrusted offer state on creation', async () => {
  const input = {
    resourceType: 'promptGroup' as const,
    resourceId: String(new mongoose.Types.ObjectId()),
    recipientId: String(new mongoose.Types.ObjectId()),
    senderId: String(new mongoose.Types.ObjectId()),
    requestedRoleId: String(new mongoose.Types.ObjectId()),
    tenantId: 'b',
    status: 'accepted',
    grantedPermBits: 3,
  };
  const created = await tenant('a', () => methods.createShareOffer(input));
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error('Offer creation failed');
  const stored = await tenant('a', () => models.ShareOffer.findById(created.offerId).lean().exec());
  expect(stored).toMatchObject({ tenantId: 'a', status: 'pending', version: 0 });
  expect(stored?.grantedPermBits).toBeUndefined();
});

it('recovers one tenant without creating grants for another tenant', async () => {
  const makeAccepted = (id: string) =>
    tenant(id, () =>
      new models.ShareOffer({
        resourceType: 'agent',
        resourceId: new mongoose.Types.ObjectId(),
        recipientId: new mongoose.Types.ObjectId(),
        senderId: new mongoose.Types.ObjectId(),
        requestedRoleId: new mongoose.Types.ObjectId(),
        status: 'accepted',
        grantedPermBits: 1,
      }).save(),
    );
  const a = await makeAccepted('a');
  const b = await makeAccepted('b');
  await tenant('a', () => methods.recoverShareOffers({ limit: 500 }));
  expect(await tenant('a', () => models.ShareGrant.countDocuments({ offerId: a._id }).exec())).toBe(
    2,
  );
  expect(await tenant('b', () => models.ShareGrant.countDocuments({ offerId: b._id }).exec())).toBe(
    0,
  );
  await tenant('b', () => methods.recoverShareOffers({ limit: 500 }));
  expect(await tenant('b', () => models.ShareGrant.countDocuments({ offerId: b._id }).exec())).toBe(
    2,
  );
});

it('repairs accepted and direct offers without grants in every tenant at startup', async () => {
  /** The count below covers the whole collection, so start it empty. */
  await Promise.all(
    [models.ShareOffer, models.ShareGrant].map((model) => model.collection.deleteMany({})),
  );
  /** Live users on both ends: offers of a deleted user are ended, which this test is not about. */
  const recipientId = new mongoose.Types.ObjectId();
  const senderId = new mongoose.Types.ObjectId();
  await models.User.collection.insertMany([
    { _id: recipientId, email: `${recipientId}@a.test` },
    { _id: senderId, email: `${senderId}@a.test` },
  ]);
  const make = (tenantId: string, status: 'accepted' | 'admin_direct' | 'revoked') =>
    tenant(tenantId, () =>
      new models.ShareOffer({
        resourceType: 'promptGroup',
        resourceId: new mongoose.Types.ObjectId(),
        recipientId,
        senderId,
        requestedRoleId: new mongoose.Types.ObjectId(),
        status,
        grantedPermBits: 1,
      }).save(),
    );
  /** No permission snapshot: reconcile refuses it, and the rest must still be repaired. */
  await tenant('a', () =>
    new models.ShareOffer({
      resourceType: 'promptGroup',
      resourceId: new mongoose.Types.ObjectId(),
      recipientId,
      senderId,
      requestedRoleId: new mongoose.Types.ObjectId(),
      status: 'accepted',
    }).save(),
  );
  const accepted = await make('a', 'accepted');
  const direct = await make('b', 'admin_direct');
  const revoked = await make('a', 'revoked');
  await tenant('a', () =>
    models.ShareGrant.create({
      offerId: revoked._id,
      resourceType: 'promptGroup',
      resourceId: revoked.resourceId,
      recipientId: revoked.recipientId,
      senderId: revoked.senderId,
      permBits: 1,
    }),
  );
  /** History: an ended offer whose grant was retired long ago, and one that never had a grant. */
  const retiredAt = new Date('2030-01-01T00:00:00Z');
  const old = await make('b', 'revoked');
  await tenant('b', () =>
    models.ShareGrant.create({
      offerId: old._id,
      resourceType: 'promptGroup',
      resourceId: old.resourceId,
      recipientId: old.recipientId,
      senderId: old.senderId,
      permBits: 1,
      revokedAt: retiredAt,
    }),
  );
  await make('a', 'revoked');
  expect(await methods.recoverAllShareOffers({ limit: 2 })).toBe(3);
  const grant = (tenantId: string, offerId: unknown) =>
    tenant(tenantId, () => models.ShareGrant.findOne({ offerId }).lean().exec());
  expect(await grant('a', accepted._id)).toMatchObject({ tenantId: 'a', permBits: 1 });
  expect(await grant('b', direct._id)).toMatchObject({ tenantId: 'b', permBits: 1 });
  expect((await grant('a', revoked._id))?.revokedAt).toBeInstanceOf(Date);
  expect((await grant('b', old._id))?.revokedAt).toEqual(retiredAt);
  /** A second boot rewrites nothing that is already retired. */
  const firstRevokedAt = (await grant('a', revoked._id))?.revokedAt;
  expect(await methods.recoverAllShareOffers({ limit: 2 })).toBe(2);
  expect((await grant('a', revoked._id))?.revokedAt).toEqual(firstRevokedAt);
});

it('ends the live offers a deleted user left behind', async () => {
  await Promise.all(
    [models.ShareOffer, models.ShareGrant].map((model) => model.collection.deleteMany({})),
  );
  const alive = new mongoose.Types.ObjectId();
  const deleted = new mongoose.Types.ObjectId();
  await models.User.collection.insertOne({ _id: alive, email: `${alive}@a.test` });
  const make = (status: string, recipientId: unknown, senderId: unknown) =>
    tenant('a', () =>
      new models.ShareOffer({
        resourceType: 'promptGroup',
        resourceId: new mongoose.Types.ObjectId(),
        recipientId,
        senderId,
        requestedRoleId: new mongoose.Types.ObjectId(),
        status,
        ...(status === 'accepted' ? { grantedPermBits: 1 } : {}),
      }).save(),
    );
  const receivedAccepted = await make('accepted', deleted, alive);
  const receivedPending = await make('pending', deleted, alive);
  const sentPending = await make('pending', alive, deleted);
  const sentAccepted = await make('accepted', alive, deleted);
  const unrelated = await make('pending', alive, alive);
  await tenant('a', () => methods.reconcileShareOffer(String(receivedAccepted._id)));

  await methods.recoverAllShareOffers({ limit: 2 });

  const status = async (doc: { _id: unknown }) =>
    (await tenant('a', () => models.ShareOffer.findById(doc._id).lean().exec()))?.status;
  expect(await status(receivedAccepted)).toBe('revoked');
  expect(await status(receivedPending)).toBe('cancelled');
  expect(await status(sentPending)).toBe('cancelled');
  /** Like an ACL grant its sender made, accepted access outlives the sender. */
  expect(await status(sentAccepted)).toBe('accepted');
  expect(await status(unrelated)).toBe('pending');
  const grant = await tenant('a', () =>
    models.ShareGrant.findOne({ offerId: receivedAccepted._id }).lean().exec(),
  );
  expect(grant?.revokedAt).toBeInstanceOf(Date);
});

it('finds the live offer and lists accepted recipients for one resource', async () => {
  const doc = await offer();
  const ref = { resourceType: 'agent' as const, resourceId: String(doc.resourceId) };
  const recipientId = String(doc.recipientId);
  expect(await tenant('a', () => methods.findActiveShareOffer({ ...ref, recipientId }))).toEqual(
    expect.objectContaining({ id: String(doc._id), status: 'pending' }),
  );
  expect(await tenant('b', () => methods.findActiveShareOffer({ ...ref, recipientId }))).toBeNull();
  expect(await tenant('a', () => methods.listResourceShareGrants(ref))).toEqual([]);
  await tenant('a', () =>
    methods.acceptShareOffer({ offerId: String(doc._id), recipientId, version: 0, permBits: 1 }),
  );
  expect(await tenant('a', () => methods.listResourceShareGrants(ref))).toEqual([
    { offerId: String(doc._id), recipientId, permBits: 1, version: 1 },
  ]);
  expect(await tenant('b', () => methods.listResourceShareGrants(ref))).toEqual([]);
});

it('lists a recipient only once the grant behind the accepted offer is live', async () => {
  const doc = await tenant('a', () =>
    new models.ShareOffer({
      resourceType: 'agent',
      resourceId: new mongoose.Types.ObjectId(),
      recipientId: new mongoose.Types.ObjectId(),
      senderId: new mongoose.Types.ObjectId(),
      requestedRoleId: new mongoose.Types.ObjectId(),
      status: 'accepted',
      grantedPermBits: 1,
    }).save(),
  );
  const ref = { resourceType: 'agent' as const, resourceId: String(doc.resourceId) };
  /** The state a crash between the accept CAS and the grant upsert leaves behind. */
  expect(await tenant('a', () => methods.listResourceShareGrants(ref))).toEqual([]);
  await tenant('a', () => methods.reconcileShareOffer(String(doc._id)));
  expect(await tenant('a', () => methods.listResourceShareGrants(ref))).toEqual([
    { offerId: String(doc._id), recipientId: String(doc.recipientId), permBits: 1, version: 0 },
  ]);
  /** Only the agent row is live: the remote-agent dialog must not list the recipient. */
  await tenant('a', () =>
    models.ShareGrant.updateOne(
      { offerId: doc._id, resourceType: 'remoteAgent' },
      { $set: { revokedAt: new Date() } },
    ).exec(),
  );
  expect(await tenant('a', () => methods.listResourceShareGrants(ref))).toHaveLength(1);
  expect(
    await tenant('a', () => methods.listResourceShareGrants({ ...ref, grantType: 'remoteAgent' })),
  ).toEqual([]);
});

it('ends every live offer when its agent is deleted', async () => {
  const { createMethods } = await import('./index');
  const all = createMethods(mongoose);
  const agent = await tenant('a', () =>
    new models.Agent({
      id: `agent_${new mongoose.Types.ObjectId()}`,
      name: 'Shared',
      provider: 'openai',
      model: 'gpt-4',
      author: new mongoose.Types.ObjectId(),
    }).save(),
  );
  const create = (status: 'pending' | 'accepted') =>
    tenant('a', () =>
      new models.ShareOffer({
        resourceType: 'agent',
        resourceId: agent._id,
        recipientId: new mongoose.Types.ObjectId(),
        senderId: new mongoose.Types.ObjectId(),
        requestedRoleId: new mongoose.Types.ObjectId(),
        status,
        ...(status === 'accepted' ? { grantedPermBits: 3 } : {}),
      }).save(),
    );
  const [accepted, pending] = [await create('accepted'), await create('pending')];
  await tenant('a', () => methods.reconcileShareOffer(String(accepted._id)));
  await tenant('a', () => all.deleteAgent({ _id: agent._id }));
  const offers = await tenant('a', () =>
    models.ShareOffer.find({ _id: { $in: [accepted._id, pending._id] } })
      .sort({ _id: 1 })
      .lean()
      .exec(),
  );
  expect(offers.map((doc) => doc.status)).toEqual(['revoked', 'cancelled']);
  expect(
    await tenant('a', () =>
      models.ShareGrant.countDocuments({
        offerId: accepted._id,
        revokedAt: { $exists: false },
      }).exec(),
    ),
  ).toBe(0);
});

it("revokes a deleted resource's offers before its ACL entries are removed", async () => {
  const doc = await offer();
  await tenant('a', () =>
    methods.acceptShareOffer({
      offerId: String(doc._id),
      recipientId: String(doc.recipientId),
      version: 0,
      permBits: 1,
    }),
  );
  const statusesAtAclRemoval: string[] = [];
  const all = createMethods(mongoose, {
    removeAllPermissions: async ({ resourceType }) => {
      if (resourceType !== 'agent') return;
      const current = await models.ShareOffer.findById(doc._id).lean();
      statusesAtAclRemoval.push(String(current?.status));
    },
  });
  await tenant('a', () =>
    models.Agent.create({
      _id: doc.resourceId,
      id: `agent_${doc.resourceId}`,
      name: 'Deleted',
      provider: 'openai',
      model: 'gpt-4',
      author: doc.senderId,
    }),
  );
  await tenant('a', () => all.deleteAgent({ _id: doc.resourceId }));
  expect(statusesAtAclRemoval).toEqual(['revoked']);
});

it("keeps the grant and offer join inside the caller's tenant", async () => {
  const acl = createAclEntryMethods(mongoose);
  const recipientId = new mongoose.Types.ObjectId();
  const resourceId = new mongoose.Types.ObjectId();
  const principals = [{ principalType: 'user', principalId: recipientId }];
  const foreign = await tenant('b', () =>
    new models.ShareOffer({
      resourceType: 'agent',
      resourceId,
      recipientId,
      senderId: new mongoose.Types.ObjectId(),
      requestedRoleId: new mongoose.Types.ObjectId(),
      status: 'pending',
    }).save(),
  );
  await tenant('b', () =>
    methods.acceptShareOffer({
      offerId: String(foreign._id),
      recipientId: String(recipientId),
      version: 0,
      permBits: 1,
    }),
  );
  const check = (id: string) =>
    tenant(id, () => acl.hasPermission(principals, 'agent', String(resourceId), 1));
  expect(await check('b')).toBe(true);
  expect(await check('a')).toBe(false);
  /** A grant row in tenant a that points at tenant b's accepted offer must not count either. */
  await tenant('b', () => models.ShareGrant.deleteMany({ offerId: foreign._id }).exec());
  await tenant('a', () =>
    models.ShareGrant.create({
      offerId: foreign._id,
      resourceType: 'agent',
      resourceId,
      recipientId,
      senderId: foreign.senderId,
      permBits: 1,
    }),
  );
  expect(await check('a')).toBe(false);
  expect(
    await tenant('a', () =>
      methods.findActiveShareGrants({ recipientId: String(recipientId), resourceType: 'agent' }),
    ),
  ).toEqual([]);
});

it('ends what a deleted user received and the undecided offers they sent', async () => {
  const userId = new mongoose.Types.ObjectId();
  const make = (fields: Record<string, unknown>) =>
    tenant('a', () =>
      new models.ShareOffer({
        resourceType: 'agent',
        resourceId: new mongoose.Types.ObjectId(),
        recipientId: new mongoose.Types.ObjectId(),
        senderId: new mongoose.Types.ObjectId(),
        requestedRoleId: new mongoose.Types.ObjectId(),
        status: 'pending',
        ...fields,
      }).save(),
    );
  const received = await make({ recipientId: userId, status: 'accepted', grantedPermBits: 1 });
  await tenant('a', () => methods.reconcileShareOffer(String(received._id)));
  const pendingIn = await make({ recipientId: userId });
  const pendingOut = await make({ senderId: userId });
  const acceptedOut = await make({ senderId: userId, status: 'accepted', grantedPermBits: 1 });
  expect(await tenant('a', () => methods.revokeUserShareOffers(String(userId)))).toBe(3);
  const status = async (doc: { _id: unknown }) =>
    (await tenant('a', () => models.ShareOffer.findById(doc._id).lean().exec()))?.status;
  expect(await status(received)).toBe('revoked');
  expect(await status(pendingIn)).toBe('cancelled');
  expect(await status(pendingOut)).toBe('cancelled');
  expect(await status(acceptedOut)).toBe('accepted');
  const grants = await tenant('a', () =>
    models.ShareGrant.find({ offerId: received._id }).lean().exec(),
  );
  expect(grants.length).toBeGreaterThan(0);
  expect(grants.every((grant) => grant.revokedAt instanceof Date)).toBe(true);
});

it('lists the undecided offers on one resource, inside the tenant', async () => {
  const doc = await offer();
  const ref = { resourceType: 'agent' as const, resourceId: String(doc.resourceId) };
  const recipientId = String(doc.recipientId);
  expect(await tenant('a', () => methods.listResourcePendingShareOffers(ref))).toEqual([
    {
      offerId: String(doc._id),
      recipientId,
      requestedRoleId: String(doc.requestedRoleId),
      version: 0,
      status: 'pending',
    },
  ]);
  expect(await tenant('b', () => methods.listResourcePendingShareOffers(ref))).toEqual([]);
  await tenant('a', () =>
    methods.acceptShareOffer({ offerId: String(doc._id), recipientId, version: 0, permBits: 1 }),
  );
  expect(await tenant('a', () => methods.listResourcePendingShareOffers(ref))).toEqual([]);
});
