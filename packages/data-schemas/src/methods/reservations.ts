import type { AnyBulkWriteOperation, FilterQuery, Model } from 'mongoose';
import type { IBalanceReservation, IBalance } from '~/types';
import { tenantSafeBulkWrite } from '~/utils/tenantBulkWrite';
import { recordedBarStart } from '~/utils/admission';
import logger from '~/config/winston';

export type Held = Pick<IBalanceReservation, 'id' | 'amount' | 'weekly'> & {
  bar?: 'general' | 'premium';
};

/**
 * Where `reservedCredits` cannot cover `amount`: missing, or a number below it (the counter
 * drifted from the reservations). Decimal128 and arrays are left out, because `$lt` matches them
 * too while JS reads neither as a number: the manual dry run (`withoutExpiredReservations`) has to
 * see the same set.
 */
function short(amount: number): FilterQuery<IBalance> {
  return {
    $or: [
      { reservedCredits: { $exists: false } },
      {
        $and: [
          { reservedCredits: { $lt: amount } },
          {
            $nor: [
              { reservedCredits: { $type: 'decimal' } },
              { reservedCredits: { $type: 'array' } },
            ],
          },
        ],
      },
    ],
  };
}

/** Rounds of the clamp after the guarded `$inc` missed; see `removeReservations`. */
const CLAMP_ROUNDS = 2;

/**
 * Removes reservations and releases their credits without taking `reservedCredits` below 0.
 *
 * Every write matches only while the reservation is still held at the amount read (and, with
 * `expiredBy`, still expired at that instant). The first bulk write is upstream's `$inc` of
 * −amount, sent only where the counter is not `short`, so concurrent admissions and releases
 * commute as before. If one misses, each reservation gets two disjoint writes: a compare-and-set
 * that, while the counter is `short`, pulls it and sets 0 (`max(0, reservedCredits − amount)`
 * without reading it), and the `$inc` again. They are checked one after the other, so a release
 * that moves the counter in between can make both miss: the round is sent again, up to
 * `CLAMP_ROUNDS`. A reservation already gone matches nothing, which costs only those rounds.
 * A counter that is not a number (null, a string) gets the `$inc`, which fails as it always did.
 * No pipeline update: DocumentDB refuses them.
 */
export async function removeReservations(
  Balance: Model<IBalance>,
  filter: FilterQuery<IBalance>,
  reservations: Held[],
  expiredBy?: Date,
): Promise<void> {
  for (const requested of reservations) {
    if (!requested.weekly && !requested.bar) {
      continue;
    }
    for (let attempt = 0; attempt < 20; attempt++) {
      const record = await Balance.findOne({
        $and: [
          filter,
          {
            reservations: { $elemMatch: { id: requested.id, weekly: { $exists: true } } },
          },
        ],
      })
        .select('+weekly +reservations +reservedCredits')
        .lean<IBalance>();
      const held = record?.reservations?.find((entry) => entry.id === requested.id);
      if (!record || !held?.weekly || (expiredBy && held.expiresAt > expiredBy)) {
        break;
      }
      const bar = held.weekly.bar;
      const current =
        recordedBarStart(record.weekly, bar)?.getTime() === held.weekly.windowStart.getTime();
      const result = await Balance.updateOne(
        {
          _id: record._id,
          reservations: {
            $elemMatch: {
              id: held.id,
              amount: held.amount,
              'weekly.amount': held.weekly.amount,
              'weekly.bar': held.weekly.bar,
              'weekly.windowStart': held.weekly.windowStart,
              ...(expiredBy ? { expiresAt: { $lte: expiredBy } } : {}),
            },
          },
          'weekly.windowStart': record.weekly?.windowStart ?? null,
          [`weekly.barStarts.${bar}`]: record.weekly?.barStarts?.[bar] ?? null,
          ...(current
            ? { [`weekly.reserved.${held.weekly.bar}`]: record.weekly?.reserved[held.weekly.bar] }
            : {}),
          reservedCredits: record.reservedCredits ?? null,
        },
        {
          $pull: { reservations: { id: held.id } },
          $set: {
            reservedCredits: Math.max(0, (record.reservedCredits ?? 0) - held.amount),
            ...(current
              ? {
                  [`weekly.reserved.${held.weekly.bar}`]: Math.max(
                    0,
                    (record.weekly?.reserved[held.weekly.bar] ?? 0) - held.weekly.amount,
                  ),
                }
              : {}),
          },
        },
      );
      if (result.matchedCount) {
        break;
      }
      if (attempt === 19) {
        throw new Error('Weekly reservation release exceeded its retry bound');
      }
      const delay = Math.min(10 * 2 ** attempt, 500);
      await new Promise((resolve) => setTimeout(resolve, delay + Math.random() * delay));
    }
  }
  reservations = reservations.filter((held) => !held.weekly && !held.bar);
  if (!reservations.length) {
    return;
  }
  const expiry = expiredBy ? { expiresAt: { $lte: expiredBy } } : {};
  const holding = ({ id, amount }: Held) => ({
    reservations: { $elemMatch: { id, amount, weekly: { $exists: false }, ...expiry } },
  });
  const release = (reservation: Held): AnyBulkWriteOperation<IBalance> => ({
    updateOne: {
      filter: { $and: [filter, holding(reservation), { $nor: [short(reservation.amount)] }] },
      update: {
        $pull: { reservations: { id: reservation.id } },
        $inc: { reservedCredits: -reservation.amount },
      },
    },
  });
  const clamp = (reservation: Held): AnyBulkWriteOperation<IBalance> => ({
    updateOne: {
      filter: { $and: [filter, holding(reservation), short(reservation.amount)] },
      update: { $pull: { reservations: { id: reservation.id } }, $set: { reservedCredits: 0 } },
    },
  });
  const write = async (ops: AnyBulkWriteOperation<IBalance>[]) =>
    (await tenantSafeBulkWrite(Balance, ops as AnyBulkWriteOperation[], { ordered: false }))
      .matchedCount;

  let removed = await write(reservations.map(release));
  for (let round = 1; round <= CLAMP_ROUNDS && removed < reservations.length; round++) {
    const late = await write(
      reservations.flatMap((reservation) => [clamp(reservation), release(reservation)]),
    );
    if (late > 0) {
      logger.warn('[Balance.reservations] released after the guarded $inc missed', {
        reservations: late,
      });
    }
    removed += late;
  }
}
