import { useState } from 'react';
import { Inbox as InboxIcon, AlertCircle } from 'lucide-react';
import {
  Button,
  Spinner,
  Skeleton,
  OGDialog,
  EmptyState,
  OGDialogTitle,
  OGDialogHeader,
  OGDialogContent,
  OGDialogDescription,
} from '@librechat/client';
import type { RefObject } from 'react';
import type { OfferOutcome } from './Card';
import { useShareOfferInboxQuery, useInvalidateShareOfferInbox } from '~/data-provider';
import ShareOfferCard from './Card';
import { useLocalize } from '~/hooks';

/** The offers shared with the current user, to accept, decline or be reminded of later. */
export default function ShareOfferInbox({
  open,
  onOpenChange,
  triggerRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef?: RefObject<HTMLButtonElement | HTMLDivElement | null>;
}) {
  const localize = useLocalize();
  const inbox = useShareOfferInboxQuery(open);
  const invalidateInbox = useInvalidateShareOfferInbox();
  /** Decisions taken while the dialog is open stay visible until it closes. */
  const [outcomes, setOutcomes] = useState<Record<string, OfferOutcome>>({});
  const offers = inbox.data?.pages.flatMap((page) => page.offers) ?? [];

  const reload = () => {
    setOutcomes({});
    return inbox.refetch();
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setOutcomes({});
      invalidateInbox();
    }
    onOpenChange(next);
  };

  const body = (() => {
    if (inbox.isLoading) {
      return (
        <div className="space-y-3" aria-live="polite">
          <span className="sr-only">{localize('com_ui_loading')}</span>
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      );
    }
    if (inbox.isError) {
      return (
        <EmptyState
          icon={AlertCircle}
          title={localize('com_ui_share_offers_load_error')}
          action={
            <Button size="sm" variant="outline" onClick={() => reload()}>
              {localize('com_ui_retry')}
            </Button>
          }
        />
      );
    }
    if (offers.length === 0) {
      return (
        <EmptyState
          icon={InboxIcon}
          title={localize('com_ui_share_offers_empty')}
          description={localize('com_ui_share_offers_empty_description')}
        />
      );
    }
    return (
      <>
        <ul className="space-y-3" aria-label={localize('com_ui_share_offers_inbox')}>
          {offers.map((offer) => (
            <ShareOfferCard
              key={offer.id}
              offer={offer}
              outcome={outcomes[offer.id]}
              onOutcome={(offerId, outcome) =>
                setOutcomes((current) => ({ ...current, [offerId]: outcome }))
              }
              onReload={reload}
            />
          ))}
        </ul>
        {inbox.hasNextPage && (
          <div className="mt-3 flex justify-center">
            <Button
              size="sm"
              variant="outline"
              disabled={inbox.isFetchingNextPage}
              onClick={() => inbox.fetchNextPage()}
            >
              {inbox.isFetchingNextPage && <Spinner className="mr-1 size-4" />}
              {localize('com_ui_load_more')}
            </Button>
          </div>
        )}
      </>
    );
  })();

  return (
    <OGDialog open={open} onOpenChange={handleOpenChange} triggerRef={triggerRef}>
      <OGDialogContent className="flex max-h-[90dvh] w-11/12 max-w-2xl flex-col">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_ui_share_offers_inbox')}</OGDialogTitle>
          <OGDialogDescription>
            {localize('com_ui_share_offers_inbox_description')}
          </OGDialogDescription>
        </OGDialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={inbox.isFetching}>
          {body}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
