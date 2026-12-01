import { PrincipalType } from 'librechat-data-provider';
import type { TPrincipal } from 'librechat-data-provider';

/**
 * Key a principal by its stable local `id` when present, falling back to
 * `idOnTheSource` for principals not yet synced locally (e.g. Entra groups/users
 * that only carry an external oid).
 *
 * Keying by `idOnTheSource` alone is unsafe: the same user can be represented with a
 * different `idOnTheSource` across sources. `getResourcePermissions` returns
 * `userInfo.idOnTheSource || _id` (the external oid for OpenID/Entra users), while the
 * people-picker returns the local `_id`. That mismatch places the same principal in
 * both the `updated` and `removed` sets — and because the server applies grants before
 * revocations, the resource owner's own grant is silently revoked when they share.
 */
export const principalKey = (share: TPrincipal): string =>
  `${share.type}-${share.id ?? share.idOnTheSource}`;

type PickerType = PrincipalType.USER | PrincipalType.GROUP | PrincipalType.ROLE;

/**
 * The picker types left once whole-role grants are off the table. A `null` filter means every
 * type, so it becomes users and groups; an empty result means nothing is left to search.
 */
export function withoutRoles(
  filter: PickerType[] | null,
): Array<PrincipalType.USER | PrincipalType.GROUP> {
  if (filter == null || filter.length === 0) {
    return [PrincipalType.USER, PrincipalType.GROUP];
  }
  return filter.filter(
    (type): type is PrincipalType.USER | PrincipalType.GROUP => type !== PrincipalType.ROLE,
  );
}

/**
 * Filter people-picker results down to principals not already present in the working
 * list, keyed by the same stable identity `computeShareChanges` diffs on.
 *
 * Comparing raw `idOnTheSource` here is not enough: loaded ACL rows carry the external
 * oid for OpenID/Entra-linked users while search results carry the local `_id`, so the
 * same principal would be appended twice — and the duplicate (collapsing to the same
 * key in the diff) would silently shadow a pending role edit.
 */
export function dedupeNewShares(
  existingShares: TPrincipal[],
  newShares: TPrincipal[],
): TPrincipal[] {
  const existingKeys = new Set(existingShares.map(principalKey));
  return newShares.filter((share) => !existingKeys.has(principalKey(share)));
}

/**
 * Diff the currently-persisted shares (`currentShares`) against the working list
 * (`allShares`) to derive which principals to grant/update and which to revoke.
 */
export function computeShareChanges(
  currentShares: TPrincipal[],
  allShares: TPrincipal[],
): { updated: TPrincipal[]; removed: TPrincipal[] } {
  const originalSharesMap = new Map(currentShares.map((share) => [principalKey(share), share]));
  const allSharesMap = new Map(allShares.map((share) => [principalKey(share), share]));

  // Diff over the de-duplicated map values so a principal that appears more than once
  // in the input (possible while the add/dedupe path still keys on idOnTheSource) is
  // never emitted multiple times.
  const updated = [...allSharesMap.values()].flatMap((share) => {
    const original = originalSharesMap.get(principalKey(share));
    if (!original) {
      return [share];
    }

    const roleChanged = original.accessRoleId !== share.accessRoleId;
    const insightsChanged = original.viewInsights !== share.viewInsights;
    if (!roleChanged && !insightsChanged) {
      return [];
    }
    if (insightsChanged) {
      return [share];
    }

    const { viewInsights: _preserved, ...roleUpdate } = share;
    return [roleUpdate];
  });

  const removed = [...originalSharesMap.values()].filter(
    (share) => !allSharesMap.has(principalKey(share)),
  );

  return { updated, removed };
}

/**
 * Whether a principal's access can be changed while sharing works by consent: access that came
 * from an accepted offer (revoked or re-offered) and people added in this draft. Direct ACL access
 * granted before, the owner's included, is read-only there.
 */
export const isOfferEditable = (share: TPrincipal & { isExisting?: boolean }): boolean =>
  share.shareOfferId != null || share.isExisting !== true;

/**
 * Offer-mode counterpart of computeShareChanges: users to send an offer to (new ones, and offer
 * recipients whose role changed, which asks them again) and offers to revoke (recipients removed
 * from the list). Direct ACL principals are never part of either.
 */
export function computeOfferChanges(
  currentShares: TPrincipal[],
  allShares: TPrincipal[],
): { send: TPrincipal[]; revoke: TPrincipal[] } {
  const current = new Map(currentShares.map((share) => [principalKey(share), share]));
  const working = new Map(allShares.map((share) => [principalKey(share), share]));
  const send = [...working.values()].filter((share) => {
    if (share.type !== PrincipalType.USER) return false;
    const original = current.get(principalKey(share));
    if (!original) return true;
    return original.shareOfferId != null && original.accessRoleId !== share.accessRoleId;
  });
  const revoke = [...current.values()].filter(
    (share) =>
      share.shareOfferId != null &&
      share.shareOfferVersion != null &&
      !working.has(principalKey(share)),
  );
  return { send, revoke };
}
