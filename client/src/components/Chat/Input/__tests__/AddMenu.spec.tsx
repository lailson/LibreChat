import React from 'react';
import { render, screen } from '@testing-library/react';
import type { MenuItemProps } from '~/common';
import AddMenu from '../AddMenu';
import useFileAttachment from '../Files/useFileAttachment';
import useToolsMenuItems from '../useToolsMenuItems';

jest.mock('../Files/useFileAttachment');
jest.mock('../useToolsMenuItems');

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/components/SharePoint', () => ({
  SharePointPickerDialog: () => <div data-testid="sharepoint-dialog" />,
}));

jest.mock('@ariakit/react', () => ({
  MenuButton: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => (
    <button {...props}>{children}</button>
  ),
}));

jest.mock('@librechat/client', () => ({
  FileUpload: ({ children }: React.PropsWithChildren) => (
    <div data-testid="file-upload">{children}</div>
  ),
  TooltipAnchor: ({ render }: { render: React.ReactNode }) => <>{render}</>,
  DropdownPopup: ({ trigger, items }: { trigger: React.ReactNode; items: MenuItemProps[] }) => (
    <div data-testid="dropdown">
      <div data-testid="trigger">{trigger}</div>
      <ul data-testid="items">
        {items.map((item, i) => (
          <li
            key={i}
            data-testid={item.separate === true ? 'separator' : 'item'}
            data-label={item.label ?? ''}
          />
        ))}
      </ul>
    </div>
  ),
}));

const mockUseFileAttachment = useFileAttachment as jest.MockedFunction<typeof useFileAttachment>;
const mockUseToolsMenuItems = useToolsMenuItems as jest.MockedFunction<typeof useToolsMenuItems>;

const fileAttachmentReturn = (overrides: Partial<ReturnType<typeof useFileAttachment>> = {}) => ({
  available: false,
  items: [] as MenuItemProps[],
  inputRef: { current: null },
  handleFileChange: jest.fn(),
  isSharePointDialogOpen: false,
  setIsSharePointDialogOpen: jest.fn(),
  handleSharePointFilesSelected: jest.fn(),
  isSharePointProcessing: false,
  sharePointDownloadProgress: undefined,
  fileLimit: undefined,
  ...overrides,
});

const renderMenu = () =>
  render(<AddMenu conversation={null} disableInputs={false} showTools={true} />);

describe('AddMenu', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders null when there are no upload or tool items', () => {
    mockUseFileAttachment.mockReturnValue(fileAttachmentReturn());
    mockUseToolsMenuItems.mockReturnValue([]);

    const { container } = renderMenu();
    expect(container).toBeEmptyDOMElement();
  });

  it('renders the "+" trigger and a dropdown when items exist', () => {
    mockUseFileAttachment.mockReturnValue(fileAttachmentReturn());
    mockUseToolsMenuItems.mockReturnValue([{ label: 'tool-a' }]);

    renderMenu();
    expect(screen.getByTestId('dropdown')).toBeInTheDocument();
    expect(screen.getByLabelText('com_ui_add')).toBeInTheDocument();
  });

  it('wraps the menu in FileUpload and renders the SharePoint dialog when uploads are available', () => {
    mockUseFileAttachment.mockReturnValue(
      fileAttachmentReturn({ available: true, items: [{ label: 'upload-image' }] }),
    );
    mockUseToolsMenuItems.mockReturnValue([]);

    renderMenu();
    expect(screen.getByTestId('file-upload')).toBeInTheDocument();
    expect(screen.getByTestId('sharepoint-dialog')).toBeInTheDocument();
  });

  it('omits FileUpload/SharePoint when only tools are present', () => {
    mockUseFileAttachment.mockReturnValue(fileAttachmentReturn({ available: false, items: [] }));
    mockUseToolsMenuItems.mockReturnValue([{ label: 'tool-a' }, { label: 'tool-b' }]);

    renderMenu();
    expect(screen.queryByTestId('file-upload')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sharepoint-dialog')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('item')).toHaveLength(2);
    expect(screen.queryByTestId('separator')).not.toBeInTheDocument();
  });

  it('inserts a separator between upload and tool sections when both exist', () => {
    mockUseFileAttachment.mockReturnValue(
      fileAttachmentReturn({ available: true, items: [{ label: 'upload-image' }] }),
    );
    mockUseToolsMenuItems.mockReturnValue([{ label: 'tool-a' }]);

    renderMenu();
    expect(screen.getAllByTestId('item')).toHaveLength(2);
    expect(screen.getByTestId('separator')).toBeInTheDocument();
    const order = Array.from(screen.getByTestId('items').children).map((el) =>
      el.getAttribute('data-testid'),
    );
    expect(order).toEqual(['item', 'separator', 'item']);
  });

  it('does not insert a separator when only uploads exist', () => {
    mockUseFileAttachment.mockReturnValue(
      fileAttachmentReturn({ available: true, items: [{ label: 'upload-image' }] }),
    );
    mockUseToolsMenuItems.mockReturnValue([]);

    renderMenu();
    expect(screen.queryByTestId('separator')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('item')).toHaveLength(1);
  });
});
