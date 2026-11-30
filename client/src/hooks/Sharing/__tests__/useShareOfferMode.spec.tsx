import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AccessRoleIds, PrincipalType, ResourceType, dataService } from 'librechat-data-provider';
import type { TPrincipal } from 'librechat-data-provider';
import { useShareOfferMode } from '../useShareOfferMode';

jest.mock('librechat-data-provider', () => {
  const actual =
    jest.requireActual<typeof import('librechat-data-provider')>('librechat-data-provider');
  return { ...actual, dataService: { ...actual.dataService } };
});

let mockShareOffersEnabled = true;
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  useGetStartupConfig: () => ({ data: { shareOffersEnabled: mockShareOffersEnabled } }),
}));

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

const user = (over: Partial<TPrincipal>): TPrincipal => ({
  type: PrincipalType.USER,
  id: 'user-1',
  accessRoleId: AccessRoleIds.AGENT_VIEWER,
  ...over,
});

describe('useShareOfferMode', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockShareOffersEnabled = true;
  });

  it('applies to agents, remote agents and prompts only while the flag is on', () => {
    const enabled = (type: ResourceType) =>
      renderHook(() => useShareOfferMode(type, 'db-1'), { wrapper }).result.current.enabled;
    expect(enabled(ResourceType.AGENT)).toBe(true);
    expect(enabled(ResourceType.REMOTE_AGENT)).toBe(true);
    expect(enabled(ResourceType.PROMPTGROUP)).toBe(true);
    expect(enabled(ResourceType.MCPSERVER)).toBe(false);
    mockShareOffersEnabled = false;
    expect(enabled(ResourceType.AGENT)).toBe(false);
  });

  it('reserves public sharing to admins on every catalog resource while the flag is on', () => {
    const adminOnly = (type: ResourceType) =>
      renderHook(() => useShareOfferMode(type, 'db-1'), { wrapper }).result.current.publicAdminOnly;
    for (const type of [
      ResourceType.AGENT,
      ResourceType.REMOTE_AGENT,
      ResourceType.PROMPTGROUP,
      ResourceType.MCPSERVER,
      ResourceType.SKILL,
    ]) {
      expect(adminOnly(type)).toBe(true);
    }
    /** A conversation link is public by nature and keeps its own permission. */
    expect(adminOnly(ResourceType.SHARED_LINK)).toBe(false);
    mockShareOffersEnabled = false;
    expect(adminOnly(ResourceType.MCPSERVER)).toBe(false);
    expect(adminOnly(ResourceType.AGENT)).toBe(false);
  });

  it('offers a remote agent as its agent and revokes at the loaded version', async () => {
    const send = jest
      .spyOn(dataService, 'sendShareOffer')
      .mockResolvedValue({ offerId: 'new', status: 'pending' });
    const revoke = jest
      .spyOn(dataService, 'revokeShareOffer')
      .mockResolvedValue({ status: 'revoked', version: 3 });
    const { result } = renderHook(() => useShareOfferMode(ResourceType.REMOTE_AGENT, 'db-1'), {
      wrapper,
    });
    let outcome;
    await act(async () => {
      outcome = await result.current.save({
        send: [user({ id: 'new-user', accessRoleId: AccessRoleIds.REMOTE_AGENT_EDITOR })],
        revoke: [user({ id: 'old', shareOfferId: 'offer-9', shareOfferVersion: 2 })],
      });
    });
    expect(send).toHaveBeenCalledWith({
      resourceType: 'agent',
      resourceId: 'db-1',
      recipientId: 'new-user',
      /** The server only accepts an agent role on an agent offer. */
      accessRoleId: AccessRoleIds.AGENT_EDITOR,
    });
    expect(revoke).toHaveBeenCalledWith({ offerId: 'offer-9', version: 2 });
    expect(outcome).toEqual({ sent: 1, revoked: 1, failures: [] });
  });

  it('tries every change and names the ones that failed', async () => {
    jest
      .spyOn(dataService, 'sendShareOffer')
      .mockRejectedValueOnce({
        response: { status: 403, data: { error: 'RECIPIENT_NOT_ALLOWED' } },
      })
      .mockResolvedValueOnce({ offerId: 'ok', status: 'pending' });
    const { result } = renderHook(() => useShareOfferMode(ResourceType.AGENT, 'db-1'), {
      wrapper,
    });
    let outcome;
    await act(async () => {
      outcome = await result.current.save({
        send: [user({ id: 'a', name: 'Ana' }), user({ id: 'b', name: 'Bruno' })],
        revoke: [],
      });
    });
    expect(outcome).toEqual({
      sent: 1,
      revoked: 0,
      failures: [{ name: 'Ana', code: 'RECIPIENT_NOT_ALLOWED' }],
    });
  });

  it('fails someone without a local id without asking the server', async () => {
    const send = jest.spyOn(dataService, 'sendShareOffer');
    const { result } = renderHook(() => useShareOfferMode(ResourceType.AGENT, 'db-1'), {
      wrapper,
    });
    let outcome;
    await act(async () => {
      outcome = await result.current.save({
        send: [user({ id: undefined, name: 'Entra only', idOnTheSource: 'oid-1' })],
        revoke: [],
      });
    });
    expect(send).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      sent: 0,
      revoked: 0,
      failures: [{ name: 'Entra only', code: 'RECIPIENT_NOT_ALLOWED' }],
    });
  });
});
