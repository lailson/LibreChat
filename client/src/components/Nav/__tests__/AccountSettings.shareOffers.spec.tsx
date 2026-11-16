import 'test/matchMedia.mock';
import React from 'react';
import userEvent from '@testing-library/user-event';
import { dataService } from 'librechat-data-provider';
import { render, screen } from 'test/layout-test-utils';
import AccountSettings, { countWaitingOffers } from '../AccountSettings';

jest.mock('librechat-data-provider', () => {
  const actual =
    jest.requireActual<typeof import('librechat-data-provider')>('librechat-data-provider');
  return { ...actual, dataService: { ...actual.dataService } };
});

let mockShareOffersEnabled = false;
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  useGetStartupConfig: () => ({ data: { shareOffersEnabled: mockShareOffersEnabled } }),
}));

const openMenu = () => userEvent.click(screen.getByRole('button', { name: /account settings/i }));

describe('AccountSettings share offers entry', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is absent while share offers are off', async () => {
    mockShareOffersEnabled = false;
    render(<AccountSettings />);
    await openMenu();
    await screen.findByRole('menuitem', { name: /log out/i });
    expect(screen.queryByRole('menuitem', { name: 'Shared with me' })).not.toBeInTheDocument();
  });

  it('opens the inbox while share offers are on', async () => {
    mockShareOffersEnabled = true;
    jest.spyOn(dataService, 'getShareOfferInbox').mockResolvedValue({ offers: [] });
    render(<AccountSettings />);
    await openMenu();
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Shared with me' }));
    expect(await screen.findByRole('dialog', { name: 'Shared with me' })).toBeInTheDocument();
    expect(await screen.findByText('Nothing waiting for you')).toBeInTheDocument();
  });

  it('counts the offers waiting for a decision', async () => {
    mockShareOffersEnabled = true;
    const base = {
      resourceType: 'agent' as const,
      resourceId: 'r',
      senderId: 's',
      recipientId: 'me',
      requestedRoleId: 'role',
      version: 0,
      createdAt: new Date().toISOString(),
    };
    jest.spyOn(dataService, 'getShareOfferInbox').mockResolvedValue({
      offers: [
        { ...base, id: 'a', status: 'pending' },
        { ...base, id: 'b', status: 'deferred', remindAt: '2000-01-01T00:00:00.000Z' },
        { ...base, id: 'c', status: 'deferred', remindAt: '2999-01-01T00:00:00.000Z' },
      ],
    });
    render(<AccountSettings />);
    await openMenu();
    expect(
      await screen.findByRole('menuitem', { name: 'Shared with me, 2 waiting for you' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('share-offers-waiting')).toHaveTextContent('2');
  });
});

describe('countWaitingOffers', () => {
  it('marks a count that more pages may extend', () => {
    const pending = { status: 'pending' };
    expect(countWaitingOffers(undefined)).toBeUndefined();
    expect(countWaitingOffers({ offers: [] })).toBeUndefined();
    expect(countWaitingOffers({ offers: [pending, pending] })).toBe('2');
    expect(countWaitingOffers({ offers: [pending], nextCursor: 'c' })).toBe('1+');
  });
});
