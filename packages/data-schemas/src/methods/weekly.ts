import { createHash } from 'node:crypto';
import { weeklyBarUnit, weeklyBarWindow, classifyWeeklyModel } from 'librechat-data-provider';
import type { WeeklyBar, TWeeklyBalanceConfig } from 'librechat-data-provider';
import type { Model, FilterQuery, Types } from 'mongoose';
import type {
  IBalance,
  IBalanceUpdate,
  WeeklyReset,
  WeeklyResetRequest,
  WeeklyResetResult,
  WeeklyResetReceipt,
  BalanceReservationRequest,
  BalanceReservationResult,
  WeeklyCharge,
  WeeklyDebit,
} from '~/types';
import {
  WEEKLY_BARS,
  weeklyWindows,
  balanceAdmission,
  recordedBarStart,
  weeklyReservationTotals,
} from '~/utils/admission';
import { tenantStorage } from '~/config/tenantContext';
import logger from '~/config/winston';

export interface WeeklyDependencies {
  resolvePolicy?: (user: string) => Promise<TWeeklyBalanceConfig | undefined>;
  /**
   * The fields the first admission creates a balance with (`buildInitialBalance`: `startBalance`
   * and refill of the target's config). A reset provisions a missing balance with them.
   */
  resolveInitialBalance?: (user: string) => Promise<IBalanceUpdate | undefined>;
}

/** Creates a missing balance the way admission does (`upsertBalanceRecord`), idempotently. */
export type ProvisionBalance = (user: string, insertOnly: IBalanceUpdate) => Promise<unknown>;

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
  provision?: ProvisionBalance,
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
   * Writes the reset's ledger row in the balance's tenant, so a system job never leaves a row the
   * tenant cannot read. Insert-only: a written receipt is immutable, and a replay of the same
   * marker finds it. A row this scope cannot see (another tenant's id) is a failure, so the marker
   * keeps `ledgerRecorded` unset and stays owed to the repair.
   */
  async function recordReset(user: string, reset: WeeklyReset, tenantId?: string): Promise<void> {
    if (!reset.transactionId || !reset.operationId) {
      return;
    }
    const Transaction = mongoose.models.Transaction;
    const filter = { _id: reset.transactionId };
    await inTenantOf(tenantId, async () => {
      try {
        await Transaction.updateOne(
          filter,
          { $setOnInsert: ledgerRow(user, reset) },
          { upsert: true, timestamps: false },
        );
      } catch (error) {
        if (!isDuplicateKey(error)) {
          throw error;
        }
        /** Inserted concurrently (Mongo retries this itself; DocumentDB may not) or out of scope. */
        if (!(await Transaction.exists(filter))) {
          throw new Error('Weekly reset ledger row exists outside this tenant scope');
        }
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

  /**
   * Brings the record to the windows of `target`. A new week replaces every counter; within the
   * week, a daily bar whose day turned starts at zero while the other bar keeps its use. One
   * guarded write per call; the caller re-reads after `moved`. `ahead` names the bars a peer with
   * a later clock already moved past `target`; the other bars are still brought forward.
   *
   * Only admission and the admin reset (`admit`) change a bar's mode: they open the first day of
   * a bar that turned daily (at zero, even when that day starts with the week) and drop the day
   * of a bar that turned weekly. A settlement (`settle`) may carry a policy older than the
   * deployment's, so it only turns days of bars already daily in the record and never switches a
   * mode: a stale daily settlement can neither reopen a day over weekly use nor drop a day.
   */
  async function advance(
    record: IBalance,
    target: ReturnType<typeof weeklyWindows>,
    policy: TWeeklyBalanceConfig,
    mode: 'admit' | 'settle',
  ): Promise<{ position: 'current' | 'moved'; ahead: Set<WeeklyBar> }> {
    const week = target.week.windowStart;
    if (!record.weekly || record.weekly.windowStart < week) {
      const opened = record.weekly?.barStarts;
      const starts = dailyStarts(target, policy).filter(
        ([bar]) => mode === 'admit' || !record.weekly || opened?.[bar] != null,
      );
      await rollover(record, week, Object.fromEntries(starts));
      return { position: 'moved', ahead: new Set() };
    }
    if (record.weekly.windowStart > week) {
      return { position: 'current', ahead: new Set(WEEKLY_BARS) };
    }
    const ahead = new Set<WeeklyBar>();
    const filter: FilterQuery<IBalance> = {
      _id: record._id,
      'weekly.windowStart': record.weekly.windowStart,
    };
    const $set: Record<string, number | Date> = {};
    const $unset: Record<string, ''> = {};
    for (const bar of WEEKLY_BARS) {
      const stored = record.weekly.barStarts?.[bar];
      if (weeklyBarUnit(policy, bar) === 'week') {
        if (stored != null && mode === 'admit') {
          filter[`weekly.barStarts.${bar}`] = stored;
          $unset[`weekly.barStarts.${bar}`] = '';
        }
        continue;
      }
      const day = target[bar].windowStart;
      if (stored == null && mode === 'settle') {
        continue;
      }
      if (stored != null && stored > day) {
        ahead.add(bar);
        continue;
      }
      /** A bar without a day is turning daily: its first day opens at zero (owner's rule). */
      if (stored == null || stored < day) {
        filter[`weekly.barStarts.${bar}`] = stored ?? null;
        $set[`weekly.used.${bar}`] = 0;
        $set[`weekly.reserved.${bar}`] = 0;
        $set[`weekly.barStarts.${bar}`] = day;
      }
    }
    if (!Object.keys($set).length && !Object.keys($unset).length) {
      return { position: 'current', ahead };
    }
    await model().updateOne(filter, {
      ...(Object.keys($set).length ? { $set } : {}),
      ...(Object.keys($unset).length ? { $unset } : {}),
    });
    return { position: 'moved', ahead };
  }

  async function rollover(
    record: IBalance,
    windowStart: Date,
    barStarts?: Partial<Record<WeeklyBar, Date>>,
  ): Promise<void> {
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
            ...(barStarts && Object.keys(barStarts).length ? { barStarts } : {}),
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
      const now = new Date();
      const { position, ahead } = await advance(
        record,
        weeklyWindows(policy, now),
        policy,
        'admit',
      );
      if (position === 'moved') {
        continue;
      }
      if (ahead.has(bar) || !record.weekly) {
        /** A peer with a later clock opened this bar's next window; refuse against that window. */
        const later = recordedBarStart(record.weekly, bar, policy) ?? now;
        return { reserved: false, balance: 0, windowStart: later, bar };
      }
      const decision = balanceAdmission(record, {
        weekly: policy,
        bar,
        amount: Math.ceil(request.amount),
        now,
      });
      const windowStart = decision.windowStart!;
      // Older images may remove a new-format reservation without maintaining weekly counters.
      const totals = weeklyReservationTotals(record.reservations, record.weekly, undefined, now);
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
          'weekly.windowStart': record.weekly.windowStart,
          [`weekly.barStarts.${bar}`]: record.weekly.barStarts?.[bar] ?? null,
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
        const bar = weeklyBar(weekly.model, weekly.policy, priceKey);
        const reservationId = weekly.barReservations?.[bar] ?? weekly.reservationId;
        const held = record.reservations?.find((entry) => entry.id === reservationId);
        return {
          amount,
          weekly,
          bar,
          reservationId,
          windowStart: chargeWindow(weekly, bar, held),
        };
      });
      const latest = charges.reduce((a, b) => (b.windowStart > a.windowStart ? b : a));
      /**
       * The windows holding the latest admission: a charge never moves a record backwards. A
       * debit of a bar already daily in the record is charged to the day it settles in, so the
       * record is first brought to now: without that, a turn in flight at midnight with no
       * admission after it would land in the closed day and the new one would start at zero.
       * A weekly-only lot keeps the admission's windows (as before #665).
       */
      const turnsDay = charges.some(
        ({ weekly, bar }) =>
          weeklyBarUnit(weekly.policy, bar) === 'day' &&
          (!record.weekly || record.weekly.barStarts?.[bar] != null),
      );
      const now = new Date();
      const { position } = await advance(
        record,
        weeklyWindows(
          latest.weekly.policy,
          turnsDay && now > latest.windowStart ? now : latest.windowStart,
        ),
        latest.weekly.policy,
        'settle',
      );
      if (position === 'moved') {
        continue;
      }
      const stored = record.weekly;
      if (!stored) {
        continue;
      }
      /**
       * A weekly bar settles only in the window it was admitted in: a closed week is not charged,
       * as before #665. A daily bar never drops a debit: one admitted in a day that has since
       * closed (or before its first day opened) is charged to the bar's current window, so a turn
       * in flight at midnight still counts, against today, instead of leaking seven times a week.
       */
      const current = charges.filter(
        (entry) =>
          entry.windowStart.getTime() ===
            recordedBarStart(stored, entry.bar, entry.weekly.policy)?.getTime() ||
          weeklyBarUnit(entry.weekly.policy, entry.bar) === 'day',
      );
      if (!current.length) {
        return record;
      }
      const used = { ...stored.used };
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
      for (const { amount, weekly, bar, reservationId, windowStart } of current) {
        const candidate = holds.get(reservationId ?? '');
        /** A debit moved into the current day spends no hold: that hold is outside today's total. */
        const inWindow =
          windowStart.getTime() === recordedBarStart(stored, bar, weekly.policy)?.getTime();
        const held =
          inWindow && candidate?.weekly?.windowStart.getTime() === windowStart.getTime()
            ? candidate
            : undefined;
        /**
         * The extra credits a hold set aside stay the turn's after its day closed: a debit moved
         * into today still pays its overflow from them, so a release cannot hand back credits the
         * turn spent. Only the hold's bar share is tied to its window.
         */
        const own = held ?? (weeklyBarUnit(weekly.policy, bar) === 'day' ? candidate : undefined);
        const limit = record.weeklyLimit?.[bar] ?? weekly.policy[bar] ?? 0;
        const overflow = Math.max(0, amount - Math.max(0, limit - used[bar]));
        const available = Math.min(
          Math.max(0, credits),
          Math.max(0, credits - reserved + (own?.amount ?? 0)),
        );
        splitGuard ||= bar === 'general' && available > 0;
        const extra = bar === 'general' ? Math.min(overflow, available) : 0;
        const weeklyAmount = amount - extra;
        const releasedWeekly =
          held?.weekly?.bar === bar ? Math.min(held.weekly.amount, weeklyAmount) : 0;
        const releasedExtra = own ? Math.min(own.amount, extra) : 0;
        used[bar] += weeklyAmount;
        credits -= extra;
        reserved -= releasedExtra;
        if (own?.weekly && (releasedWeekly > 0 || releasedExtra > 0)) {
          own.amount -= releasedExtra;
          own.weekly.amount -= releasedWeekly;
          changed.add(own.id);
        }
      }
      const filter: FilterQuery<IBalance> = {
        _id: record._id,
        'weekly.windowStart': stored.windowStart,
        'weekly.barStarts.general': stored.barStarts?.general ?? null,
        'weekly.barStarts.premium': stored.barStarts?.premium ?? null,
      };
      const inc: Record<string, number> = {
        'weekly.used.general': used.general - stored.used.general,
        'weekly.used.premium': used.premium - stored.used.premium,
      };
      if (splitGuard) {
        filter['weekly.used.general'] = stored.used.general;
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
   * A reset's receipt, wherever it currently lives: its ledger row (looked up by its deterministic
   * id), the current window's marker, or a marker retained in `pendingWeeklyResets` while its
   * ledger write is owed.
   */
  async function getWeeklyReset({
    user,
    operationId,
  }: {
    user: string;
    operationId: string;
  }): Promise<WeeklyResetReceipt | null> {
    /**
     * Balance first, ledger second. A marker leaves the balance (rollover, repair `$pull`) only
     * after its ledger row is written, so a marker missing from this read is already in the ledger
     * read next. The reverse order can miss both while the repair moves it.
     */
    const marker = markerIn(await read(user), operationId);
    if (marker) {
      return receiptOf(user, marker);
    }
    return ledgerReceipt(user, operationId);
  }

  async function ledgerReceipt(
    user: string,
    operationId: string,
  ): Promise<WeeklyResetReceipt | null> {
    const row = await mongoose.models.Transaction.findOne({
      _id: resetId(user, operationId),
      user,
      tokenType: 'weekly-reset',
    })
      .select('+weeklyReset')
      .lean<{ createdAt: Date; weeklyReset?: Omit<WeeklyReset, 'at'> & { at?: Date } }>();
    return row?.weeklyReset
      ? receiptOf(user, { ...row.weeklyReset, at: row.weeklyReset.at ?? row.createdAt })
      : null;
  }

  function resetId(user: string, operationId: string): Types.ObjectId {
    return new mongoose.Types.ObjectId(resetTransactionHex(user, operationId));
  }

  /**
   * The marker push on the balance is the operation's only claim: one guarded update on one
   * document (`$ne operationId`, next slot free, window fence). A missing balance is provisioned
   * first exactly as the first admission would (`startBalance`, refill), so there is never a
   * second, balance-less path to race with. `current` is fixed when the request starts: a request
   * delayed past a rollover cannot reset the newer window.
   */
  async function decide(
    request: WeeklyResetRequest,
    policy: TWeeklyBalanceConfig,
    target: ReturnType<typeof weeklyWindows>,
  ): Promise<WeeklyResetResult> {
    const current = target.week.windowStart;
    for (let attempt = 0; attempt < 20; attempt++) {
      const record = await read(request.user);
      if (!record) {
        if (!provision) {
          throw new Error('Weekly reset needs a provisioner to create a missing balance');
        }
        /** The same fallback as `reserveBalance` when no `startBalance` is configured. */
        await provision(
          request.user,
          (await deps.resolveInitialBalance?.(request.user)) ?? { tokenCredits: 0 },
        );
        continue;
      }
      const marker = markerIn(record, request.operationId);
      if (marker) {
        await recordResetSafely(request.user, marker, record.tenantId);
        return replay(receiptOf(request.user, marker), request);
      }
      /** Read after the balance: a marker moved out of it before that read is in the ledger now. */
      const recorded = await ledgerReceipt(request.user, request.operationId);
      if (recorded) {
        return replay(recorded, request);
      }
      const { position, ahead } = await advance(record, target, policy, 'admit');
      if (position === 'moved') {
        continue;
      }
      const bars = request.bar === 'both' ? (['general', 'premium'] as const) : [request.bar];
      if (
        bars.some((bar) => ahead.has(bar)) ||
        record.weekly?.windowStart.getTime() !== current.getTime()
      ) {
        /** The window turned after this request started; an earlier same-id reset may exist. */
        const settled = await getWeeklyReset(request);
        return settled
          ? replay(settled, request)
          : { ok: false, error: { code: 'WINDOW_MISMATCH' } };
      }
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
        transactionId: resetId(request.user, request.operationId),
        resetsThisWeek: appliedSoFar + (applied ? 1 : 0),
      };
      /** Only `weekly.used` of the reset bars changes: credits and reservations are untouched. */
      const updated = await model().updateOne(
        {
          _id: record._id,
          'weekly.windowStart': current,
          'weekly.barStarts.general': record.weekly.barStarts?.general ?? null,
          'weekly.barStarts.premium': record.weekly.barStarts?.premium ?? null,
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
    /** The request's instant, taken before any await: its window never drifts to a later week. */
    const startedAt = new Date();
    if (!RESET_BARS.has(request.bar)) {
      return { ok: false, error: { code: 'INVALID_BAR' } };
    }
    /** An operation that already has a receipt answers from it, whatever the deployment says now. */
    const prior = await getWeeklyReset(request);
    if (prior) {
      return replay(prior, request);
    }
    const target = await mongoose.models.User.findOne({ _id: request.user })
      .select('tenantId')
      .lean<{ tenantId?: string }>();
    if (!target) {
      return { ok: false, error: { code: 'USER_NOT_FOUND' } };
    }
    const policy = await deps.resolvePolicy?.(request.user);
    if (!policy?.enabled) {
      return { ok: false, error: { code: 'WEEKLY_DISABLED' } };
    }
    const windows = weeklyWindows(policy, startedAt);
    if (
      request.expectedWindowStart != null &&
      request.expectedWindowStart.getTime() !== windows.week.windowStart.getTime()
    ) {
      return { ok: false, error: { code: 'WINDOW_MISMATCH' } };
    }
    /** Every write lands in the target's tenant, whatever the caller's scope. */
    return inTenantOf(target.tenantId, () => decide(request, policy, windows));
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

/** The day each daily bar starts in, for a record entering a new week. */
function dailyStarts(
  target: ReturnType<typeof weeklyWindows>,
  policy: TWeeklyBalanceConfig,
): [WeeklyBar, Date][] {
  return WEEKLY_BARS.filter((bar) => weeklyBarUnit(policy, bar) === 'day').map((bar) => [
    bar,
    target[bar].windowStart,
  ]);
}

/**
 * The window a debit was admitted in. With a daily bar the turn's bars live in different windows,
 * so each bar takes the window of its own hold; without one (a title or tool on another bar's
 * model), the bar's window around the start of the primary hold's window (the turn's charge
 * context), or around now when the context has none. A weekly-only policy keeps the
 * order it had before #665: the turn's window, then the hold's, then now.
 */
function chargeWindow(
  weekly: WeeklyCharge,
  bar: WeeklyBar,
  held: { weekly?: { bar: WeeklyBar; windowStart: Date } } | undefined,
): Date {
  const reference = weekly.windowStart ?? held?.weekly?.windowStart;
  if (!WEEKLY_BARS.some((name) => weeklyBarUnit(weekly.policy, name) === 'day')) {
    return reference ?? weeklyBarWindow(weekly.policy, bar, new Date()).windowStart;
  }
  if (held?.weekly?.bar === bar) {
    return held.weekly.windowStart;
  }
  return weeklyBarWindow(weekly.policy, bar, reference ?? new Date()).windowStart;
}
