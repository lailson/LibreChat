import 'test/matchMedia.mock';
import React from 'react';
import userEvent from '@testing-library/user-event';
import { dataService } from 'librechat-data-provider';
import type { TBalanceResponse } from 'librechat-data-provider';
import { render, screen } from 'test/layout-test-utils';
import AccountSettings from '../AccountSettings';

jest.mock('librechat-data-provider', () => {
  const actual =
    jest.requireActual<typeof import('librechat-data-provider')>('librechat-data-provider');
  return { ...actual, dataService: { ...actual.dataService } };
});

jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  useGetStartupConfig: () => ({ data: { balance: { enabled: true } } }),
}));

jest.mock('~/hooks/AuthContext', () => ({
  ...jest.requireActual('~/hooks/AuthContext'),
  useAuthContext: () => ({
    user: { name: 'Test', email: 'test@example.com' },
    isAuthenticated: true,
    logout: jest.fn(),
  }),
}));

const openMenu = () => userEvent.click(screen.getByRole('button', { name: /account settings/i }));

describe('AccountSettings balance entry', () => {
  afterEach(() => jest.restoreAllMocks());

  it('shows both weekly bars and their reset instead of the credit balance', async () => {
    jest.spyOn(dataService, 'getUserBalance').mockResolvedValue({
      tokenCredits: 4321,
      autoRefillEnabled: false,
      weekly: {
        resetsAt: '2026-11-28T03:00:00.000Z',
        timezone: 'America/Fortaleza',
        general: { pct: 96, unavailable: false },
        premium: { pct: 10, unavailable: false },
        extra: 0,
      },
    } satisfies TBalanceResponse);

    render(<AccountSettings />);
    await openMenu();

    expect(
      await screen.findByRole('progressbar', { name: 'General weekly usage' }),
    ).toHaveAttribute('aria-valuenow', '96');
    expect(screen.getByRole('progressbar', { name: 'Premium weekly usage' })).toBeInTheDocument();
    expect(screen.getByText('Almost exhausted: over 95% used.')).toBeInTheDocument();
    expect(screen.getByText('Resets Saturday 00:00')).toBeInTheDocument();
    expect(screen.queryByText(/4[.,]321/)).not.toBeInTheDocument();
  });

  it('keeps the credit line for tenants without weekly limits', async () => {
    jest
      .spyOn(dataService, 'getUserBalance')
      .mockResolvedValue({ tokenCredits: 4321, autoRefillEnabled: false });

    render(<AccountSettings />);
    await openMenu();

    expect(await screen.findByText(/Balance: 4[.,]321/)).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });
});
