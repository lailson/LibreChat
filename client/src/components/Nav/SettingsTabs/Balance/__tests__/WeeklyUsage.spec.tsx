import React from 'react';
import type { TWeeklyBalanceView } from 'librechat-data-provider';
import { render, screen, within } from 'test/layout-test-utils';
import { formatWeeklyReset, weeklyBarStatus } from '../weekly';
import WeeklyUsage from '../WeeklyUsage';

const view = (overrides: Partial<TWeeklyBalanceView> = {}): TWeeklyBalanceView => ({
  resetsAt: '2026-11-28T03:00:00.000Z',
  timezone: 'America/Fortaleza',
  general: { pct: 12, unavailable: false },
  premium: { pct: 0, unavailable: false },
  extra: 0,
  ...overrides,
});

describe('weekly helpers', () => {
  test('formats the reset in the configured zone, not the browser zone', () => {
    expect(formatWeeklyReset('2026-11-28T03:00:00.000Z', 'America/Fortaleza', 'pt-BR')).toBe(
      'sábado, 00:00',
    );
    expect(formatWeeklyReset('2026-11-28T03:00:00.000Z', 'America/Fortaleza', 'en')).toBe(
      'Saturday 00:00',
    );
  });

  test('warns at 80 and 95, exhausts at 100 and reports unavailable first', () => {
    expect(weeklyBarStatus({ pct: 79, unavailable: false })).toBe('ok');
    expect(weeklyBarStatus({ pct: 80, unavailable: false })).toBe('warning');
    expect(weeklyBarStatus({ pct: 94, unavailable: false })).toBe('warning');
    expect(weeklyBarStatus({ pct: 95, unavailable: false })).toBe('critical');
    expect(weeklyBarStatus({ pct: 100, unavailable: false })).toBe('exhausted');
    expect(weeklyBarStatus({ pct: 0, unavailable: true })).toBe('unavailable');
  });
});

describe('WeeklyUsage', () => {
  test('renders both bars with percentages, accessible values and the reset', () => {
    render(<WeeklyUsage weekly={view({ premium: { pct: 40, unavailable: false } })} />);

    const general = screen.getByRole('progressbar', { name: 'General weekly usage' });
    expect(general).toHaveAttribute('aria-valuenow', '12');
    expect(screen.getByRole('progressbar', { name: 'Premium weekly usage' })).toHaveAttribute(
      'aria-valuenow',
      '40',
    );
    expect(screen.getByText('12% used')).toBeInTheDocument();
    expect(screen.getByText('40% used')).toBeInTheDocument();
    expect(screen.getByText(/^Resets Saturday 00:00$/)).toBeInTheDocument();
    expect(screen.queryByText(/Extra credits/)).not.toBeInTheDocument();
  });

  test('an unused week shows 0% without warnings', () => {
    render(<WeeklyUsage weekly={view({ general: { pct: 0, unavailable: false } })} />);

    expect(screen.getAllByText('0% used')).toHaveLength(2);
    expect(screen.queryByText(/Over 80%|Almost exhausted|Exhausted/)).not.toBeInTheDocument();
  });

  test('warns at 80% and 95% next to the bar that crossed the threshold', () => {
    render(
      <WeeklyUsage
        weekly={view({
          general: { pct: 81, unavailable: false },
          premium: { pct: 96, unavailable: false },
        })}
      />,
    );

    const general = screen.getByRole('group', { name: 'General' });
    expect(within(general).getByText('Over 80% of this limit used.')).toBeInTheDocument();
    const premium = screen.getByRole('group', { name: 'Premium' });
    expect(within(premium).getByText('Almost exhausted: over 95% used.')).toBeInTheDocument();
  });

  test('an exhausted bar says it waits for the reset', () => {
    render(<WeeklyUsage weekly={view({ general: { pct: 100, unavailable: false } })} />);

    expect(
      within(screen.getByRole('group', { name: 'General' })).getByText(
        'Exhausted until the reset.',
      ),
    ).toBeInTheDocument();
  });

  test('an exhausted general bar with extra credits says requests now use them', () => {
    render(
      <WeeklyUsage
        weekly={view({
          general: { pct: 100, unavailable: false },
          premium: { pct: 100, unavailable: false },
          extra: 2500,
        })}
      />,
    );

    const general = screen.getByRole('group', { name: 'General' });
    expect(
      within(general).getByText('Weekly limit reached; using extra credits.'),
    ).toBeInTheDocument();
    expect(within(general).queryByText('Exhausted until the reset.')).not.toBeInTheDocument();
    /** Extra credits never pay for premium models. */
    const premium = screen.getByRole('group', { name: 'Premium' });
    expect(within(premium).getByText('Exhausted until the reset.')).toBeInTheDocument();
  });

  test('a bar with limit 0 is shown as unavailable instead of a percentage', () => {
    render(<WeeklyUsage weekly={view({ premium: { pct: 0, unavailable: true } })} />);

    const premium = screen.getByRole('group', { name: 'Premium' });
    expect(within(premium).getByText('Unavailable')).toBeInTheDocument();
    expect(within(premium).queryByRole('progressbar')).not.toBeInTheDocument();
    expect(within(premium).queryByText(/% used/)).not.toBeInTheDocument();
  });

  test('shows extra credits only when there are any', () => {
    render(<WeeklyUsage weekly={view({ extra: 1500 })} />);

    expect(screen.getByText('Extra credits: 1,500')).toBeInTheDocument();
  });

  test('a daily General says it resets every day; the week reset stays for Premium', () => {
    render(
      <WeeklyUsage
        heading
        weekly={view({
          general: {
            pct: 30,
            unavailable: false,
            window: 'day',
            resetsAt: '2026-11-26T03:00:00.000Z',
          },
        })}
      />,
    );

    const general = screen.getByRole('group', { name: 'General' });
    expect(within(general).getByText('Resets every day at 00:00')).toBeInTheDocument();
    expect(
      within(general).getByRole('progressbar', { name: 'General daily usage' }),
    ).toHaveAttribute('aria-valuenow', '30');
    const premium = screen.getByRole('group', { name: 'Premium' });
    expect(within(premium).queryByText(/every day/)).not.toBeInTheDocument();
    expect(screen.getByText(/^Premium resets Saturday 00:00$/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Usage limits' })).toBeInTheDocument();
  });

  test('a daily General exhausted with extra credits says the daily limit was reached', () => {
    render(
      <WeeklyUsage
        weekly={view({
          extra: 10,
          general: {
            pct: 100,
            unavailable: false,
            window: 'day',
            resetsAt: '2026-11-26T03:00:00.000Z',
          },
        })}
      />,
    );

    const general = screen.getByRole('group', { name: 'General' });
    expect(
      within(general).getByText('Daily limit reached; using extra credits.'),
    ).toBeInTheDocument();
  });
});
