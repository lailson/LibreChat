import React from 'react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { AccessRoleIds, dataService } from 'librechat-data-provider';
import type { TShareOffer } from 'librechat-data-provider';
import ShareOfferInbox from '../Inbox';

jest.mock('librechat-data-provider', () => {
  const actual =
    jest.requireActual<typeof import('librechat-data-provider')>('librechat-data-provider');
  return { ...actual, dataService: { ...actual.dataService } };
});

const mockShowToast = jest.fn();
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

const mockLanguage = 'pt-BR';
jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({ i18n: { language: mockLanguage } }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

const offer = (overrides: Partial<TShareOffer> = {}): TShareOffer => ({
  id: 'offer-1',
  resourceType: 'agent',
  resourceId: 'agent-1',
  senderId: 'sender-1',
  recipientId: 'me',
  requestedRoleId: 'role-1',
  status: 'pending',
  version: 0,
  createdAt: new Date().toISOString(),
  senderName: 'Ana',
  resourceName: 'Contract reviewer',
  accessRoleId: AccessRoleIds.AGENT_VIEWER,
  ...overrides,
});

const conflict = () =>
  Object.assign(new Error('conflict'), {
    status: 409,
    response: { status: 409, data: { error: 'CONFLICT' } },
  });
const gone = () =>
  Object.assign(new Error('gone'), {
    status: 404,
    response: { status: 404, data: { error: 'NOT_FOUND' } },
  });

function renderInbox() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retryDelay: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ShareOfferInbox open onOpenChange={jest.fn()} />
    </QueryClientProvider>,
  );
}

const card = async (name = 'Contract reviewer') =>
  (await screen.findByRole('heading', { name })).closest('li') as HTMLElement;

describe('ShareOfferInbox', () => {
  afterEach(() => jest.restoreAllMocks());

  it('names the sender, the resource and the role of each offer', async () => {
    jest.spyOn(dataService, 'getShareOfferInbox').mockResolvedValue({ offers: [offer()] });
    renderInbox();
    const item = await card();
    expect(
      within(item).getByText('com_ui_share_offer_from_var:Ana|com_ui_role_viewer'),
    ).toBeInTheDocument();
    expect(within(item).getByTestId('share-offer-status')).toHaveTextContent(
      'com_ui_share_offer_status_pending',
    );
  });

  it('writes the deferral date in the app language', async () => {
    const remindAt = '2031-03-04T12:00:00.000Z';
    jest
      .spyOn(dataService, 'getShareOfferInbox')
      .mockResolvedValue({ offers: [offer({ status: 'deferred', remindAt })] });
    const spy = jest.spyOn(Date.prototype, 'toLocaleDateString');
    renderInbox();
    await card();
    expect(spy).toHaveBeenCalledWith(mockLanguage);
  });

  it('shows an empty state when nothing is waiting', async () => {
    jest.spyOn(dataService, 'getShareOfferInbox').mockResolvedValue({ offers: [] });
    renderInbox();
    expect(await screen.findByText('com_ui_share_offers_empty')).toBeInTheDocument();
  });

  it('shows an error with a retry that loads the list again', async () => {
    const load = jest
      .spyOn(dataService, 'getShareOfferInbox')
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue({ offers: [offer()] });
    renderInbox();
    await userEvent.click(await screen.findByRole('button', { name: 'com_ui_retry' }));
    expect(await card()).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('loads the next page with the cursor the server returned', async () => {
    const load = jest
      .spyOn(dataService, 'getShareOfferInbox')
      .mockResolvedValueOnce({ offers: [offer()], nextCursor: 'cursor-1' })
      .mockResolvedValueOnce({ offers: [offer({ id: 'offer-2', resourceName: 'Older agent' })] });
    renderInbox();
    await userEvent.click(await screen.findByRole('button', { name: 'com_ui_load_more' }));
    expect(await card('Older agent')).toBeInTheDocument();
    expect(load).toHaveBeenLastCalledWith('cursor-1', expect.anything());
    expect(screen.queryByRole('button', { name: 'com_ui_load_more' })).not.toBeInTheDocument();
  });

  it('retries a conflicting accept with the version the recipient saw', async () => {
    jest
      .spyOn(dataService, 'getShareOfferInbox')
      .mockResolvedValue({ offers: [offer({ version: 3 })] });
    const accept = jest
      .spyOn(dataService, 'acceptShareOffer')
      .mockRejectedValueOnce(conflict())
      .mockResolvedValue({ status: 'accepted', version: 4 });
    renderInbox();
    const item = await card();
    await userEvent.click(within(item).getByRole('button', { name: /com_ui_share_offer_accept/ }));
    await waitFor(() =>
      expect(within(item).getByTestId('share-offer-status')).toHaveTextContent(
        'com_ui_share_offer_status_accepted',
      ),
    );
    expect(accept).toHaveBeenCalledTimes(2);
    expect(accept.mock.calls.map(([ref]) => ref)).toEqual([
      { offerId: 'offer-1', version: 3 },
      { offerId: 'offer-1', version: 3 },
    ]);
    expect(within(item).queryByRole('button', { name: /com_ui_share_offer_decline/ })).toBeNull();
  });

  it('marks an offer that keeps conflicting as changed and offers a reload', async () => {
    const load = jest
      .spyOn(dataService, 'getShareOfferInbox')
      .mockResolvedValue({ offers: [offer()] });
    jest.spyOn(dataService, 'acceptShareOffer').mockRejectedValue(conflict());
    renderInbox();
    const item = await card();
    await userEvent.click(within(item).getByRole('button', { name: /com_ui_share_offer_accept/ }));
    await waitFor(
      () =>
        expect(within(item).getByTestId('share-offer-status')).toHaveTextContent(
          'com_ui_share_offer_status_conflict',
        ),
      /** Three attempts, 500 ms apart. */
      { timeout: 3000 },
    );
    await userEvent.click(within(item).getByRole('button', { name: 'com_ui_share_offer_reload' }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it('accepts at the reloaded version after a conflict and a reload', async () => {
    jest
      .spyOn(dataService, 'getShareOfferInbox')
      .mockResolvedValueOnce({ offers: [offer({ version: 0 })] })
      .mockResolvedValue({ offers: [offer({ version: 1 })] });
    const accept = jest
      .spyOn(dataService, 'acceptShareOffer')
      .mockRejectedValueOnce(conflict())
      .mockRejectedValueOnce(conflict())
      .mockRejectedValueOnce(conflict())
      .mockResolvedValue({ status: 'accepted', version: 2 });
    renderInbox();
    const item = await card();
    await userEvent.click(within(item).getByRole('button', { name: /com_ui_share_offer_accept/ }));
    await userEvent.click(
      await within(item).findByRole(
        'button',
        { name: 'com_ui_share_offer_reload' },
        { timeout: 3000 },
      ),
    );
    const reloaded = await card();
    await userEvent.click(
      await within(reloaded).findByRole('button', { name: /com_ui_share_offer_accept/ }),
    );
    await waitFor(() =>
      expect(within(reloaded).getByTestId('share-offer-status')).toHaveTextContent(
        'com_ui_share_offer_status_accepted',
      ),
    );
    expect(accept.mock.calls.map(([ref]) => ref.version)).toEqual([0, 0, 0, 1]);
  });

  it('marks an offer the sender withdrew as no longer available', async () => {
    jest.spyOn(dataService, 'getShareOfferInbox').mockResolvedValue({ offers: [offer()] });
    const decline = jest.spyOn(dataService, 'declineShareOffer').mockRejectedValue(gone());
    renderInbox();
    const item = await card();
    await userEvent.click(within(item).getByRole('button', { name: /com_ui_share_offer_decline/ }));
    await waitFor(() =>
      expect(within(item).getByTestId('share-offer-status')).toHaveTextContent(
        'com_ui_share_offer_status_unavailable',
      ),
    );
    expect(decline).toHaveBeenCalledTimes(1);
  });

  it('defers to a chosen day and keeps the offer open', async () => {
    jest.spyOn(dataService, 'getShareOfferInbox').mockResolvedValue({ offers: [offer()] });
    const defer = jest
      .spyOn(dataService, 'deferShareOffer')
      .mockResolvedValue({ status: 'deferred', version: 1 });
    renderInbox();
    const item = await card();
    await userEvent.click(within(item).getByRole('button', { name: /com_ui_share_offer_defer/ }));
    await userEvent.click(
      within(item).getByRole('button', { name: 'com_ui_share_offer_defer_1d' }),
    );
    await waitFor(() =>
      expect(within(item).getByTestId('share-offer-status')).toHaveTextContent(
        'com_ui_share_offer_status_deferred_var',
      ),
    );
    const [ref] = defer.mock.calls[0];
    expect(ref).toMatchObject({ offerId: 'offer-1', version: 0 });
    expect(new Date(ref.remindAt).getTime()).toBeGreaterThan(Date.now());
    expect(within(item).getByRole('button', { name: /com_ui_share_offer_accept/ })).toBeEnabled();
  });

  it('accepts a deferred offer at the version the defer returned', async () => {
    jest.spyOn(dataService, 'getShareOfferInbox').mockResolvedValue({ offers: [offer()] });
    jest
      .spyOn(dataService, 'deferShareOffer')
      .mockResolvedValue({ status: 'deferred', version: 1 });
    const accept = jest
      .spyOn(dataService, 'acceptShareOffer')
      .mockResolvedValue({ status: 'accepted', version: 2 });
    renderInbox();
    const item = await card();
    await userEvent.click(within(item).getByRole('button', { name: /com_ui_share_offer_defer/ }));
    await userEvent.click(
      within(item).getByRole('button', { name: 'com_ui_share_offer_defer_1d' }),
    );
    await userEvent.click(
      await within(item).findByRole('button', { name: /com_ui_share_offer_accept/ }),
    );
    await waitFor(() => expect(accept).toHaveBeenCalledWith({ offerId: 'offer-1', version: 1 }));
  });

  it('moves focus to the offer and announces its state after a decision', async () => {
    jest.spyOn(dataService, 'getShareOfferInbox').mockResolvedValue({ offers: [offer()] });
    jest
      .spyOn(dataService, 'declineShareOffer')
      .mockResolvedValue({ status: 'declined', version: 1 });
    renderInbox();
    const item = await card();
    const status = within(item).getByRole('status');
    await userEvent.click(within(item).getByRole('button', { name: /com_ui_share_offer_decline/ }));
    await waitFor(() =>
      expect(within(item).getByRole('heading', { name: 'Contract reviewer' })).toHaveFocus(),
    );
    expect(status).toHaveTextContent('com_ui_share_offer_status_declined');
  });

  it('puts focus on the first reminder choice when the choices open', async () => {
    jest.spyOn(dataService, 'getShareOfferInbox').mockResolvedValue({ offers: [offer()] });
    renderInbox();
    const item = await card();
    await userEvent.click(within(item).getByRole('button', { name: /com_ui_share_offer_defer/ }));
    expect(within(item).getByRole('button', { name: 'com_ui_share_offer_defer_1d' })).toHaveFocus();
  });

  it('reports an unexpected failure without changing the offer', async () => {
    jest.spyOn(dataService, 'getShareOfferInbox').mockResolvedValue({ offers: [offer()] });
    jest
      .spyOn(dataService, 'declineShareOffer')
      .mockRejectedValue(
        Object.assign(new Error('boom'), { status: 500, response: { status: 500 } }),
      );
    renderInbox();
    const item = await card();
    await userEvent.click(within(item).getByRole('button', { name: /com_ui_share_offer_decline/ }));
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({
        message: 'com_ui_share_offer_action_failed',
        status: 'error',
      }),
    );
    expect(within(item).getByTestId('share-offer-status')).toHaveTextContent(
      'com_ui_share_offer_status_pending',
    );
  });
});
