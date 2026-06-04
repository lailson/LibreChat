/**
 * @jest-environment @happy-dom/jest-environment
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { RecoilRoot } from 'recoil';

import type { PolicyDescriptor } from '../policies';
import LegalPage from '../LegalPage';
import { useGetStartupConfig } from '~/data-provider';

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: jest.fn(),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useDocumentTitle: jest.fn(),
}));

jest.mock('~/components/Chat/Messages/Content/MarkdownLite', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}));

const cookiesDescriptor: PolicyDescriptor = {
  configKey: 'cookiesPolicy',
  titleKey: 'com_ui_cookies_policy',
};

const mockStartupConfig = (cookiesPolicy: unknown) => {
  (useGetStartupConfig as jest.Mock).mockReturnValue({
    data: { appTitle: 'LabsChat', interface: { cookiesPolicy } },
  });
};

const renderPage = () =>
  render(
    <RecoilRoot>
      <LegalPage descriptor={cookiesDescriptor} />
    </RecoilRoot>,
  );

describe('LegalPage — render precedence (LabsChat)', () => {
  let replace: jest.SpyInstance;

  beforeEach(() => {
    replace = jest.spyOn(window.location, 'replace').mockImplementation(() => {});
  });

  afterEach(() => {
    replace.mockRestore();
  });

  it('renders inline content as a page even when externalUrl is also set (inline-first)', () => {
    mockStartupConfig({
      externalUrl: 'https://example.com/cookies',
      modalTitle: 'Cookies',
      modalContent: 'inline cookies body',
    });

    renderPage();

    expect(screen.getByTestId('markdown')).toHaveTextContent('inline cookies body');
    expect(replace).not.toHaveBeenCalled();
  });

  it('redirects to externalUrl only when there is no inline content', () => {
    mockStartupConfig({ externalUrl: 'https://example.com/cookies' });

    const { container } = renderPage();

    expect(replace).toHaveBeenCalledWith('https://example.com/cookies');
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the generic unconfigured message when neither inline nor external is set', () => {
    mockStartupConfig({});

    renderPage();

    expect(screen.getByText('com_ui_policy_unconfigured')).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it('renders an Intl-localized lastUpdated when present', () => {
    mockStartupConfig({ modalContent: 'body', lastUpdated: '2026-06-04' });

    renderPage();

    expect(screen.getByText(/com_ui_last_updated/)).toHaveTextContent(/2026/);
  });
});
