/**
 * @jest-environment @happy-dom/jest-environment
 */
import { renderHook } from '@testing-library/react';

import type { TStartupConfig } from 'librechat-data-provider';
import usePolicyLinks from '../usePolicyLinks';

const mockNavigate = jest.fn();

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const config = (override: Partial<NonNullable<TStartupConfig['interface']>>) =>
  ({ interface: override }) as TStartupConfig;

describe('usePolicyLinks (LabsChat)', () => {
  it('routes cookies to the internal /policies/cookies page', () => {
    const { result } = renderHook(() => usePolicyLinks(config({})));

    const cookies = result.current.find((link) => link.id === 'cookies');
    expect(cookies).toBeDefined();

    cookies?.onClick();
    expect(mockNavigate).toHaveBeenCalledWith('/policies/cookies');
  });

  it('opens privacy/terms as external links honoring openNewTab', () => {
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    const { result } = renderHook(() =>
      usePolicyLinks(
        config({
          privacyPolicy: { externalUrl: 'https://example.com/privacy', openNewTab: true },
          termsOfService: { externalUrl: 'https://example.com/terms', openNewTab: false },
        }),
      ),
    );

    expect(result.current.map((link) => link.id)).toEqual(['privacy', 'terms', 'cookies']);

    result.current.find((link) => link.id === 'privacy')?.onClick();
    expect(open).toHaveBeenCalledWith(
      'https://example.com/privacy',
      '_blank',
      'noopener,noreferrer',
    );
    open.mockRestore();
  });

  it('omits privacy/terms entries when no externalUrl is configured', () => {
    const { result } = renderHook(() => usePolicyLinks(config({})));

    expect(result.current.map((link) => link.id)).toEqual(['cookies']);
  });
});
