import React from 'react';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import CategoryAdminControls from '../CategoryAdminControls';

const mockMutate = jest.fn();

jest.mock('~/data-provider', () => ({
  useCreateAgentCategoryMutation: (options?: { onSuccess?: () => void }) => ({
    mutate: mockMutate,
    isLoading: false,
    ...options,
  }),
  useUpdateAgentCategoryMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useDeleteAgentCategoryMutation: () => ({ mutate: jest.fn(), isLoading: false }),
}));

jest.mock('~/hooks/useLocalize', () => () => (key: string) => key);

const mockUser = { role: 'USER' };
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: mockUser }),
}));

jest.mock('@librechat/client', () => ({
  ...(jest.requireActual('@librechat/client') as Record<string, unknown>),
  useToastContext: () => ({ showToast: jest.fn() }),
}));

describe('CategoryAdminControls (TASK-346)', () => {
  const user = userEvent.setup();

  beforeEach(() => {
    mockMutate.mockClear();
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
});
