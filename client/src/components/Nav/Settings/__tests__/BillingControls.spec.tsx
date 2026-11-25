import React from 'react';
import type { TBalanceResponse } from 'librechat-data-provider';
import { render, screen } from 'test/layout-test-utils';
import { TokenCredits } from '../BillingControls';

type BalanceQuery = { data?: TBalanceResponse; isLoading: boolean; isError: boolean };

let mockBalance: BalanceQuery;

/** The balance endpoint is the only external dependency; rendering uses the real components. */
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  useGetStartupConfig: () => ({ data: { balance: { enabled: true } } }),
  useGetUserBalance: () => mockBalance,
}));

jest.mock('~/hooks/AuthContext', () => ({
  ...jest.requireActual('~/hooks/AuthContext'),
  useAuthContext: () => ({ isAuthenticated: true }),
}));

const weekly: TBalanceResponse['weekly'] = {
  resetsAt: '2026-11-28T03:00:00.000Z',
  timezone: 'America/Fortaleza',
  general: { pct: 85, unavailable: false },
  premium: { pct: 0, unavailable: true },
  extra: 0,
};

describe('Settings > Billing balance', () => {
  test('loading uses mode-neutral copy, since the tenant mode is not known yet', () => {
    mockBalance = { isLoading: true, isError: false };
    render(<TokenCredits />);

    expect(screen.getByRole('status')).toHaveTextContent('Loading balance…');
    expect(screen.queryByText('0.00')).not.toBeInTheDocument();
  });

  test('a failed request shows an error message', () => {
    mockBalance = { isLoading: false, isError: true };
    render(<TokenCredits />);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not load your balance. Try again later.',
    );
  });

  test('weekly tenants see the bars and no raw credit balance', () => {
    mockBalance = {
      isLoading: false,
      isError: false,
      data: { tokenCredits: 123.45, autoRefillEnabled: false, weekly },
    };
    render(<TokenCredits />);

    expect(screen.getByRole('heading', { name: 'Weekly limit' })).toBeInTheDocument();
    expect(screen.getByText('85% used')).toBeInTheDocument();
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    expect(screen.queryByText('123.45')).not.toBeInTheDocument();
  });

  test('tenants without weekly keep the credit balance row', () => {
    mockBalance = {
      isLoading: false,
      isError: false,
      data: { tokenCredits: 123.45, autoRefillEnabled: false },
    };
    render(<TokenCredits />);

    expect(screen.getByText('123.45')).toBeInTheDocument();
    expect(screen.queryByText('Weekly limit')).not.toBeInTheDocument();
  });
});
