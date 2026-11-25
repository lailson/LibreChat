import { weekWindow, classifyWeeklyModel } from 'librechat-data-provider';
import type { WeeklyBar, TWeeklyBalanceConfig } from 'librechat-data-provider';
import type { Model } from 'mongoose';
import type {
  IBalance,
  WeeklyReset,
  WeeklyResetRequest,
  WeeklyResetResult,
  BalanceReservationRequest,
  BalanceReservationResult,
  WeeklyCharge,
} from '~/types';
import { balanceAdmission, weeklyReservationTotals } from '~/utils/admission';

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
) {
  const model = () => mongoose.models.Balance as Model<IBalance>;
  const read = (user: string) =>
    model()
      .findOne({ user })
      .sort({ _id: 1 })
      .select('+weekly +reservations +reservedCredits')
      .lean<IBalance>();
  const fence = (record: IBalance) => ({
    _id: record._id,
    tokenCredits: record.tokenCredits ?? null,
    reservedCredits: record.reservedCredits ?? null,
    weekly: record.weekly ?? null,
    reservations: record.reservations ?? null,
    weeklyLimit: record.weeklyLimit ?? null,
  });

  async function recordReset(user: string, reset: WeeklyReset): Promise<void> {
    if (!reset.transactionId || !reset.operationId) {
      return;
    }
    await mongoose.models.Transaction.updateOne(
      { _id: reset.transactionId },
      {
        $setOnInsert: {
          user,
          tokenType: 'weekly-reset',
          context: 'weekly-reset',
          rawAmount: 0,
          tokenValue: 0,
          rate: 0,
          createdAt: reset.at,
          weeklyReset: {
            actor: reset.actor,
            reason: reset.reason,
            bar: reset.bar,
            windowStart: reset.windowStart,
            operationId: reset.operationId,
          },
        },
      },
      { upsert: true },
    );
  }

  async function rollover(record: IBalance, windowStart: Date): Promise<void> {
    for (const reset of record.weekly?.resets ?? []) {
      await recordReset(record.user.toString(), reset);
    }
    await model().updateOne(fence(record), {
      $set: {
        weekly: {
          windowStart,
          used: { general: 0, premium: 0 },
          reserved: { general: 0, premium: 0 },
          resets: [],
        },
      },
    });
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
        return { reserved: false, balance: 0 };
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
        return { reserved: false, balance: decision.available };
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
          $or: [
            { reservedCredits: { $lte: Math.max(0, record.tokenCredits) - reservation.amount } },
            { reservedCredits: { $exists: false } },
          ],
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

  async function charge(user: string, amount: number, charge: WeeklyCharge): Promise<IBalance> {
    const billingBar = charge.bar ?? weeklyBar(charge.model, charge.policy, priceKey);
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
      const held = record.reservations?.find((entry) => entry.id === charge.reservationId);
      const bar = charge.bar ?? held?.weekly?.bar ?? billingBar;
      const { tz, weekday, hour } = charge.policy.reset;
      const windowStart =
        charge.windowStart ??
        held?.weekly?.windowStart ??
        weekWindow(new Date(), tz, weekday, hour).windowStart;
      if (!record.weekly || record.weekly.windowStart < windowStart) {
        await rollover(record, windowStart);
        continue;
      }
      // An old admission may not debit the new week's bucket or permanent extra credits.
      if (record.weekly.windowStart > windowStart) {
        return record;
      }
      const limit = record.weeklyLimit?.[bar] ?? charge.policy[bar] ?? 0;
      const overflow = Math.max(0, amount - Math.max(0, limit - record.weekly.used[bar]));
      const extraAvailable = Math.max(
        0,
        record.tokenCredits - (record.reservedCredits ?? 0) + (held?.amount ?? 0),
      );
      const extraAmount = bar === 'general' ? Math.min(overflow, extraAvailable) : 0;
      // Unfunded overflow remains visible as usage: an admitted request always finishes.
      const weeklyAmount = amount - extraAmount;
      const releasedWeekly =
        held?.weekly?.bar === bar ? Math.min(held.weekly.amount, weeklyAmount) : 0;
      const releasedExtra = held ? Math.min(held.amount, extraAmount) : 0;
      const reservations = record.reservations?.map((entry) =>
        entry.id === held?.id
          ? {
              ...entry,
              amount: entry.amount - releasedExtra,
              weekly: entry.weekly
                ? { ...entry.weekly, amount: entry.weekly.amount - releasedWeekly }
                : undefined,
            }
          : entry,
      );
      const updated = await model()
        .findOneAndUpdate(
          fence(record),
          {
            $inc: {
              [`weekly.used.${bar}`]: weeklyAmount,
              [`weekly.reserved.${bar}`]: -releasedWeekly,
              reservedCredits: -releasedExtra,
            },
            $set: {
              tokenCredits: Math.max(0, record.tokenCredits - extraAmount),
              ...(reservations ? { reservations } : {}),
            },
          },
          { new: true },
        )
        .lean<IBalance>();
      if (updated) {
        return updated;
      }
      await retry(attempt);
    }
    throw new Error('Weekly balance settlement exceeded its retry bound');
  }

  async function resetWindow(request: WeeklyResetRequest): Promise<WeeklyResetResult> {
    if (!request.weekly.enabled) {
      return { ok: false, error: { code: 'weekly_disabled' } };
    }
    const { tz, weekday, hour } = request.weekly.reset;
    const current = weekWindow(new Date(), tz, weekday, hour).windowStart;
    if (current.getTime() !== request.windowStart.getTime()) {
      return { ok: false, error: { code: 'weekly_window_changed' } };
    }
    for (let attempt = 0; attempt < 20; attempt++) {
      const record = await read(request.user);
      if (!record || record.weekly?.windowStart.getTime() !== current.getTime()) {
        return { ok: false, error: { code: 'weekly_window_changed' } };
      }
      const prior = record.weekly.resets.find((entry) => entry.operationId === request.operationId);
      if (prior) {
        await recordReset(request.user, prior);
        return { ok: true };
      }
      if (record.weekly.resets.length >= request.weekly.maxResetsPerWeek) {
        return { ok: false, error: { code: 'weekly_reset_limit' } };
      }
      const reset: WeeklyReset = {
        at: new Date(),
        actor: request.actor,
        reason: request.reason,
        bar: request.bar,
        windowStart: current,
        operationId: request.operationId,
        transactionId: new mongoose.Types.ObjectId(),
      };
      const bars = request.bar === 'both' ? ['general', 'premium'] : [request.bar];
      const updated = await model().updateOne(
        { _id: record._id, 'weekly.windowStart': current, 'weekly.resets': record.weekly.resets },
        {
          $set: Object.fromEntries(bars.map((bar) => [`weekly.used.${bar}`, 0])),
          $push: { 'weekly.resets': reset },
        },
      );
      if (updated.matchedCount) {
        await recordReset(request.user, reset);
        return { ok: true };
      }
      await retry(attempt);
    }
    throw new Error('Weekly reset exceeded its retry bound');
  }

  return { reserve, charge, resetWindow };
}

/** Same bounded backoff strategy as legacy balance writes; avoids synchronized CAS retries. */
function retry(attempt: number): Promise<void> {
  const delay = Math.min(10 * 2 ** attempt, 500);
  return new Promise((resolve) => setTimeout(resolve, delay + Math.random() * delay));
}
