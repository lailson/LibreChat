import { createHash } from 'node:crypto';
import { weekWindow, classifyWeeklyModel } from 'librechat-data-provider';
import type { WeeklyBar, TWeeklyBalanceConfig } from 'librechat-data-provider';
import type { Model, FilterQuery, Types } from 'mongoose';
import type {
  IBalance,
  WeeklyReset,
  WeeklyResetRequest,
  WeeklyResetResult,
  WeeklyResetReceipt,
  BalanceReservationRequest,
  BalanceReservationResult,
  WeeklyCharge,
  WeeklyDebit,
} from '~/types';
import { balanceAdmission, weeklyReservationTotals } from '~/utils/admission';
import { tenantStorage } from '~/config/tenantContext';
import logger from '~/config/winston';

export interface WeeklyDependencies {
  resolvePolicy?: (user: string) => Promise<TWeeklyBalanceConfig | undefined>;
}

/** Pricing resolves both sides, including provider prefixes and dated model aliases. */
export function weeklyBar(
  model: string | undefined,
  policy: TWeeklyBalanceConfig,
  priceKey: (model: string) => string | undefined,
): WeeklyBar {
  return classifyWeeklyModel(model, policy.premiumModels, priceKey);
}

export function createWeeklyMethods(
  mongoose: typeof import('mongoose'),
  priceKey: (model: string) => string | undefined,
  deps: WeeklyDependencies = {},
): {
  reserve: (
    request: BalanceReservationRequest,
    policy: TWeeklyBalanceConfig,
    initialRecord?: IBalance,
  ) => Promise<BalanceReservationResult | null>;
  charge: (user: string, amount: number, charge: WeeklyCharge) => Promise<IBalance>;
  chargeMany: (user: string, debits: WeeklyDebit[]) => Promise<IBalance>;
  resetWindow: (request: WeeklyResetRequest) => Promise<WeeklyResetResult>;
  getWeeklyReset: (query: {
    user: string;
    operationId: string;
  }) => Promise<WeeklyResetReceipt | null>;
  repairWeeklyResetTransactions: (request?: {
    user?: string;
    limit?: number;
  }) => Promise<{ repaired: number; failed: number }>;
} {
  const model = () => mongoose.models.Balance as Model<IBalance>;
  const read = (user: string) =>
    model()
      .findOne({ user })
      .sort({ _id: 1 })
      .select('+weekly +reservations +reservedCredits +pendingWeeklyResets')
      .lean<IBalance>();
  const fence = (record: IBalance) => ({
    _id: record._id,
    'weekly.windowStart': record.weekly?.windowStart ?? null,
    reservations: record.reservations ?? null,
  });

  /**
   * Writes the reset's ledger row (finalizing its claim) in the balance's tenant, so a system job
   * never leaves a row the tenant cannot read. Idempotent: the row content derives from the marker.
   */
  async function recordReset(user: string, reset: WeeklyReset, tenantId?: string): Promise<void> {
    if (!reset.transactionId || !reset.operationId) {
      return;
    }
    const Transaction = mongoose.models.Transaction;
    const filter = { _id: reset.transactionId };
    const row = { $set: ledgerRow(user, reset) };
    await inTenantOf(tenantId, async () => {
      try {
        await Transaction.updateOne(filter, row, { upsert: true, timestamps: false });
      } catch (error) {
        if (!isDuplicateKey(error)) {
          throw error;
        }
        /** A concurrent repair inserted it first (Mongo retries this itself; DocumentDB may not). */
        await Transaction.updateOne(filter, row, { timestamps: false });
      }
      await model().updateOne(
        { user, 'weekly.resets.transactionId': reset.transactionId },
        {
          $set: { 'weekly.resets.$[reset].ledgerRecorded': true },
        },
        { arrayFilters: [{ 'reset.transactionId': reset.transactionId }] },
      );
    });
  }

  async function rollover(record: IBalance, windowStart: Date): Promise<void> {
    const pending: WeeklyReset[] = [];
    for (const reset of record.weekly?.resets ?? []) {
      if (reset.ledgerRecorded) {
        continue;
      }
      try {
        await recordReset(record.user.toString(), reset, record.tenantId);
      } catch {
        pending.push(reset);
        logger.error('[Balance.weekly] Reset ledger repair deferred', {
          user: record.user.toString(),
          operationId: reset.operationId,
        });
      }
    }
    await model().updateOne(
      {
        _id: record._id,
        'weekly.windowStart': record.weekly?.windowStart ?? null,
        [`weekly.resets.${record.weekly?.resets.length ?? 0}`]: { $exists: false },
      },
      {
        ...(pending.length ? { $push: { pendingWeeklyResets: { $each: pending } } } : {}),
        $set: {
          weekly: {
            windowStart,
            used: { general: 0, premium: 0 },
            reserved: { general: 0, premium: 0 },
            resets: [],
          },
        },
      },
    );
  }

  /** Job/script entry point: replay current and retained reset markers without repeating the reset. */
  async function repairWeeklyResetTransactions({
    user,
    limit = 100,
  }: { user?: string; limit?: number } = {}): Promise<{ repaired: number; failed: number }> {
    const records = await model()
      .find({
        ...(user ? { user } : {}),
        $or: [
          { 'pendingWeeklyResets.0': { $exists: true } },
          {
            'weekly.resets': {
              $elemMatch: { ledgerRecorded: { $ne: true }, transactionId: { $exists: true } },
            },
          },
        ],
      })
      .select('+weekly +pendingWeeklyResets')
      .sort({ _id: 1 })
      .limit(limit)
      .lean<IBalance[]>();
    let repaired = 0;
    let failed = 0;
    for (const record of records) {
      for (const reset of [
        ...(record.pendingWeeklyResets ?? []),
        ...(record.weekly?.resets ?? []),
      ]) {
        if (!reset.transactionId || !reset.operationId) {
          continue;
        }
        try {
          await recordReset(record.user.toString(), reset, record.tenantId);
          await inTenantOf(record.tenantId, async () =>
            model().updateOne(
              { _id: record._id },
              {
                $pull: { pendingWeeklyResets: { transactionId: reset.transactionId } },
              },
            ),
          );
          repaired++;
        } catch {
          failed++;
          logger.error('[Balance.weekly] Reset ledger repair deferred', {
            user: record.user.toString(),
            operationId: reset.operationId,
          });
        }
      }
    }
    return { repaired, failed };
  }

  async function reserve(
    request: BalanceReservationRequest,
    policy: TWeeklyBalanceConfig,
    initialRecord?: IBalance,
  ): Promise<BalanceReservationResult | null> {
    const bar = weeklyBar(request.model, policy, priceKey);
    for (let attempt = 0; attempt < 20; attempt++) {
      const record = attempt === 0 && initialRecord ? initialRecord : await read(request.user);
      if (!record) {
        return null;
      }
      const decision = balanceAdmission(record, {
        weekly: policy,
        bar,
        amount: Math.ceil(request.amount),
      });
      const windowStart = decision.windowStart!;
      if (!record.weekly || record.weekly.windowStart < windowStart) {
        await rollover(record, windowStart);
        continue;
      }
      if (record.weekly.windowStart > windowStart) {
        /** A peer with a later clock opened the next window; refuse against that window. */
        return { reserved: false, balance: 0, windowStart: record.weekly.windowStart, bar };
      }
      // Older images may remove a new-format reservation without maintaining weekly counters.
      const totals = weeklyReservationTotals(record.reservations, windowStart);
      if (
        totals.general !== record.weekly.reserved.general ||
        totals.premium !== record.weekly.reserved.premium
      ) {
        await model().updateOne(fence(record), { $set: { 'weekly.reserved': totals } });
        continue;
      }
      const existing = record.reservations?.find((held) => held.id === request.reservationId);
      if (existing) {
        return { reserved: true, balance: decision.available, windowStart, bar };
      }
      if (!decision.admitted) {
        return { reserved: false, balance: decision.available, windowStart, bar };
      }
      const reservation = {
        id: request.reservationId,
        amount: decision.extraAmount,
        expiresAt: request.expiresAt,
        weekly: { bar, windowStart, amount: decision.weeklyAmount },
      };
      const limit = record.weeklyLimit?.[bar] ?? policy[bar] ?? 0;
      const updated = await model().updateOne(
        {
          _id: record._id,
          'weekly.windowStart': windowStart,
          [`weekly.used.${bar}`]: record.weekly.used[bar],
          ...(reservation.weekly.amount > 0
            ? {
                [`weekly.reserved.${bar}`]: {
                  $lte: limit - record.weekly.used[bar] - reservation.weekly.amount,
                },
              }
            : {}),
          tokenCredits: { $gte: record.tokenCredits },
          weeklyLimit: record.weeklyLimit ?? null,
          'reservations.id': { $ne: request.reservationId },
          ...(reservation.amount > 0
            ? {
                $or: [
                  {
                    reservedCredits: {
                      $lte: Math.max(0, record.tokenCredits) - reservation.amount,
                    },
                  },
                  { reservedCredits: { $exists: false } },
                ],
              }
            : {}),
        },
        {
          $push: { reservations: reservation },
          $inc: {
            reservedCredits: reservation.amount,
            [`weekly.reserved.${bar}`]: reservation.weekly.amount,
          },
        },
      );
      if (updated.matchedCount) {
        return { reserved: true, balance: decision.available, windowStart, bar };
      }
      await retry(attempt);
    }
    throw new Error('Weekly balance reservation exceeded its retry bound');
  }

  const settlements = new Map<string, Promise<void>>();

  function charge(user: string, amount: number, weekly: WeeklyCharge): Promise<IBalance> {
    return chargeMany(user, [{ amount, weekly }]);
  }

  async function chargeMany(user: string, debits: WeeklyDebit[]): Promise<IBalance> {
    const prior = settlements.get(user) ?? Promise.resolve();
    const result = prior.then(() => settle(user, debits));
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    settlements.set(user, tail);
    try {
      return await result;
    } finally {
      if (settlements.get(user) === tail) {
        settlements.delete(user);
      }
    }
  }

  async function settle(user: string, debits: WeeklyDebit[]): Promise<IBalance> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const record = await read(user);
      if (!record) {
        await model().updateOne(
          { _id: user },
          { $setOnInsert: { user, tokenCredits: 0 } },
          { upsert: true },
        );
        continue;
      }
      const charges = debits.map(({ amount, weekly }) => {
        const held = record.reservations?.find((entry) => entry.id === weekly.reservationId);
        const { tz, weekday, hour } = weekly.policy.reset;
        return {
          amount,
          weekly,
          bar: weeklyBar(weekly.model, weekly.policy, priceKey),
          windowStart:
            weekly.windowStart ??
            held?.weekly?.windowStart ??
            weekWindow(new Date(), tz, weekday, hour).windowStart,
        };
      });
      const latest = new Date(Math.max(...charges.map((entry) => entry.windowStart.getTime())));
      if (!record.weekly || record.weekly.windowStart < latest) {
        await rollover(record, latest);
        continue;
      }
      const current = charges.filter(
        (entry) => entry.windowStart.getTime() === record.weekly!.windowStart.getTime(),
      );
      if (!current.length) {
        return record;
      }
      const used = { ...record.weekly.used };
      let credits = record.tokenCredits ?? 0;
      let reserved = record.reservedCredits ?? 0;
      let splitGuard = false;
      const holds = new Map(
        (record.reservations ?? []).map((held) => [
          held.id,
          {
            ...held,
            weekly: held.weekly ? { ...held.weekly } : undefined,
          },
        ]),
      );
      const changed = new Set<string>();
      for (const { amount, weekly, bar, windowStart } of current) {
        const candidate = holds.get(weekly.reservationId ?? '');
        const held =
          candidate?.weekly?.windowStart.getTime() === windowStart.getTime()
            ? candidate
            : undefined;
        const limit = record.weeklyLimit?.[bar] ?? weekly.policy[bar] ?? 0;
        const overflow = Math.max(0, amount - Math.max(0, limit - used[bar]));
        const available = Math.min(
          Math.max(0, credits),
          Math.max(0, credits - reserved + (held?.amount ?? 0)),
        );
        splitGuard ||= bar === 'general' && available > 0;
        const extra = bar === 'general' ? Math.min(overflow, available) : 0;
        const weeklyAmount = amount - extra;
        const releasedWeekly =
          held?.weekly?.bar === bar ? Math.min(held.weekly.amount, weeklyAmount) : 0;
        const releasedExtra = held ? Math.min(held.amount, extra) : 0;
        used[bar] += weeklyAmount;
        credits -= extra;
        reserved -= releasedExtra;
        if (held?.weekly && (releasedWeekly > 0 || releasedExtra > 0)) {
          held.amount -= releasedExtra;
          held.weekly.amount -= releasedWeekly;
          changed.add(held.id);
        }
      }
      const filter: FilterQuery<IBalance> = {
        _id: record._id,
        'weekly.windowStart': record.weekly.windowStart,
      };
      const inc: Record<string, number> = {
        'weekly.used.general': used.general - record.weekly.used.general,
        'weekly.used.premium': used.premium - record.weekly.used.premium,
      };
      if (splitGuard) {
        filter['weekly.used.general'] = record.weekly.used.general;
        filter.weeklyLimit = record.weeklyLimit ?? null;
        filter.tokenCredits = { $gte: (record.tokenCredits ?? 0) - credits };
        filter.reservedCredits = record.reservedCredits ?? null;
        inc.tokenCredits = credits - (record.tokenCredits ?? 0);
      }
      const arrayFilters: Record<string, string | number | Date>[] = [];
      for (const id of changed) {
        const original = record.reservations?.find((held) => held.id === id);
        const remaining = holds.get(id);
        if (!original?.weekly || !remaining?.weekly) {
          throw new Error('Weekly reservation disappeared while preparing settlement');
        }
        const heldFilter = {
          id,
          amount: original.amount,
          'weekly.amount': original.weekly.amount,
          'weekly.bar': original.weekly.bar,
          'weekly.windowStart': original.weekly.windowStart,
        };
        filter.$and ??= [];
        filter.$and.push({ reservations: { $elemMatch: heldFilter } });
        const alias = `held${arrayFilters.length}`;
        arrayFilters.push(
          Object.fromEntries(
            Object.entries(heldFilter).map(([key, value]) => [`${alias}.${key}`, value]),
          ),
        );
        inc[`reservations.$[${alias}].amount`] = remaining.amount - original.amount;
        inc[`reservations.$[${alias}].weekly.amount`] =
          remaining.weekly.amount - original.weekly.amount;
        const key = `weekly.reserved.${original.weekly.bar}`;
        inc[key] = (inc[key] ?? 0) + remaining.weekly.amount - original.weekly.amount;
      }
      if (changed.size) {
        inc.reservedCredits = reserved - (record.reservedCredits ?? 0);
      }
      const updated = await model()
        .findOneAndUpdate(
          filter,
          { $inc: inc },
          {
            new: true,
            ...(arrayFilters.length ? { arrayFilters } : {}),
          },
        )
        .lean<IBalance>();
      if (updated) {
        return updated;
      }
      await retry(attempt);
    }
    throw Object.assign(new Error('Weekly balance settlement conflicted'), {
      code: 'WEEKLY_SETTLEMENT_CONFLICT',
    });
  }

  function receiptOf(user: string, reset: WeeklyReset): WeeklyResetReceipt {
    return {
      operationId: reset.operationId ?? '',
      userId: user,
      bar: reset.bar,
      applied: reset.applied !== false,
      actor: reset.actor,
      reason: reset.reason,
      windowStart: reset.windowStart,
      resetAt: reset.at,
      /** Markers written before the counter existed never left a test environment. */
      resetsThisWeek: reset.resetsThisWeek ?? 0,
    };
  }

  function conflicts(prior: WeeklyResetReceipt, request: WeeklyResetRequest): boolean {
    return (
      prior.bar !== request.bar ||
      prior.reason !== request.reason ||
      prior.actor !== request.actor ||
      (request.expectedWindowStart != null &&
        request.expectedWindowStart.getTime() !== prior.windowStart.getTime())
    );
  }

  function replay(prior: WeeklyResetReceipt, request: WeeklyResetRequest): WeeklyResetResult {
    return conflicts(prior, request)
      ? { ok: false, error: { code: 'OPERATION_CONFLICT' } }
      : { ok: true, value: prior, replayed: true };
  }

  /** The ledger can lag the marker; a failure here is left to `repairWeeklyResetTransactions`. */
  async function recordResetSafely(
    user: string,
    reset: WeeklyReset,
    tenantId?: string,
  ): Promise<void> {
    try {
      await recordReset(user, reset, tenantId);
    } catch {
      logger.error('[Balance.weekly] Reset ledger write deferred to repair', {
        user,
        operationId: reset.operationId,
      });
    }
  }

  function markerIn(record: IBalance | null, operationId: string): WeeklyReset | undefined {
    const find = (list?: WeeklyReset[]) => list?.find((entry) => entry.operationId === operationId);
    return find(record?.weekly?.resets) ?? find(record?.pendingWeeklyResets);
  }

  /**
   * A reset's receipt, wherever it currently lives: its finalized ledger row (looked up by its
   * deterministic id), the current window's marker, or a marker retained in `pendingWeeklyResets`
   * while its ledger write is owed. A claim still in flight has no receipt yet.
   */
  async function getWeeklyReset({
    user,
    operationId,
  }: {
    user: string;
    operationId: string;
  }): Promise<WeeklyResetReceipt | null> {
    const row = await mongoose.models.Transaction.findOne({
      _id: resetId(user, operationId),
      user,
      tokenType: 'weekly-reset',
    })
      .select('+weeklyReset')
      .lean<{
        createdAt: Date;
        weeklyReset?: Omit<WeeklyReset, 'at'> & { at?: Date; pending?: boolean };
      }>();
    if (row?.weeklyReset && !row.weeklyReset.pending) {
      return receiptOf(user, { ...row.weeklyReset, at: row.weeklyReset.at ?? row.createdAt });
    }
    const marker = markerIn(await read(user), operationId);
    return marker ? receiptOf(user, marker) : null;
  }

  function resetId(user: string, operationId: string): Types.ObjectId {
    return new mongoose.Types.ObjectId(resetTransactionHex(user, operationId));
  }

  /**
   * Claims the operation by inserting its ledger row with a deterministic id: exactly one request
   * per (user, operationId) decides between the no-balance and the balance paths. A claim left
   * pending past the lease (its owner died before any effect) may be taken over. Returns the
   * claim's timestamp when won, null when another request holds it.
   */
  async function claim(request: WeeklyResetRequest, id: Types.ObjectId): Promise<Date | null> {
    const Transaction = mongoose.models.Transaction;
    const now = new Date();
    const identity = {
      actor: request.actor,
      reason: request.reason,
      bar: request.bar,
      operationId: request.operationId,
    };
    try {
      await Transaction.create({
        _id: id,
        user: request.user,
        tokenType: 'weekly-reset',
        context: 'weekly-reset',
        rawAmount: 0,
        tokenValue: 0,
        rate: 0,
        weeklyReset: { ...identity, pending: true, claimedAt: now },
      });
      return now;
    } catch (error) {
      if (!isDuplicateKey(error)) {
        throw error;
      }
    }
    const taken = await Transaction.updateOne(
      {
        _id: id,
        user: request.user,
        'weeklyReset.pending': true,
        'weeklyReset.claimedAt': { $lte: new Date(now.getTime() - CLAIM_LEASE_MS) },
      },
      {
        $set: Object.fromEntries(
          Object.entries({ ...identity, claimedAt: now }).map(([key, value]) => [
            `weeklyReset.${key}`,
            value,
          ]),
        ),
      },
      { timestamps: false },
    );
    return taken.modifiedCount ? now : null;
  }

  /** Releases a claim that produced no effect, so a later request may decide again. */
  async function release(id: Types.ObjectId, claimedAt: Date): Promise<void> {
    await mongoose.models.Transaction.deleteOne({
      _id: id,
      'weeklyReset.pending': true,
      'weeklyReset.claimedAt': claimedAt,
    }).catch(() => {
      logger.error('[Balance.weekly] Reset claim left for its lease to expire');
    });
  }

  /**
   * The claim holder's decision. Without a balance the reset is a ledger-only no-op (never a
   * zero-credit balance that would pre-empt `startBalance`); with one it zeroes the bars under the
   * window fence. Returns null when the claim was lost to a takeover.
   */
  async function decide(
    request: WeeklyResetRequest,
    policy: TWeeklyBalanceConfig,
    current: Date,
    id: Types.ObjectId,
    claimedAt: Date,
  ): Promise<WeeklyResetResult | null> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const record = await read(request.user);
      if (!record) {
        const reset: WeeklyReset = {
          applied: false,
          at: new Date(),
          actor: request.actor,
          reason: request.reason,
          bar: request.bar,
          windowStart: current,
          operationId: request.operationId,
          transactionId: id,
          resetsThisWeek: 0,
        };
        const finalized = await mongoose.models.Transaction.updateOne(
          { _id: id, 'weeklyReset.pending': true, 'weeklyReset.claimedAt': claimedAt },
          { $set: ledgerRow(request.user, reset) },
          { timestamps: false },
        );
        return finalized.matchedCount
          ? { ok: true, value: receiptOf(request.user, reset), replayed: false }
          : null;
      }
      const marker = markerIn(record, request.operationId);
      if (marker) {
        await recordResetSafely(request.user, marker, record.tenantId);
        return replay(receiptOf(request.user, marker), request);
      }
      if (!record.weekly || record.weekly.windowStart < current) {
        await rollover(record, current);
        continue;
      }
      if (record.weekly.windowStart.getTime() !== current.getTime()) {
        /** A peer with a later clock already opened the next window. */
        return { ok: false, error: { code: 'WINDOW_MISMATCH' } };
      }
      const bars = request.bar === 'both' ? (['general', 'premium'] as const) : [request.bar];
      const applied = bars.some((bar) => record.weekly!.used[bar] !== 0);
      const appliedSoFar = record.weekly.resets.filter((entry) => entry.applied !== false).length;
      if (applied && appliedSoFar >= policy.maxResetsPerWeek) {
        return { ok: false, error: { code: 'RESET_LIMIT_REACHED' } };
      }
      const reset: WeeklyReset = {
        applied,
        at: new Date(),
        actor: request.actor,
        reason: request.reason,
        bar: request.bar,
        windowStart: current,
        operationId: request.operationId,
        transactionId: id,
        resetsThisWeek: appliedSoFar + (applied ? 1 : 0),
      };
      /** Only `weekly.used` of the reset bars changes: credits and reservations are untouched. */
      const updated = await model().updateOne(
        {
          _id: record._id,
          'weekly.windowStart': current,
          [`weekly.resets.${record.weekly.resets.length}`]: { $exists: false },
          'weekly.resets.operationId': { $ne: request.operationId },
          ...(!applied ? Object.fromEntries(bars.map((bar) => [`weekly.used.${bar}`, 0])) : {}),
        },
        {
          $set: Object.fromEntries(bars.map((bar) => [`weekly.used.${bar}`, 0])),
          $push: { 'weekly.resets': reset },
        },
      );
      if (updated.matchedCount) {
        await recordResetSafely(request.user, reset, record.tenantId);
        return { ok: true, value: receiptOf(request.user, reset), replayed: false };
      }
      await retry(attempt);
    }
    throw new Error('Weekly reset exceeded its retry bound');
  }

  async function resetWindow(request: WeeklyResetRequest): Promise<WeeklyResetResult> {
    if (!RESET_BARS.has(request.bar)) {
      return { ok: false, error: { code: 'INVALID_BAR' } };
    }
    /** An operation that already has a receipt answers from it, whatever the deployment says now. */
    const prior = await getWeeklyReset(request);
    if (prior) {
      return replay(prior, request);
    }
    if (!(await mongoose.models.User.exists({ _id: request.user }))) {
      return { ok: false, error: { code: 'USER_NOT_FOUND' } };
    }
    const policy = await deps.resolvePolicy?.(request.user);
    if (!policy?.enabled) {
      return { ok: false, error: { code: 'WEEKLY_DISABLED' } };
    }
    const { tz, weekday, hour } = policy.reset;
    const current = weekWindow(new Date(), tz, weekday, hour).windowStart;
    if (
      request.expectedWindowStart != null &&
      request.expectedWindowStart.getTime() !== current.getTime()
    ) {
      return { ok: false, error: { code: 'WINDOW_MISMATCH' } };
    }
    const id = resetId(request.user, request.operationId);
    for (let attempt = 0; attempt < 20; attempt++) {
      const claimedAt = await claim(request, id);
      if (claimedAt) {
        let result: WeeklyResetResult | null;
        try {
          result = await decide(request, policy, current, id, claimedAt);
        } catch (error) {
          await release(id, claimedAt);
          throw error;
        }
        if (result && !result.ok && result.error.code !== 'OPERATION_CONFLICT') {
          await release(id, claimedAt);
        }
        if (result) {
          return result;
        }
      }
      /** Another request holds the claim: answer with its receipt once it exists. */
      const settled = await getWeeklyReset(request);
      if (settled) {
        return replay(settled, request);
      }
      await retry(attempt);
    }
    throw Object.assign(new Error('Weekly reset outcome is still pending'), {
      code: 'WEEKLY_RESET_PENDING',
    });
  }

  return {
    reserve,
    charge,
    chargeMany,
    resetWindow,
    getWeeklyReset,
    repairWeeklyResetTransactions,
  };
}

/** A claim older than this, still pending and without a marker, belongs to a dead request. */
const CLAIM_LEASE_MS = 60_000;

/** Runs `task` in `tenantId`'s scope; without one, in the caller's (a job runs as system). */
function inTenantOf<T>(tenantId: string | undefined, task: () => Promise<T>): Promise<T> {
  return tenantId
    ? tenantStorage.run({ ...tenantStorage.getStore(), tenantId }, async () => task())
    : task();
}

function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: number } | null)?.code === 11000;
}

/** The finalized ledger row of a reset, rebuilt identically from its marker. */
function ledgerRow(user: string, reset: WeeklyReset): Record<string, unknown> {
  return {
    user,
    tokenType: 'weekly-reset',
    context: 'weekly-reset',
    rawAmount: 0,
    tokenValue: 0,
    rate: 0,
    createdAt: reset.at,
    updatedAt: reset.at,
    weeklyReset: {
      applied: reset.applied,
      actor: reset.actor,
      reason: reset.reason,
      bar: reset.bar,
      windowStart: reset.windowStart,
      operationId: reset.operationId,
      resetsThisWeek: reset.resetsThisWeek,
      at: reset.at,
    },
  };
}

const RESET_BARS: ReadonlySet<string> = new Set(['general', 'premium', 'both']);

/** One ledger row per (user, operationId), so concurrent first writes converge on the same row. */
function resetTransactionHex(user: string, operationId: string): string {
  return createHash('sha256')
    .update(`weekly-reset:${user}:${operationId}`)
    .digest('hex')
    .slice(0, 24);
}

/** Same bounded backoff strategy as legacy balance writes; avoids synchronized CAS retries. */
function retry(attempt: number): Promise<void> {
  const delay = Math.min(10 * 2 ** attempt, 500);
  return new Promise((resolve) => setTimeout(resolve, delay + Math.random() * delay));
}
