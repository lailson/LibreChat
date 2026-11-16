import 'test/matchMedia.mock';
import React from 'react';
import type { Release } from '~/changelog';
import { changeLanguageSafely, initializeI18n } from '~/locales/i18n';
import ChangelogDialog, { SHOWN_RELEASES } from '../ChangelogDialog';
import { render, screen, within } from 'test/layout-test-utils';

/** Fourteen releases, newest first: the newest repeats an item, as two changes can read
 *  alike, and has fixes too; the second has nothing to say and is never shown; the third
 *  has only fixes; the fourth and older ones have only new features. */
const mockReleases: Release[] = Array.from({ length: 14 }, (_, i) => {
  const version = `1.0.${13 - i}`;
  if (i === 0) {
    return { version, novidades: ['Mesma frase.', 'Mesma frase.'], correcoes: ['Conserto.'] };
  }
  if (i === 1) {
    return { version, novidades: [], correcoes: [] };
  }
  if (i === 2) {
    return { version, novidades: [], correcoes: ['Só conserto.'] };
  }
  return { version, novidades: [`Mudança ${13 - i}.`], correcoes: [] };
});
const [newest, empty, fixesOnly, newOnly] = mockReleases;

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

  const renderOpen = () => render(<ChangelogDialog onOpenChange={jest.fn()} />);

  it('shows the most recent releases without a landmark named after the dialog', () => {
    renderOpen();

    const dialog = screen.getByRole('dialog', { name: /what's new/i });
    expect(within(dialog).queryByRole('region', { name: /what's new/i })).not.toBeInTheDocument();

    const shown = within(within(dialog).getByRole('group'))
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent);
    expect(shown).toEqual(
      mockReleases
        .filter((r) => r !== empty)
        .slice(0, SHOWN_RELEASES)
        .map((r) => `Version ${r.version}`),
    );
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

    const latest = screen.getByRole('region', { name: `Version ${newest.version}` });
    const features = within(latest).getByRole('list', { name: 'New features' });
    expect(within(features).getAllByRole('listitem')).toHaveLength(2);
    expect(features).toHaveAttribute('lang', 'pt-BR');
    const fixes = within(latest).getByRole('list', { name: 'Fixes' });
    expect(
      within(fixes)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Conserto.']);
    const duplicateKey = consoleError.mock.calls.some((args) =>
      args.some((arg) => typeof arg === 'string' && arg.includes('same key')),
    );
    expect(duplicateKey).toBe(false);
  });

  it('leaves out a kind of change the release does not have', () => {
    renderOpen();

    const release = screen.getByRole('region', { name: `Version ${fixesOnly.version}` });
    expect(
      within(release)
        .getAllByRole('heading', { level: 4 })
        .map((h) => h.textContent),
    ).toEqual(['Fixes']);
    expect(within(release).queryByRole('list', { name: 'New features' })).not.toBeInTheDocument();

    const newOnlyRegion = screen.getByRole('region', { name: `Version ${newOnly.version}` });
    expect(
      within(newOnlyRegion)
        .getAllByRole('heading', { level: 4 })
        .map((h) => h.textContent),
    ).toEqual(['New features']);
    expect(within(newOnlyRegion).queryByRole('list', { name: 'Fixes' })).not.toBeInTheDocument();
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
    const latest = screen.getByRole('region', { name: `Versão ${newest.version}` });
    expect(
      within(latest)
        .getAllByRole('heading', { level: 4 })
        .map((h) => h.textContent),
    ).toEqual(['Novidades', 'Correções']);
    expect(screen.queryByText(/notas em português/i)).not.toBeInTheDocument();
  });
});
