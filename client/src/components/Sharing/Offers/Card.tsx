import { useRef, useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, Clock, FileText } from 'lucide-react';
import { Button, Spinner, useToastContext } from '@librechat/client';
import type { TShareOffer } from 'librechat-data-provider';
import {
  getShareOfferErrorCode,
  useDeferShareOfferMutation,
  useAcceptShareOfferMutation,
  useDeclineShareOfferMutation,
} from '~/data-provider';
import { getResponseStatus } from '~/utils/errors';
import { getRoleLocalizationKeys } from '~/utils';
import { useLocalize } from '~/hooks';

/** What happened to an offer in this session; the server lists only undecided ones. */
export type OfferOutcome = 'accepted' | 'declined' | 'deferred' | 'unavailable' | 'conflict';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFER_DAYS = [1, 3, 7] as const;
const DEFER_KEYS = {
  1: 'com_ui_share_offer_defer_1d',
  3: 'com_ui_share_offer_defer_3d',
  7: 'com_ui_share_offer_defer_7d',
} as const;

/** 404 and the codes that mean the sender or the resource moved on make the offer unavailable. */
const UNAVAILABLE_CODES = new Set(['NOT_FOUND', 'RESOURCE_NOT_FOUND', 'SENDER_NOT_AUTHORIZED']);

export function outcomeOfError(error: unknown): OfferOutcome | null {
  const code = getShareOfferErrorCode(error);
  if (getResponseStatus(error) === 404 || (code != null && UNAVAILABLE_CODES.has(code))) {
    return 'unavailable';
  }
  if (getResponseStatus(error) === 409 || code === 'CONFLICT') {
    return 'conflict';
  }
  return null;
}

export default function ShareOfferCard({
  offer,
  outcome,
  onOutcome,
  onReload,
}: {
  offer: TShareOffer;
  outcome?: OfferOutcome;
  onOutcome: (offerId: string, outcome: OfferOutcome) => void;
  onReload: () => void;
}) {
  const localize = useLocalize();
  /** Dates follow the language the app is shown in, not the browser's. */
  const { i18n } = useTranslation();
  const { showToast } = useToastContext();
  const [choosingReminder, setChoosingReminder] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstReminderRef = useRef<HTMLButtonElement>(null);
  const previousOutcome = useRef(outcome);
  const accept = useAcceptShareOfferMutation();
  const decline = useDeclineShareOfferMutation();
  const defer = useDeferShareOfferMutation();
  const busy = accept.isLoading || decline.isLoading || defer.isLoading;
  const isAgent = offer.resourceType === 'agent';
  const Icon = isAgent ? Bot : FileText;
  /**
   * The version the recipient saw: every decision, and every retry of it, names this one. A defer
   * moves it, so a later accept or decline names the version the defer returned.
   */
  const [version, setVersion] = useState(offer.version);
  const [deferredUntil, setDeferredUntil] = useState(offer.remindAt);
  const ref = { offerId: offer.id, version };

  /** A reload brings the offer as the server has it now; what the recipient sees is that one. */
  useEffect(() => {
    setVersion(offer.version);
    setDeferredUntil(offer.remindAt);
  }, [offer.version, offer.remindAt]);

  const fail = (error: unknown) => {
    const next = outcomeOfError(error);
    if (next) return onOutcome(offer.id, next);
    showToast({ message: localize('com_ui_share_offer_action_failed'), status: 'error' });
  };

  const name =
    offer.resourceName ||
    localize(isAgent ? 'com_ui_share_offer_unnamed_agent' : 'com_ui_share_offer_unnamed_prompt');
  const role = offer.accessRoleId
    ? localize(getRoleLocalizationKeys(offer.accessRoleId).name)
    : localize('com_ui_share_offer_unknown_role');
  const sender = offer.senderName || localize('com_ui_share_offer_unknown_sender');
  const headingId = `share-offer-${offer.id}`;

  const status = (() => {
    if (outcome === 'accepted') return localize('com_ui_share_offer_status_accepted');
    if (outcome === 'declined') return localize('com_ui_share_offer_status_declined');
    if (outcome === 'unavailable') return localize('com_ui_share_offer_status_unavailable');
    if (outcome === 'conflict') return localize('com_ui_share_offer_status_conflict');
    if (outcome === 'deferred' || offer.status === 'deferred') {
      return deferredUntil
        ? localize('com_ui_share_offer_status_deferred_var', {
            0: new Date(deferredUntil).toLocaleDateString(i18n.language || undefined),
          })
        : localize('com_ui_share_offer_status_deferred');
    }
    return localize('com_ui_share_offer_status_pending');
  })();
  const decided = outcome != null && outcome !== 'deferred';

  /**
   * A decision removes the button that had focus; the card's title takes it, so keyboard and
   * screen reader users stay on the offer they just decided and hear its new state.
   */
  useEffect(() => {
    if (outcome != null && outcome !== previousOutcome.current) headingRef.current?.focus();
    previousOutcome.current = outcome;
  }, [outcome]);

  useEffect(() => {
    if (choosingReminder) firstReminderRef.current?.focus();
  }, [choosingReminder]);

  return (
    <li
      aria-labelledby={headingId}
      aria-busy={busy}
      className="flex flex-col gap-3 rounded-xl border border-border-light p-4"
    >
      <div className="flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-tertiary text-text-secondary">
          <Icon className="size-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3
              id={headingId}
              ref={headingRef}
              tabIndex={-1}
              className="truncate text-sm font-semibold text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary"
            >
              {name}
            </h3>
            <span
              role="status"
              className="shrink-0 rounded-full bg-surface-tertiary px-2 py-0.5 text-xs text-text-secondary"
              data-testid="share-offer-status"
            >
              {status}
            </span>
          </div>
          <p className="mt-1 text-sm text-text-secondary">
            {localize('com_ui_share_offer_from_var', { 0: sender, 1: role })}
          </p>
          {outcome === 'accepted' && (
            <p className="mt-1 text-xs text-text-secondary">
              {localize(
                isAgent
                  ? 'com_ui_share_offer_accepted_hint_agent'
                  : 'com_ui_share_offer_accepted_hint_prompt',
              )}
            </p>
          )}
          {outcome === 'conflict' && (
            <div className="mt-2 flex items-center gap-2">
              <p className="text-xs text-text-secondary">
                {localize('com_ui_share_offer_conflict_hint')}
              </p>
              <Button size="sm" variant="outline" onClick={onReload}>
                {localize('com_ui_share_offer_reload')}
              </Button>
            </div>
          )}
        </div>
      </div>
      {!decided && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {choosingReminder ? (
            <div
              role="group"
              aria-label={localize('com_ui_share_offer_defer')}
              className="flex flex-wrap gap-2"
            >
              {DEFER_DAYS.map((days, index) => (
                <Button
                  key={days}
                  ref={index === 0 ? firstReminderRef : undefined}
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    const remindAt = new Date(Date.now() + days * DAY_MS).toISOString();
                    defer.mutate(
                      { ...ref, remindAt },
                      {
                        onSuccess: (decision) => {
                          setVersion(decision.version);
                          setDeferredUntil(remindAt);
                          setChoosingReminder(false);
                          onOutcome(offer.id, 'deferred');
                        },
                        onError: fail,
                      },
                    );
                  }}
                >
                  {localize(DEFER_KEYS[days])}
                </Button>
              ))}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setChoosingReminder(false)}
              >
                {localize('com_ui_cancel')}
              </Button>
            </div>
          ) : (
            <>
              {outcome !== 'deferred' && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setChoosingReminder(true)}
                  aria-label={`${localize('com_ui_share_offer_defer')}: ${name}`}
                >
                  <Clock className="mr-1 size-4" aria-hidden="true" />
                  {localize('com_ui_share_offer_defer')}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                aria-label={`${localize('com_ui_share_offer_decline')}: ${name}`}
                onClick={() =>
                  decline.mutate(ref, {
                    onSuccess: () => onOutcome(offer.id, 'declined'),
                    onError: fail,
                  })
                }
              >
                {decline.isLoading && <Spinner className="mr-1 size-4" />}
                {localize('com_ui_share_offer_decline')}
              </Button>
              <Button
                size="sm"
                variant="submit"
                disabled={busy}
                aria-label={`${localize('com_ui_share_offer_accept')}: ${name}`}
                onClick={() =>
                  accept.mutate(ref, {
                    onSuccess: () => onOutcome(offer.id, 'accepted'),
                    onError: fail,
                  })
                }
              >
                {accept.isLoading && <Spinner className="mr-1 size-4" />}
                {localize('com_ui_share_offer_accept')}
              </Button>
            </>
          )}
        </div>
      )}
    </li>
  );
}
