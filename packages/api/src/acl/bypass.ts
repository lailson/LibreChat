import { Types } from 'mongoose';

/** Looks a route's resource ID up; `null` (or `undefined`) means it does not exist here. */
export type TargetResolver = (id: string) => Promise<unknown>;

/**
 * A capability bypass skips the ACL, not the tenant. The resolver runs under the tenant plugin, so
 * a target of another tenant resolves to nothing and the request must answer 404 like any absent
 * ID, before a handler can no-op on it, upsert it or write an ACL row for it. Without a resolver
 * there is nothing to look up and the bypass stands.
 */
export async function bypassTargetExists(
  resolve: TargetResolver | null | undefined,
  id: string,
): Promise<boolean> {
  if (!resolve) {
    return true;
  }
  return (await resolve(id)) != null;
}

/** Resolves an ObjectId route parameter through `find`; a malformed ID is absent, not an error. */
export function byObjectId(find: (filter: { _id: string }) => Promise<unknown>): TargetResolver {
  return async (id) => (Types.ObjectId.isValid(id) ? find({ _id: id }) : null);
}
