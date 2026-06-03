import 'test/matchMedia.mock';
import React from 'react';
import userEvent from '@testing-library/user-event';
import { render, screen, within } from 'test/layout-test-utils';
import AccountSettings from '../AccountSettings';

/**
 * Guards the LabsChat customization: a theme toggle sits to the right of the
 * Log out button in the last row. Fails if an upstream merge drops the toggle
 * or moves it out of the logout row.
 */
describe('AccountSettings', () => {
  it('renders a theme toggle beside Log out in the last row', async () => {
    render(<AccountSettings />);

    await userEvent.click(screen.getByRole('button', { name: /account settings/i }));

    const logout = await screen.findByRole('menuitem', { name: /log out/i });
    const themeToggle = screen.getByRole('button', { name: /toggle theme/i });

    const row = logout.parentElement as HTMLElement;
    expect(row).toContainElement(themeToggle);
    expect(within(row).getByRole('button', { name: /toggle theme/i })).toBe(themeToggle);
  });
});
