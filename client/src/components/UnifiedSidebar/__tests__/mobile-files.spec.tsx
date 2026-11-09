/* eslint-disable i18next/no-literal-string -- test fixture */
import React from 'react';
import { useSetRecoilState } from 'recoil';
import userEvent from '@testing-library/user-event';
import { render, screen, within } from 'test/layout-test-utils';
import { HISTORY_DRAWER_ID, TOOLS_DRAWER_ID } from '../constants';
import UnifiedSidebar from '../UnifiedSidebar';
import store from '~/store';

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useMediaQuery: (query: string) => query === '(max-width: 767.98px)',
}));
jest.mock('~/hooks/Nav/useSideNavLinks', () => ({
  __esModule: true,
  default: () => [
    {
      id: 'files',
      title: 'com_sidepanel_attach_files',
      label: '',
      icon: () => <svg />,
      Component: () => <input aria-label="file filter" />,
    },
  ],
}));
jest.mock('../ConversationsSection', () => ({ __esModule: true, default: () => null }));
jest.mock('../TenantBanner', () => ({ __esModule: true, default: () => null }));
jest.mock('~/components/Nav/AccountSettings', () => ({
  __esModule: true,
  default: () => <div data-testid="nav-user" />,
}));

function OpenDrawers() {
  const setHistory = useSetRecoilState(store.sidebarExpanded);
  const setTools = useSetRecoilState(store.toolsSidebarExpanded);
  return (
    <>
      <button onClick={() => setHistory(true)}>open history</button>
      <button onClick={() => setTools(true)}>open tools</button>
    </>
  );
}

/** Files live in the tools drawer on mobile, as on desktop; the history drawer
 *  holds history only (owner's request, 2026-11-09, reverting #180). */
describe('mobile files entry', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('keeps files out of the history drawer and in the tools drawer', async () => {
    render(
      <>
        <UnifiedSidebar side="left" />
        <UnifiedSidebar side="right" />
        <OpenDrawers />
      </>,
    );
    await userEvent.click(screen.getByText('open history'));
    await userEvent.click(screen.getByText('open tools'));

    const history = document.getElementById(HISTORY_DRAWER_ID) as HTMLElement;
    const tools = document.getElementById(TOOLS_DRAWER_ID) as HTMLElement;
    expect(within(history).queryByRole('button', { name: /files/i })).not.toBeInTheDocument();

    const entry = within(tools).getByRole('button', { name: 'Attach Files' });
    await userEvent.click(entry);
    expect(within(tools).getByRole('textbox', { name: 'file filter' })).toBeVisible();
  });
});
