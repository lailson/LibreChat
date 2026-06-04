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
  it('navigates internally when a policy is not external (has inline content)', () => {
    const { result } = renderHook(() =>
      usePolicyLinks(config({ cookiesPolicy: { pageContent: 'cookies body' } })),
    );

    const cookies = result.current.find((link) => link.id === 'cookies');
    expect(cookies).toBeDefined();

    cookies?.onClick();
    expect(mockNavigate).toHaveBeenCalledWith('/policies/cookies');
  });

  it('opens an external link when external is true, honoring openNewTab', () => {
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    const { result } = renderHook(() =>
      usePolicyLinks(
        config({
          privacyPolicy: {
            external: true,
            externalUrl: 'https://example.com/privacy',
            openNewTab: true,
          },
        }),
      ),
    );

    result.current.find((link) => link.id === 'privacy')?.onClick();
    expect(open).toHaveBeenCalledWith(
      'https://example.com/privacy',
      '_blank',
      'noopener,noreferrer',
    );
    open.mockRestore();
  });

  it('orders entries privacy, tos, cookies and respects each flag', () => {
    const { result } = renderHook(() =>
      usePolicyLinks(
        config({
          privacyPolicy: { external: true, externalUrl: 'https://example.com/privacy' },
          termsOfService: { pageContent: 'terms body' },
          cookiesPolicy: { pageContent: 'cookies body' },
        }),
      ),
    );

    expect(result.current.map((link) => link.id)).toEqual(['privacy', 'tos', 'cookies']);

    result.current.find((link) => link.id === 'tos')?.onClick();
    expect(mockNavigate).toHaveBeenCalledWith('/policies/tos');
  });

  it('omits a policy with neither content nor externalUrl', () => {
    const { result } = renderHook(() =>
      usePolicyLinks(config({ cookiesPolicy: { pageContent: 'cookies body' } })),
    );

    expect(result.current.map((link) => link.id)).toEqual(['cookies']);
  });
});
