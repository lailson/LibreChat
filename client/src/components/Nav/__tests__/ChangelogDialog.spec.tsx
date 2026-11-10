import 'test/matchMedia.mock';
import React from 'react';
import type { Release } from '~/changelog';
import { changeLanguageSafely, initializeI18n } from '~/locales/i18n';
import ChangelogDialog, { SHOWN_RELEASES } from '../ChangelogDialog';
import { render, screen, within } from 'test/layout-test-utils';

/** Twelve releases, newest first; the newest repeats an item, as two changes can read alike. */
const mockReleases: Release[] = Array.from({ length: 12 }, (_, i) => ({
  version: `1.0.${11 - i}`,
  items: i === 0 ? ['Mesma frase.', 'Mesma frase.'] : [`Mudança ${11 - i}.`],
}));

jest.mock('~/changelog', () => ({
  changelogLang: 'pt-BR',
  get releases() {
    return mockReleases;
  },
}));

describe('ChangelogDialog', () => {
  beforeAll(async () => {
    await initializeI18n();
  });

  let spies: jest.SpyInstance[] = [];

  afterEach(async () => {
    spies.forEach((spy) => spy.mockRestore());
    spies = [];
    await changeLanguageSafely('en');
  });

  const renderOpen = () => render(<ChangelogDialog open onOpenChange={jest.fn()} />);

  it('shows the most recent releases without a landmark named after the dialog', () => {
    renderOpen();

    const dialog = screen.getByRole('dialog', { name: /what's new/i });
    expect(within(dialog).queryByRole('region', { name: /what's new/i })).not.toBeInTheDocument();

    const shown = within(within(dialog).getByRole('group'))
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent);
    expect(shown).toEqual(mockReleases.slice(0, SHOWN_RELEASES).map((r) => `Version ${r.version}`));
  });

  it('takes focus only when the notes overflow', () => {
    const { unmount } = renderOpen();
    expect(screen.getByRole('group')).not.toHaveAttribute('tabIndex');
    unmount();

    spies.push(
      jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(800),
      jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400),
    );
    renderOpen();
    expect(screen.getByRole('group')).toHaveAttribute('tabIndex', '0');
  });

  it('renders every item, including two that read the same', () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    spies.push(consoleError);
    renderOpen();

    const newest = screen.getByRole('region', { name: 'Version 1.0.11' });
    expect(within(newest).getAllByRole('listitem')).toHaveLength(2);
    expect(within(newest).getByRole('list')).toHaveAttribute('lang', 'pt-BR');
    const duplicateKey = consoleError.mock.calls.some((args) =>
      args.some((arg) => typeof arg === 'string' && arg.includes('same key')),
    );
    expect(duplicateKey).toBe(false);
  });

  it('tells an English interface that the notes are in Portuguese', () => {
    renderOpen();

    const notice = screen.getByText('Notes in Portuguese.');
    expect(notice.tagName).toBe('SPAN');
    expect(notice.previousSibling?.textContent).toBe('What changed in each version of the app.');
  });

  it('says nothing about the language when the interface is in Portuguese', async () => {
    await changeLanguageSafely('pt-BR');
    renderOpen();

    expect(screen.getByRole('dialog', { name: 'Novidades' })).toBeInTheDocument();
    expect(screen.queryByText(/notas em português/i)).not.toBeInTheDocument();
  });
});
