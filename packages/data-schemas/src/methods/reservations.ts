import type { AnyBulkWriteOperation, FilterQuery, Model } from 'mongoose';
import type { IBalanceReservation, IBalance } from '~/types';
import { tenantSafeBulkWrite } from '~/utils/tenantBulkWrite';

type Held = Pick<IBalanceReservation, 'id' | 'amount'>;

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

/**
 * Removes reservations and releases their credits without taking `reservedCredits` below 0, in
 * one unordered bulk write. Each reservation gets two writes, both matched only while it is still
 * held at the amount read (and, with `expiredBy`, still expired at that instant): a
 * compare-and-set that, while the counter is `short`, pulls it and sets 0 (which is
 * `max(0, reservedCredits − amount)` without reading it), and the `$inc` of −amount everywhere
 * else. The filters are disjoint, so at most one applies, and each is atomic on the value it
 * finds; concurrent admissions and releases still commute. A counter that is not a number (null, a
 * string) gets the `$inc`, which fails as it always did. No pipeline update: DocumentDB refuses
 * them.
 */
export async function removeReservations(
  Balance: Model<IBalance>,
  filter: FilterQuery<IBalance>,
  reservations: Held[],
  expiredBy?: Date,
): Promise<void> {
  const expiry = expiredBy ? { expiresAt: { $lte: expiredBy } } : {};
  const removals = reservations.flatMap(({ id, amount }): AnyBulkWriteOperation<IBalance>[] => {
    const holding = { reservations: { $elemMatch: { id, amount, ...expiry } } };
    const pull = { reservations: { id } };
    return [
      {
        updateOne: {
          filter: { $and: [filter, holding, short(amount)] },
          update: { $pull: pull, $set: { reservedCredits: 0 } },
        },
      },
      {
        updateOne: {
          filter: { $and: [filter, holding, { $nor: [short(amount)] }] },
          update: { $pull: pull, $inc: { reservedCredits: -amount } },
        },
      },
    ];
  });
  await tenantSafeBulkWrite(Balance, removals as AnyBulkWriteOperation[], { ordered: false });
}
