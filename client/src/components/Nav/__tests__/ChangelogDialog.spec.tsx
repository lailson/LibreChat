import 'test/matchMedia.mock';
import React from 'react';
import type { Release } from '~/changelog';
import { changeLanguageSafely, initializeI18n } from '~/locales/i18n';
import { render, screen, within } from 'test/layout-test-utils';
import ChangelogDialog from '../ChangelogDialog';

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

  afterEach(async () => {
    await changeLanguageSafely('en');
  });

  const renderOpen = () => render(<ChangelogDialog open onOpenChange={jest.fn()} />);

  it('shows the ten most recent releases in a focusable scroll region', () => {
    renderOpen();

    const dialog = screen.getByRole('dialog', { name: /what's new/i });
    const notes = within(dialog).getByRole('region', { name: /what's new/i });
    expect(notes).toHaveAttribute('tabIndex', '0');

    const shown = within(notes)
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent);
    expect(shown).toEqual(mockReleases.slice(0, 10).map((r) => `Version ${r.version}`));
  });

  it('renders every item, including two that read the same', () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    renderOpen();

    const newest = screen.getByRole('region', { name: 'Version 1.0.11' });
    expect(within(newest).getAllByRole('listitem')).toHaveLength(2);
    expect(within(newest).getByRole('list')).toHaveAttribute('lang', 'pt-BR');
    const duplicateKey = consoleError.mock.calls.some((args) =>
      args.some((arg) => typeof arg === 'string' && arg.includes('same key')),
    );
    expect(duplicateKey).toBe(false);
    consoleError.mockRestore();
  });

  it('tells an English interface that the notes are in Portuguese', () => {
    renderOpen();

    expect(screen.getByText(/notes in portuguese/i)).toBeInTheDocument();
  });

  it('says nothing about the language when the interface is in Portuguese', async () => {
    await changeLanguageSafely('pt-BR');
    renderOpen();

    expect(screen.getByRole('dialog', { name: 'Novidades' })).toBeInTheDocument();
    expect(screen.queryByText(/notas em português/i)).not.toBeInTheDocument();
  });
});
