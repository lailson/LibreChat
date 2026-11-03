/* eslint-disable i18next/no-literal-string -- test fixture */
import React from 'react';
import { useSetRecoilState } from 'recoil';
import userEvent from '@testing-library/user-event';
import { render, screen } from 'test/layout-test-utils';
import { HISTORY_DRAWER_ID } from '../constants';
import UnifiedSidebar from '../UnifiedSidebar';
import store from '~/store';

let mockMobile = true;
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useMediaQuery: (query: string) => mockMobile && query === '(max-width: 767.98px)',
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

function OpenHistory() {
  const setOpen = useSetRecoilState(store.sidebarExpanded);
  return <button onClick={() => setOpen(true)}>open history</button>;
}

describe('mobile files entry', () => {
  beforeEach(() => {
    mockMobile = true;
    localStorage.clear();
  });

  it('shows a labelled entry in the history drawer and opens the files panel', async () => {
    render(
      <>
        <UnifiedSidebar />
        <OpenHistory />
      </>,
    );
    await screen.findByTestId('nav-user');
    await userEvent.click(screen.getByText('open history'));
    const entry = screen.getByRole('button', { name: 'Files' });
    expect(entry).toHaveTextContent('Files');
    expect(document.getElementById(HISTORY_DRAWER_ID)).toContainElement(entry);
    await userEvent.click(entry);
    expect(screen.getByRole('textbox', { name: 'file filter' })).toBeVisible();
    expect(entry).toHaveAttribute('aria-pressed', 'true');
  });

  it('does not add the entry to the desktop history sidebar', async () => {
    mockMobile = false;
    render(<UnifiedSidebar />);
    await screen.findByTestId('nav-user');
    expect(screen.queryByRole('button', { name: 'Files' })).not.toBeInTheDocument();
  });
});
