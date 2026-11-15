import 'test/matchMedia.mock';
import React from 'react';
import userEvent from '@testing-library/user-event';
import { render, screen, within } from 'test/layout-test-utils';
import { changelogLang, releases } from '~/changelog';
import { SHOWN_RELEASES } from '../ChangelogDialog';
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

  it("opens What's new from the Help menu with the most recent releases", async () => {
    render(<AccountSettings />);

    await userEvent.click(screen.getByRole('button', { name: /account settings/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^help$/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /what's new/i }));

    const dialog = await screen.findByRole('dialog', { name: /what's new/i });
    const shown = releases
      .filter((release) => release.novidades.length + release.correcoes.length > 0)
      .slice(0, SHOWN_RELEASES);
    for (const release of shown) {
      const section = within(dialog).getByRole('region', {
        name: `Version ${release.version}`,
      });
      const items = within(section).getAllByRole('listitem');
      expect(items.map((item) => item.textContent)).toEqual([
        ...release.novidades,
        ...release.correcoes,
      ]);
      within(section)
        .getAllByRole('list')
        .forEach((list) => expect(list).toHaveAttribute('lang', changelogLang));
    }
  });
});
