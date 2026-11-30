import { Tools } from 'librechat-data-provider';
import type { TEphemeralAgent, TModelSpec } from 'librechat-data-provider';

/**
 * Whether an ephemeral agent gets LibreChat's `web_search` tool.
 *
 * `webSearch: true` on the spec turns the tool on; `webSearch: false` refuses
 * it, whatever the user's toggle says — an operator sets it on a spec whose
 * model searches by itself, where the tool would duplicate the provider's own
 * search. Unset, the user's toggle decides. The toggle is client state (kept
 * per conversation in the browser), so the refusal has to live here.
 */
export function wantsWebSearch(
  ephemeralAgent: Pick<TEphemeralAgent, 'web_search'> | null | undefined,
  modelSpec: Pick<TModelSpec, 'webSearch'> | null | undefined,
): boolean {
  if (modelSpec?.webSearch === false) {
    return false;
  }
  return ephemeralAgent?.web_search === true || modelSpec?.webSearch === true;
}

/**
 * Whether an added agent built from an ephemeral primary keeps `web_search`.
 *
 * It inherits the primary's tools, so the primary's toggle carries over; its
 * own spec still has the last word, refusing the tool (`webSearch: false`) on
 * a model that searches natively, or adding it when the primary had none.
 */
export function inheritsWebSearch(
  primaryTools: readonly string[],
  chatToggles: Pick<TEphemeralAgent, 'web_search'> | null | undefined,
  modelSpec: Pick<TModelSpec, 'webSearch'> | null | undefined,
): boolean {
  if (modelSpec?.webSearch === false) {
    return false;
  }
  return primaryTools.includes(Tools.web_search) || wantsWebSearch(chatToggles, modelSpec);
}
