import React from 'react';
import { ResourceType } from 'librechat-data-provider';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/extend-expect';
import GenericGrantAccessDialog from '../GenericGrantAccessDialog';

const mockRefetchPermissions = jest.fn();
const mockUseResourcePermissionState = jest.fn();
const mockUseAuthContext = jest.fn(() => ({ user: { role: 'ADMIN' } }));
const mockUsePeoplePickerPermissions = jest.fn(() => ({
  hasPeoplePickerAccess: true,
  peoplePickerTypeFilter: '' as string | string[] | null,
}));
const mockUseCanSharePublic = jest.fn(() => true);
const mockSaveOffers = jest.fn();
const mockUseShareOfferMode = jest.fn(() => ({
  enabled: false,
  publicAdminOnly: false,
  save: mockSaveOffers,
  isSaving: false,
}));
const mockShowToast = jest.fn();
const mockLocalize = jest.fn((key: string, _values?: Record<string, string>) => key);
let mockListProps: Record<string, unknown> = {};
let mockToggleProps: Record<string, unknown> = {};

const config = {
  defaultViewerRoleId: 'viewer',
  defaultOwnerRoleId: 'owner',
  getShareMessage: () => 'Share Agent',
  getResourceUrl: () => 'http://localhost/agent/1',
  getCopyUrlMessage: () => 'Copied',
};

const baseState = (overrides: Record<string, unknown> = {}) => ({
  config,
  permissionsData: { principals: [], public: false },
  isLoadingPermissions: false,
  isFetchingPermissions: false,
  permissionsError: null,
  refetchPermissions: mockRefetchPermissions,
  updatePermissionsMutation: { isLoading: false, mutateAsync: jest.fn() },
  currentShares: [],
  currentIsPublic: false,
  currentPublicRole: 'viewer',
  isPublic: false,
  setIsPublic: jest.fn(),
  publicRole: 'viewer',
  setPublicRole: jest.fn(),
  ...overrides,
});

jest.mock('~/hooks', () => ({
  useAuthContext: () => mockUseAuthContext(),
  useLocalize: () => mockLocalize,
  useResourcePermissionState: () => mockUseResourcePermissionState(),
  usePeoplePickerPermissions: () => mockUsePeoplePickerPermissions(),
  useCanSharePublic: () => mockUseCanSharePublic(),
  useShareOfferMode: () => mockUseShareOfferMode(),
  useCopyToClipboard: () => jest.fn(),
}));

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

let mockSearchProps: Record<string, unknown> = {};
jest.mock('../PeoplePicker/UnifiedPeopleSearch', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    mockSearchProps = props;
    return <div data-testid="unified-people-search" />;
  },
}));
jest.mock('../PeoplePickerAdminSettings', () => ({
  __esModule: true,
  default: () => <div data-testid="admin-settings" />,
}));
jest.mock('../PublicSharingToggle', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    mockToggleProps = props;
    return <div data-testid="public-toggle" />;
  },
}));
jest.mock('../PeoplePicker', () => ({
  __esModule: true,
  SelectedPrincipalsList: (props: Record<string, unknown>) => {
    mockListProps = props;
    return <div data-testid="principals-list" />;
  },
}));

const renderDialog = (resourceType: ResourceType = ResourceType.AGENT) =>
  render(
    <GenericGrantAccessDialog
      resourceDbId="agent-db-1"
      resourceId="agent-1"
      resourceName="Test Agent"
      resourceType={resourceType}
    />,
  );

describe('GenericGrantAccessDialog - permissions load failure', () => {
  beforeEach(() => {
    mockUseResourcePermissionState.mockReset();
    mockRefetchPermissions.mockReset();
    mockUseAuthContext.mockReturnValue({ user: { role: 'ADMIN' } });
    mockUsePeoplePickerPermissions.mockReturnValue({
      hasPeoplePickerAccess: true,
      peoplePickerTypeFilter: '',
    });
    mockUseCanSharePublic.mockReturnValue(true);
  });

  it('renders a compact alert button (not the share trigger, not raw text) when permissions fail to load', () => {
    mockUseResourcePermissionState.mockReturnValue(
      baseState({ permissionsError: new Error('boom'), permissionsData: undefined }),
    );

    const { container } = renderDialog();

    expect(
      screen.getByRole('button', { name: 'com_ui_permissions_failed_load' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_ui_share_var' })).not.toBeInTheDocument();
    expect(container.querySelector('.spinner')).not.toBeInTheDocument();
  });

  it('retries the permissions fetch when the alert button is clicked', () => {
    mockUseResourcePermissionState.mockReturnValue(
      baseState({ permissionsError: new Error('boom'), permissionsData: undefined }),
    );

    renderDialog();

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_permissions_failed_load' }));
    expect(mockRefetchPermissions).toHaveBeenCalledTimes(1);
  });

  it('shows a spinner instead of the alert icon while refetching', () => {
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsError: new Error('boom'),
        permissionsData: undefined,
        isFetchingPermissions: true,
      }),
    );

    const { container } = renderDialog();

    expect(
      screen.getByRole('button', { name: 'com_ui_permissions_failed_load' }),
    ).toBeInTheDocument();
    expect(container.querySelector('.spinner')).toBeInTheDocument();
  });

  it('renders the normal share trigger and dialog body when permissions load successfully', () => {
    mockUseResourcePermissionState.mockReturnValue(baseState());

    renderDialog();

    expect(
      screen.queryByRole('button', { name: 'com_ui_permissions_failed_load' }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));
    const dialog = screen.getByRole('dialog');

    expect(dialog).toHaveClass('max-w-5xl', 'overflow-hidden', 'p-0');
    expect(
      screen.getByRole('heading', { level: 3, name: 'com_ui_user_group_permissions' }),
    ).toBeInTheDocument();
    expect(screen.getByText('com_ui_share_access_description')).toHaveClass('sr-only');
    expect(screen.getByTestId('unified-people-search').closest('section')).toHaveClass('w-full');
    expect(screen.getByTestId('public-toggle').parentElement).toHaveClass('border-t');
    expect(screen.getByTestId('admin-settings')).toBeInTheDocument();
    expect(dialog.firstElementChild).not.toHaveClass('border-b');
    const saveButton = screen.getByRole('button', { name: 'com_ui_save' });
    const footer = saveButton.parentElement;
    expect(footer).toHaveClass('bg-transparent');
    expect(footer).not.toHaveClass('border-t');
    expect(saveButton).toHaveClass('sm:w-auto');
    expect(saveButton).not.toHaveClass('min-w-[140px]');
    expect(screen.queryByRole('button', { name: 'com_ui_cancel' })).not.toBeInTheDocument();
  });

  it('lets an admin manage agent principals without people picker or public sharing permissions', () => {
    mockUseResourcePermissionState.mockReturnValue(baseState());
    mockUsePeoplePickerPermissions.mockReturnValue({
      hasPeoplePickerAccess: false,
      peoplePickerTypeFilter: null,
    });
    mockUseCanSharePublic.mockReturnValue(false);

    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(screen.getByTestId('unified-people-search')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 3, name: 'com_ui_user_group_permissions' }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('public-toggle')).not.toBeInTheDocument();
  });

  it('keeps the public toggle for a user with the share-public capability when offers are off', () => {
    mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
    mockUseResourcePermissionState.mockReturnValue(baseState());

    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(screen.getByTestId('public-toggle')).toBeInTheDocument();
    expect(screen.queryByTestId('share-public-direct-access')).not.toBeInTheDocument();
  });

  it('discards the draft through the shared close path', () => {
    const setIsPublic = jest.fn();
    const setPublicRole = jest.fn();
    mockUseResourcePermissionState.mockReturnValue(baseState({ setIsPublic, setPublicRole }));

    renderDialog();

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(setIsPublic).toHaveBeenCalledWith(false);
    expect(setPublicRole).toHaveBeenCalledWith('viewer');
  });
});

describe('GenericGrantAccessDialog - share offers', () => {
  const offered = {
    type: 'user',
    id: 'recipient',
    name: 'Recipient',
    accessRoleId: 'agent_viewer',
    shareOfferId: 'offer-1',
    shareOfferVersion: 1,
  };
  const owner = { type: 'user', id: 'owner', name: 'Owner', accessRoleId: 'owner' };

  beforeEach(() => {
    mockShowToast.mockReset();
    mockSaveOffers.mockReset();
    mockListProps = {};
    mockUseAuthContext.mockReturnValue({ user: { role: 'ADMIN' } });
    mockUsePeoplePickerPermissions.mockReturnValue({
      hasPeoplePickerAccess: true,
      peoplePickerTypeFilter: null,
    });
    mockUseCanSharePublic.mockReturnValue(true);
    mockUseShareOfferMode.mockReturnValue({
      enabled: true,
      publicAdminOnly: true,
      save: mockSaveOffers,
      isSaving: false,
    });
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner, offered], public: false },
        currentShares: [owner, offered],
      }),
    );
  });

  afterAll(() => {
    mockUseShareOfferMode.mockReturnValue({
      enabled: false,
      publicAdminOnly: false,
      save: mockSaveOffers,
      isSaving: false,
    });
  });

  it('hides public and insights access from a user and locks direct access', () => {
    mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(screen.queryByTestId('public-toggle')).not.toBeInTheDocument();
    expect(mockListProps.includeInsightsRole).toBe(false);
  });

  it('hides insights access and locks direct access for an admin', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(screen.getByTestId('share-offer-hint')).toHaveTextContent(
      'com_ui_share_offer_mode_hint',
    );
    expect(screen.getByTestId('unified-people-search')).toBeInTheDocument();
    expect(mockListProps.showInsightsAccess).toBe(false);
    expect(mockListProps.excludeOwnerRole).toBe(true);
    expect(mockListProps.includeInsightsRole).toBe(true); // offer mode + ADMIN
    const isLocked = mockListProps.isLocked as (share: unknown) => boolean;
    expect(isLocked({ ...owner, isExisting: true })).toBe(true);
    expect(isLocked({ ...offered, isExisting: true })).toBe(false);
  });

  it('revokes a removed offer recipient instead of writing the ACL', async () => {
    mockSaveOffers.mockResolvedValue({ sent: 0, revoked: 1, failures: [] });
    const updatePermissions = jest.fn();
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner, offered], public: false },
        currentShares: [owner, offered],
        updatePermissionsMutation: { isLoading: false, mutateAsync: updatePermissions },
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));
    act(() => (mockListProps.onRemoveHandler as (key: string) => void)('user-recipient'));
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

    await waitFor(() =>
      expect(mockSaveOffers).toHaveBeenCalledWith({
        send: [],
        revoke: [expect.objectContaining({ shareOfferId: 'offer-1', shareOfferVersion: 1 })],
      }),
    );
    expect(updatePermissions).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({
        message: 'com_ui_share_offers_revoked',
        status: 'success',
      }),
    );
  });

  it('names the people whose change could not be saved', async () => {
    mockSaveOffers.mockResolvedValue({
      sent: 0,
      revoked: 0,
      failures: [{ name: 'Recipient', code: 'CONFLICT' }],
    });
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));
    act(() => (mockListProps.onRemoveHandler as (key: string) => void)('user-recipient'));
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({
        message: 'com_ui_share_offers_partial_var',
        status: 'error',
      }),
    );
    expect(mockLocalize).toHaveBeenCalledWith('com_ui_share_offers_partial_var', {
      0: 'Recipient',
    });
  });

  it('keeps an existing group grant editable and applies it through the permission update', async () => {
    const group = {
      type: 'group',
      id: 'group-1',
      name: 'AB Advogados',
      accessRoleId: 'agent_viewer',
    };
    const updatePermissions = jest.fn();
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner, offered, group], public: false },
        currentShares: [owner, offered, group],
        updatePermissionsMutation: { isLoading: false, mutateAsync: updatePermissions },
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    const isLocked = mockListProps.isLocked as (share: unknown) => boolean;
    expect(isLocked({ ...group, isExisting: true })).toBe(false);
    expect(isLocked({ ...owner, isExisting: true })).toBe(true);

    act(() =>
      (mockListProps.onRoleChange as (key: string, role: string) => void)(
        'group-group-1',
        'agent_editor',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

    await waitFor(() =>
      expect(updatePermissions).toHaveBeenCalledWith({
        resourceType: ResourceType.AGENT,
        resourceId: 'agent-db-1',
        data: {
          updated: [
            expect.objectContaining({ type: 'group', id: 'group-1', accessRoleId: 'agent_editor' }),
          ],
          removed: [],
        },
      }),
    );
    expect(mockSaveOffers).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({
        message: 'com_ui_permissions_updated_success',
        status: 'success',
      }),
    );
  });

  it('applies group changes before offers in a mixed save', async () => {
    const group = { type: 'group', id: 'group-1', name: 'AB Advogados', accessRoleId: 'viewer' };
    const updatePermissions = jest.fn();
    mockSaveOffers.mockResolvedValue({ sent: 1, revoked: 0, failures: [] });
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner, offered, group], public: false },
        currentShares: [owner, offered, group],
        updatePermissionsMutation: { isLoading: false, mutateAsync: updatePermissions },
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    act(() => (mockListProps.onRemoveHandler as (key: string) => void)('user-recipient'));
    act(() =>
      (mockListProps.onRoleChange as (key: string, role: string) => void)(
        'group-group-1',
        'agent_editor',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

    await waitFor(() => expect(mockSaveOffers).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(updatePermissions).toHaveBeenCalledTimes(1));
    const putOrder = updatePermissions.mock.invocationCallOrder[0];
    const offersOrder = mockSaveOffers.mock.invocationCallOrder[0];
    expect(putOrder).toBeLessThan(offersOrder);
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({
        message: 'com_ui_share_offers_revoked',
        status: 'success',
      }),
    );
  });

  it('keeps offers unsent when the group update fails', async () => {
    const group = { type: 'group', id: 'group-1', name: 'AB Advogados', accessRoleId: 'viewer' };
    const updatePermissions = jest.fn().mockRejectedValue(new Error('policy'));
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner, offered, group], public: false },
        currentShares: [owner, offered, group],
        updatePermissionsMutation: { isLoading: false, mutateAsync: updatePermissions },
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    act(() => (mockListProps.onRemoveHandler as (key: string) => void)('user-recipient'));
    act(() =>
      (mockListProps.onRoleChange as (key: string, role: string) => void)(
        'group-group-1',
        'agent_editor',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

    await waitFor(() => expect(updatePermissions).toHaveBeenCalledTimes(1));
    expect(mockSaveOffers).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({
        message: 'com_ui_permissions_failed_update',
        status: 'error',
      }),
    );
  });

  it('shows an existing public grant read-only to a user in offer mode', () => {
    mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner], public: true, publicAccessRoleId: 'agent_viewer' },
        currentShares: [owner],
        currentIsPublic: true,
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));
    expect(screen.getByTestId('share-public-direct-access')).toHaveTextContent(
      'com_ui_share_public_direct_access',
    );
    expect(screen.queryByTestId('public-toggle')).not.toBeInTheDocument();
  });

  it('gives an admin the public toggle instead of the read-only note in offer mode', () => {
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner], public: true, publicAccessRoleId: 'agent_viewer' },
        currentShares: [owner],
        currentIsPublic: true,
        isPublic: true,
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(screen.getByTestId('public-toggle')).toBeInTheDocument();
    expect(mockToggleProps.isPublic).toBe(true);
    expect(screen.queryByTestId('share-public-direct-access')).not.toBeInTheDocument();
  });

  it('keeps the public toggle hidden from an admin without the share-public capability', () => {
    mockUseCanSharePublic.mockReturnValue(false);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(screen.queryByTestId('public-toggle')).not.toBeInTheDocument();
  });

  it('lets an admin make a resource public in offer mode through the permission update', async () => {
    const updatePermissions = jest.fn().mockResolvedValue({});
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner], public: false },
        currentShares: [owner],
        currentIsPublic: false,
        isPublic: true,
        publicRole: 'agent_viewer',
        updatePermissionsMutation: { isLoading: false, mutateAsync: updatePermissions },
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    });

    expect(updatePermissions).toHaveBeenCalledWith({
      resourceType: ResourceType.AGENT,
      resourceId: 'agent-db-1',
      data: { updated: [], removed: [], public: true, publicAccessRoleId: 'agent_viewer' },
    });
    expect(mockSaveOffers).not.toHaveBeenCalled();
    expect(mockShowToast).toHaveBeenCalledWith({
      message: 'com_ui_permissions_updated_success',
      status: 'success',
    });
  });

  it('lets an admin unpublish a public resource in offer mode', async () => {
    const updatePermissions = jest.fn().mockResolvedValue({});
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner], public: true, publicAccessRoleId: 'agent_viewer' },
        currentShares: [owner],
        currentIsPublic: true,
        currentPublicRole: 'agent_viewer',
        isPublic: false,
        publicRole: 'viewer',
        updatePermissionsMutation: { isLoading: false, mutateAsync: updatePermissions },
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    });

    expect(updatePermissions).toHaveBeenCalledWith({
      resourceType: ResourceType.AGENT,
      resourceId: 'agent-db-1',
      data: { updated: [], removed: [], public: false },
    });
    expect(mockSaveOffers).not.toHaveBeenCalled();
  });

  it('sends a public change from an admin together with a group change in one update', async () => {
    const group = { type: 'group', id: 'g1', name: 'Group', accessRoleId: 'viewer' };
    const updatePermissions = jest.fn().mockResolvedValue({});
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner, group], public: false },
        currentShares: [owner, group],
        currentIsPublic: false,
        isPublic: true,
        publicRole: 'agent_viewer',
        updatePermissionsMutation: { isLoading: false, mutateAsync: updatePermissions },
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));
    const onRemove = mockListProps.onRemoveHandler as (key: string) => void;
    act(() => onRemove('group-g1'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    });

    expect(updatePermissions).toHaveBeenCalledTimes(1);
    const { data } = updatePermissions.mock.calls[0][0];
    expect(data.public).toBe(true);
    expect(data.publicAccessRoleId).toBe('agent_viewer');
    expect(data.removed).toHaveLength(1);
  });

  it('offers groups as direct grants in offer mode', async () => {
    const updatePermissions = jest.fn();
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner], public: false },
        currentShares: [owner],
        updatePermissionsMutation: { isLoading: false, mutateAsync: updatePermissions },
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(mockSearchProps.typeFilter).toEqual(['user', 'group']);
    const group = { type: 'group', id: 'group-9', name: 'V.C. Advocacia' };
    act(() => (mockSearchProps.onAddPeople as (shares: unknown[]) => void)([group]));

    const isLocked = mockListProps.isLocked as (share: unknown) => boolean;
    expect(isLocked({ ...group, isExisting: false })).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

    await waitFor(() =>
      expect(updatePermissions).toHaveBeenCalledWith({
        resourceType: ResourceType.AGENT,
        resourceId: 'agent-db-1',
        data: {
          updated: [expect.objectContaining({ type: 'group', id: 'group-9' })],
          removed: [],
        },
      }),
    );
    expect(mockSaveOffers).not.toHaveBeenCalled();
  });

  it('requests only authorized types in offer mode when groups cannot be searched', () => {
    mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
    mockUsePeoplePickerPermissions.mockReturnValue({
      hasPeoplePickerAccess: true,
      peoplePickerTypeFilter: ['user'],
    });
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner], public: false },
        currentShares: [owner],
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(mockSearchProps.typeFilter).toEqual(['user']);
  });

  it('explains why no one can be invited when the role cannot look up users', () => {
    mockUsePeoplePickerPermissions.mockReturnValue({
      hasPeoplePickerAccess: true,
      peoplePickerTypeFilter: ['group'] as unknown as string,
    });
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));
    expect(screen.queryByTestId('unified-people-search')).not.toBeInTheDocument();
    expect(screen.queryByTestId('share-offer-hint')).not.toBeInTheDocument();
    expect(screen.getByTestId('share-offer-no-users')).toHaveTextContent(
      'com_ui_share_offer_no_user_search',
    );
  });
});

describe('GenericGrantAccessDialog - public sharing on MCP servers and skills', () => {
  const owner = { type: 'user', id: 'owner', name: 'Owner', accessRoleId: 'owner' };
  const publicState = (isPublic: boolean) =>
    baseState({
      permissionsData: { principals: [owner], public: isPublic },
      currentShares: [owner],
      currentIsPublic: isPublic,
      isPublic,
    });
  const shareOfferMode = (publicAdminOnly: boolean) => ({
    /** MCP servers and skills have no offers; only their public toggle changes. */
    enabled: false,
    publicAdminOnly,
    save: mockSaveOffers,
    isSaving: false,
  });

  beforeEach(() => {
    mockUseCanSharePublic.mockReturnValue(true);
    mockUsePeoplePickerPermissions.mockReturnValue({
      hasPeoplePickerAccess: true,
      peoplePickerTypeFilter: null,
    });
  });

  it.each([ResourceType.MCPSERVER, ResourceType.SKILL])(
    'shows a public %s read-only to a user while offers are on',
    (resourceType) => {
      mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
      mockUseShareOfferMode.mockReturnValue(shareOfferMode(true));
      mockUseResourcePermissionState.mockReturnValue(publicState(true));
      renderDialog(resourceType);
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

      expect(screen.queryByTestId('public-toggle')).not.toBeInTheDocument();
      expect(screen.getByTestId('share-public-direct-access')).toBeInTheDocument();
    },
  );

  it.each([ResourceType.MCPSERVER, ResourceType.SKILL])(
    'keeps the public toggle on a %s for an admin while offers are on',
    (resourceType) => {
      mockUseAuthContext.mockReturnValue({ user: { role: 'ADMIN' } });
      mockUseShareOfferMode.mockReturnValue(shareOfferMode(true));
      mockUseResourcePermissionState.mockReturnValue(publicState(true));
      renderDialog(resourceType);
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

      expect(screen.getByTestId('public-toggle')).toBeInTheDocument();
      expect(screen.queryByTestId('share-public-direct-access')).not.toBeInTheDocument();
    },
  );

  it.each([ResourceType.MCPSERVER, ResourceType.SKILL])(
    'does not offer roles in the %s picker to a user while offers are on',
    (resourceType) => {
      mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
      mockUseShareOfferMode.mockReturnValue(shareOfferMode(true));
      mockUseResourcePermissionState.mockReturnValue(publicState(false));
      renderDialog(resourceType);
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

      expect(mockSearchProps.typeFilter).toEqual(['user', 'group']);
    },
  );

  it('keeps only the people types a user may see when roles are dropped', () => {
    mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
    mockUsePeoplePickerPermissions.mockReturnValue({
      hasPeoplePickerAccess: true,
      peoplePickerTypeFilter: ['user', 'role'],
    });
    mockUseShareOfferMode.mockReturnValue(shareOfferMode(true));
    mockUseResourcePermissionState.mockReturnValue(publicState(false));
    renderDialog(ResourceType.MCPSERVER);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(mockSearchProps.typeFilter).toEqual(['user']);
  });

  it('hides the picker when roles were the only type a user could search', () => {
    mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
    mockUsePeoplePickerPermissions.mockReturnValue({
      hasPeoplePickerAccess: true,
      peoplePickerTypeFilter: ['role'],
    });
    mockUseShareOfferMode.mockReturnValue(shareOfferMode(true));
    mockUseResourcePermissionState.mockReturnValue(publicState(false));
    renderDialog(ResourceType.MCPSERVER);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(screen.queryByTestId('unified-people-search')).not.toBeInTheDocument();
    expect(screen.queryByTestId('share-offer-no-users')).not.toBeInTheDocument();
  });

  it.each([ResourceType.MCPSERVER, ResourceType.SKILL])(
    'keeps roles in the %s picker for an admin while offers are on',
    (resourceType) => {
      mockUseAuthContext.mockReturnValue({ user: { role: 'ADMIN' } });
      mockUseShareOfferMode.mockReturnValue(shareOfferMode(true));
      mockUseResourcePermissionState.mockReturnValue(publicState(false));
      renderDialog(resourceType);
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

      expect(mockSearchProps.typeFilter).toBeNull();
    },
  );

  it('keeps roles in the picker for a user when offers are off', () => {
    mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
    mockUseShareOfferMode.mockReturnValue(shareOfferMode(false));
    mockUseResourcePermissionState.mockReturnValue(publicState(false));
    renderDialog(ResourceType.MCPSERVER);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(mockSearchProps.typeFilter).toBeNull();
  });

  it('shows an existing whole-role grant read-only to a user while offers are on', () => {
    mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
    mockUseShareOfferMode.mockReturnValue(shareOfferMode(true));
    mockUseResourcePermissionState.mockReturnValue(publicState(false));
    renderDialog(ResourceType.MCPSERVER);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    const isLocked = mockListProps.isLocked as (share: { type: string }) => boolean;
    expect(isLocked({ type: 'role' })).toBe(true);
    expect(isLocked({ type: 'user' })).toBe(false);
    expect(isLocked({ type: 'group' })).toBe(false);
  });

  it('leaves whole-role grants editable for an admin while offers are on', () => {
    mockUseAuthContext.mockReturnValue({ user: { role: 'ADMIN' } });
    mockUseShareOfferMode.mockReturnValue(shareOfferMode(true));
    mockUseResourcePermissionState.mockReturnValue(publicState(false));
    renderDialog(ResourceType.MCPSERVER);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

    expect(mockListProps.isLocked).toBeUndefined();
  });

  it('explains a refused whole-role grant instead of the generic failure', async () => {
    mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
    mockUseShareOfferMode.mockReturnValue(shareOfferMode(true));
    const role = { type: 'role', id: 'USER', name: 'USER', accessRoleId: 'mcpServer_viewer' };
    const updatePermissions = jest.fn().mockRejectedValue({
      response: { status: 403, data: { error: 'PUBLIC_SHARE_ADMIN_ONLY', message: 'raw' } },
    });
    mockUseResourcePermissionState.mockReturnValue(
      baseState({
        permissionsData: { principals: [owner], public: false },
        currentShares: [owner],
        updatePermissionsMutation: { isLoading: false, mutateAsync: updatePermissions },
      }),
    );
    renderDialog(ResourceType.MCPSERVER);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));
    act(() => {
      (mockSearchProps.onAddPeople as (shares: unknown[]) => void)([role]);
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({
        message: 'com_ui_share_admin_only',
        status: 'error',
      }),
    );
    expect(mockShowToast).not.toHaveBeenCalledWith(
      expect.objectContaining({ message: 'com_ui_permissions_failed_update' }),
    );
  });

  it.each([ResourceType.MCPSERVER, ResourceType.SKILL])(
    'keeps the public toggle on a %s for a user when offers are off',
    (resourceType) => {
      mockUseAuthContext.mockReturnValue({ user: { role: 'USER' } });
      mockUseShareOfferMode.mockReturnValue(shareOfferMode(false));
      mockUseResourcePermissionState.mockReturnValue(publicState(false));
      renderDialog(resourceType);
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_share_var' }));

      expect(screen.getByTestId('public-toggle')).toBeInTheDocument();
    },
  );
});
