import 'test/matchMedia.mock';
import React from 'react';
import userEvent from '@testing-library/user-event';
import { dataService } from 'librechat-data-provider';
import { render, screen } from 'test/layout-test-utils';
import AccountSettings from '../AccountSettings';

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
});
