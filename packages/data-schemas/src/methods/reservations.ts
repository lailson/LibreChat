import type { AnyBulkWriteOperation, FilterQuery, Model } from 'mongoose';
import type { IBalanceReservation, IBalance } from '~/types';
import { tenantSafeBulkWrite } from '~/utils/tenantBulkWrite';

type Held = Pick<IBalanceReservation, 'id' | 'amount'>;

/**
 * Removes reservations and releases their credits without taking `reservedCredits` below 0.
 *
 * Every write matches only while the reservation is still held at the amount read (and, with
 * `expiredBy`, still expired at that instant). The first bulk write releases with `$inc`, guarded
 * by `reservedCredits ≥ amount`, so concurrent admissions and releases commute as before. When
 * one misses, a second bulk write sends its complement, then the `$inc` again: a compare-and-set
 * that, while `reservedCredits` is below the amount or missing (the counter drifted from the
 * reservations), pulls the reservation and sets 0, which is `max(0, reservedCredits − amount)`
 * without reading it. The two filters are disjoint and both pin the reservation, so at most one
 * applies, and each is atomic on the value it finds. No pipeline update: DocumentDB refuses
 * them. A counter that is not a number (null, a string) matches neither, and the reservation
 * stays.
 */
export async function removeReservations(
  Balance: Model<IBalance>,
  filter: FilterQuery<IBalance>,
  reservations: Held[],
  expiredBy?: Date,
): Promise<void> {
  const expiry = expiredBy ? { expiresAt: { $lte: expiredBy } } : {};
  const release = ({ id, amount }: Held): AnyBulkWriteOperation<IBalance> => ({
    updateOne: {
      filter: {
        ...filter,
        reservations: { $elemMatch: { id, amount, ...expiry } },
        reservedCredits: { $gte: amount },
      },
      update: { $pull: { reservations: { id } }, $inc: { reservedCredits: -amount } },
    },
  });
  const clamp = ({ id, amount }: Held): AnyBulkWriteOperation<IBalance> => ({
    updateOne: {
      filter: {
        ...filter,
        reservations: { $elemMatch: { id, amount, ...expiry } },
        $or: [{ reservedCredits: { $lt: amount } }, { reservedCredits: { $exists: false } }],
      },
      update: { $pull: { reservations: { id } }, $set: { reservedCredits: 0 } },
    },
  });
  const released = await tenantSafeBulkWrite(
    Balance,
    reservations.map(release) as AnyBulkWriteOperation[],
    { ordered: false },
  );
  if (released.matchedCount === reservations.length) {
    return;
  }
  const retries = reservations.flatMap((reservation) => [clamp(reservation), release(reservation)]);
  await tenantSafeBulkWrite(Balance, retries as AnyBulkWriteOperation[], { ordered: false });
}
