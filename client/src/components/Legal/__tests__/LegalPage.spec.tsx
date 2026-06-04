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

describe('LegalPage — external/internal toggle (LabsChat)', () => {
  let replace: jest.SpyInstance;

  beforeEach(() => {
    replace = jest.spyOn(window.location, 'replace').mockImplementation(() => {});
  });

  afterEach(() => {
    replace.mockRestore();
  });

  it('redirects when external is true, even if inline content exists', () => {
    mockStartupConfig({
      external: true,
      externalUrl: 'https://example.com/cookies',
      pageContent: 'inline cookies body',
    });

    const { container } = renderPage();

    expect(replace).toHaveBeenCalledWith('https://example.com/cookies');
    expect(container).toBeEmptyDOMElement();
  });

  it('renders inline content when not external, even if externalUrl is also set', () => {
    mockStartupConfig({
      externalUrl: 'https://example.com/cookies',
      pageContent: 'inline cookies body',
    });

    renderPage();

    expect(screen.getByTestId('markdown')).toHaveTextContent('inline cookies body');
    expect(replace).not.toHaveBeenCalled();
  });

  it('falls back to redirect for legacy external-only configs (url, no content, no flag)', () => {
    mockStartupConfig({ externalUrl: 'https://example.com/cookies' });

    const { container } = renderPage();

    expect(replace).toHaveBeenCalledWith('https://example.com/cookies');
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the generic unconfigured message when nothing is configured', () => {
    mockStartupConfig({});

    renderPage();

    expect(screen.getByText('com_ui_policy_unconfigured')).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it('renders an Intl-localized lastUpdated when present', () => {
    mockStartupConfig({ pageContent: 'body', lastUpdated: '2026-06-04' });

    renderPage();

    expect(screen.getByText(/com_ui_last_updated/)).toHaveTextContent(/2026/);
  });
});
