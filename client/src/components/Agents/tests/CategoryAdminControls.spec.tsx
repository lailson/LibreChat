import React from 'react';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import CategoryAdminControls from '../CategoryAdminControls';

const mockMutate = jest.fn();
const mockDeleteMutate = jest.fn();
/** The hooks' captured options: the tests fire onError/onSuccess by hand. */
const hookOptions: Record<
  string,
  { onSuccess?: (...a: unknown[]) => void; onError?: (e: unknown) => void } | undefined
> = {};

jest.mock('~/data-provider', () => ({
  useCreateAgentCategoryMutation: (options?: { onSuccess?: (...args: unknown[]) => void }) => {
    hookOptions.create = options;
    return { mutate: mockMutate, isLoading: false };
  },
  useUpdateAgentCategoryMutation: (options?: { onSuccess?: (...args: unknown[]) => void }) => {
    hookOptions.update = options;
    return { mutate: jest.fn(), isLoading: false };
  },
  useDeleteAgentCategoryMutation: (options?: { onSuccess?: (...a: unknown[]) => void }) => {
    hookOptions.delete = options;
    return { mutate: mockDeleteMutate, isLoading: false };
  },
}));

jest.mock('~/hooks/useLocalize', () => () => (key: string) => key);

const mockUser = { role: 'USER' };
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: mockUser }),
}));

const mockShowToast = jest.fn();
jest.mock('@librechat/client', () => ({
  ...(jest.requireActual('@librechat/client') as Record<string, unknown>),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

describe('CategoryAdminControls (TASK-346)', () => {
  const user = userEvent.setup();

  beforeEach(() => {
    mockMutate.mockClear();
    mockDeleteMutate.mockClear();
    mockShowToast.mockClear();
    mockUser.role = 'USER';
  });

  it('renders nothing for non-admins', () => {
    const { container } = render(<CategoryAdminControls />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders only the new-tab button for admins without a custom active tab', () => {
    mockUser.role = 'ADMIN';
    render(<CategoryAdminControls activeCategory={{ value: 'all', label: 'All', count: 3 }} />);
    expect(screen.getByTestId('category-admin-new')).toBeInTheDocument();
    expect(screen.queryByTestId('category-admin-edit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('category-admin-delete')).not.toBeInTheDocument();
  });

  it('offers edit and delete for a custom active tab', () => {
    mockUser.role = 'ADMIN';
    render(
      <CategoryAdminControls
        activeCategory={{ value: 'juridico', label: 'Jurídico', count: 0, custom: true }}
      />,
    );
    expect(screen.getByTestId('category-admin-new')).toBeInTheDocument();
    expect(screen.getByTestId('category-admin-edit')).toBeInTheDocument();
    expect(screen.getByTestId('category-admin-delete')).toBeInTheDocument();
  });

  it('refuses to create a tab without a name', async () => {
    mockUser.role = 'ADMIN';
    render(<CategoryAdminControls />);
    await user.click(screen.getByTestId('category-admin-new'));
    await user.click(screen.getByRole('button', { name: 'com_ui_create' }));
    expect(mockMutate).not.toHaveBeenCalled();
    expect(await screen.findByText('com_agents_tabs_name_required')).toBeInTheDocument();
  });

  it('creates a tab with the typed name', async () => {
    mockUser.role = 'ADMIN';
    render(<CategoryAdminControls />);
    await user.click(screen.getByTestId('category-admin-new'));
    await user.type(screen.getByLabelText('com_agents_tabs_name'), 'Jurídico');
    await user.click(screen.getByRole('button', { name: 'com_ui_create' }));
    expect(mockMutate).toHaveBeenCalledWith({ label: 'Jurídico', description: '' });
  });

  it('localizes the server TAB_EXISTS code into the toast', async () => {
    mockUser.role = 'ADMIN';
    render(<CategoryAdminControls />);
    await user.click(screen.getByTestId('category-admin-new'));
    await user.type(screen.getByLabelText('com_agents_tabs_name'), 'Jurídico');
    await user.click(screen.getByRole('button', { name: 'com_ui_create' }));
    hookOptions.create?.onError?.({ response: { data: { code: 'TAB_EXISTS' } } });
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'error', message: 'com_agents_tabs_err_tab_exists' }),
    );
  });

  it('falls back to the generic message for an unknown code', async () => {
    mockUser.role = 'ADMIN';
    render(<CategoryAdminControls />);
    await user.click(screen.getByTestId('category-admin-new'));
    await user.type(screen.getByLabelText('com_agents_tabs_name'), 'Jurídico');
    await user.click(screen.getByRole('button', { name: 'com_ui_create' }));
    hookOptions.create?.onError?.({ response: { data: { code: 'SOMETHING_ELSE' } } });
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'error', message: 'com_agents_tabs_save_failed' }),
    );
  });

  it('deletes a custom tab and tells the Loja to move off it', async () => {
    mockUser.role = 'ADMIN';
    const onDeleted = jest.fn();
    render(
      <CategoryAdminControls
        activeCategory={{ value: 'juridico', label: 'Jurídico', count: 0, custom: true }}
        onDeleted={onDeleted}
      />,
    );
    await user.click(screen.getByTestId('category-admin-delete'));
    await user.click(screen.getByRole('button', { name: 'com_ui_delete' }));
    expect(mockDeleteMutate).toHaveBeenCalledWith('juridico');
    hookOptions.delete?.onSuccess?.({ message: 'Tab deleted' }, 'juridico');
    expect(onDeleted).toHaveBeenCalledWith('juridico');
  });
});
