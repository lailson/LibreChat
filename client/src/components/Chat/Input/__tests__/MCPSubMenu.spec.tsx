import React from 'react';
import * as Ariakit from '@ariakit/react';
import userEvent from '@testing-library/user-event';
import { render, screen, within, waitFor } from '@testing-library/react';
import { DropdownPopup, OGDialog, OGDialogContent } from '@librechat/client';
import MCPSubMenu from '../MCPSubMenu';

const mockToggleServerSelection = jest.fn();
const mockSetIsPinned = jest.fn();
const mockMCPRefresh = jest.fn();
const mockMenuProps: Ariakit.MenuProps[] = [];
const mockStoreOptions: Ariakit.MenuStoreProps[] = [];

jest.mock('@ariakit/react', () => {
  const actual = jest.requireActual('@ariakit/react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require('react');
  return {
    ...actual,
    useMenuStore: (options: Ariakit.MenuStoreProps) => {
      mockStoreOptions.push(options);
      return actual.useMenuStore(options);
    },
    Menu: R.forwardRef((props: Ariakit.MenuProps, ref: React.Ref<HTMLDivElement>) => {
      mockMenuProps.push(props);
      return R.createElement(actual.Menu, { ...props, ref });
    }),
  };
});

jest.mock('~/hooks/MCP/useMCPRefresh', () => ({
  useMCPRefresh: (options: { enabled: boolean }) => mockMCPRefresh(options),
}));

const defaultMcpServerManager = {
  isPinned: true,
  mcpValues: [] as string[],
  setIsPinned: mockSetIsPinned,
  placeholderText: 'MCP Servers',
  selectableServers: [
    { serverName: 'server-a', config: { title: 'Server A' } },
    { serverName: 'server-b', config: { title: 'Server B', description: 'Second server' } },
  ],
  connectionStatus: {},
  isInitializing: () => false,
  getConfigDialogProps: () => null,
  toggleServerSelection: mockToggleServerSelection,
  getServerStatusIconProps: () => null,
};

let mockMcpServerManager = { ...defaultMcpServerManager };

jest.mock('~/Providers', () => ({
  useBadgeRowContext: () => ({
    storageContextKey: undefined,
    mcpServerManager: mockMcpServerManager,
  }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useHasAccess: () => true,
}));

jest.mock('@librechat/client', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require('react');
  return {
    ...jest.requireActual('@librechat/client'),
    MCPIcon: ({ className }: { className?: string }) => R.createElement('span', { className }),
    PinIcon: ({ unpin }: { unpin?: boolean }) =>
      R.createElement('span', { 'data-testid': unpin ? 'unpin-icon' : 'pin-icon' }),
    Spinner: ({ className }: { className?: string }) => R.createElement('span', { className }),
  };
});

jest.mock('~/components/MCP/MCPConfigDialog', () => ({
  __esModule: true,
  default: () => null,
}));

function ParentMenu({ children }: { children: React.ReactNode }) {
  return (
    <Ariakit.MenuProvider>
      {/* eslint-disable-next-line i18next/no-literal-string */}
      <Ariakit.MenuButton>Parent</Ariakit.MenuButton>
      <Ariakit.Menu open={true}>{children}</Ariakit.Menu>
    </Ariakit.MenuProvider>
  );
}

/** The tools menu as the app renders it: the shared DropdownPopup with the submenu as an item */
function ToolsMenu() {
  return (
    <main>
      <DropdownPopup
        menuId="tools-dropdown-menu"
        isOpen={true}
        setIsOpen={jest.fn()}
        modal={false}
        portal={true}
        portalElement={() => document.querySelector<HTMLElement>('main')}
        unmountOnHide={true}
        // eslint-disable-next-line i18next/no-literal-string
        trigger={<Ariakit.MenuButton>Tools</Ariakit.MenuButton>}
        items={[{ hideOnClick: false, render: (props) => <MCPSubMenu {...props} /> }]}
      />
    </main>
  );
}

async function openToolsSubmenu() {
  await userEvent.setup().click(screen.getByText('MCP Servers'));
  const parent = screen.getByRole('menu', { name: 'Tools' });
  const submenu = screen.getByRole('menu', { name: /com_ui_mcp_servers/i });
  return { parent, submenu };
}

const rect = (x: number, y: number, width: number, height: number) =>
  ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height }) as DOMRect;

const layerOf = (menu: HTMLElement) => Number(menu.parentElement?.style.zIndex);

function renderSubMenu(props: React.ComponentProps<typeof MCPSubMenu> = {}) {
  return render(
    <ParentMenu>
      <MCPSubMenu {...props} />
    </ParentMenu>,
  );
}

describe('MCPSubMenu', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMenuProps.length = 0;
    mockStoreOptions.length = 0;
    mockMcpServerManager = { ...defaultMcpServerManager };
  });

  it('renders nothing when selectableServers is empty', () => {
    mockMcpServerManager = { ...defaultMcpServerManager, selectableServers: [] };
    renderSubMenu();
    expect(screen.queryByText('MCP Servers')).not.toBeInTheDocument();
  });

  it('renders the submenu trigger with default placeholder', () => {
    renderSubMenu();
    expect(mockMCPRefresh).toHaveBeenLastCalledWith({ enabled: false });
    expect(screen.getByText('MCP Servers')).toBeInTheDocument();
  });

  it('renders custom placeholder when provided', () => {
    renderSubMenu({ placeholder: 'Custom Label' });
    expect(screen.getByText('Custom Label')).toBeInTheDocument();
    expect(screen.queryByText('MCP Servers')).not.toBeInTheDocument();
  });

  it('refreshes the unpinned submenu while open and stops on close', async () => {
    const user = userEvent.setup();
    mockMcpServerManager = { ...defaultMcpServerManager, isPinned: false };
    renderSubMenu();

    await user.click(screen.getByText('MCP Servers'));

    expect(mockMCPRefresh).toHaveBeenLastCalledWith({ enabled: true });
    const menu = screen.getByRole('menu', { name: /com_ui_mcp_servers/i });
    expect(menu).toBeVisible();
    expect(within(menu).getByRole('menuitemcheckbox', { name: /Server A/i })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitemcheckbox', { name: /Server B/i })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(mockMCPRefresh).toHaveBeenLastCalledWith({ enabled: false }));
  });

  it('keeps menu open after toggling a server item', async () => {
    const user = userEvent.setup();
    renderSubMenu();

    await user.click(screen.getByText('MCP Servers'));
    await user.click(screen.getByRole('menuitemcheckbox', { name: /Server A/i }));

    expect(mockToggleServerSelection).toHaveBeenCalledWith('server-a');
    expect(screen.getByRole('menu', { name: /com_ui_mcp_servers/i })).toBeVisible();
  });

  it('calls setIsPinned with toggled value when pin button is clicked', async () => {
    const user = userEvent.setup();
    mockMcpServerManager = { ...defaultMcpServerManager, isPinned: false };
    renderSubMenu();

    await user.click(screen.getByRole('button', { name: /com_ui_pin/i }));

    expect(mockSetIsPinned).toHaveBeenCalledWith(true);
  });

  it('arrow-key navigation wraps from last item to first', async () => {
    const user = userEvent.setup();
    renderSubMenu();

    await user.click(screen.getByText('MCP Servers'));
    const items = screen.getAllByRole('menuitemcheckbox');
    expect(items).toHaveLength(2);

    await user.click(items[1]);
    expect(items[1]).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemradio', { name: 'com_ui_all' })).toHaveFocus();
  });

  it('pin button shows unpin label when pinned', () => {
    mockMcpServerManager = { ...defaultMcpServerManager, isPinned: true };
    renderSubMenu();
    expect(screen.getByRole('button', { name: /com_ui_unpin/i })).toBeInTheDocument();
  });

  it('pin button shows pin label when not pinned', () => {
    mockMcpServerManager = { ...defaultMcpServerManager, isPinned: false };
    renderSubMenu();
    expect(screen.getByRole('button', { name: /com_ui_pin/i })).toBeInTheDocument();
  });

  it('layers the submenu wrapper above the tools menu wrapper', async () => {
    render(<ToolsMenu />);
    const { parent, submenu } = await openToolsSubmenu();

    await waitFor(() => expect(layerOf(submenu)).toBeGreaterThan(layerOf(parent)));
    expect(layerOf(parent)).toBe(50);
  });

  it('stays above the tools menu and takes pointer events inside a modal dialog', async () => {
    render(
      <OGDialog open={true} onOpenChange={jest.fn()}>
        <OGDialogContent>
          <ToolsMenu />
        </OGDialogContent>
      </OGDialog>,
    );
    const { parent, submenu } = await openToolsSubmenu();

    await waitFor(() => expect(layerOf(submenu)).toBeGreaterThan(layerOf(parent)));
    expect(layerOf(parent)).toBeGreaterThan(50);
    /* Radix sets `pointer-events: none` on body, which jsdom does not inherit: read the override */
    expect(document.body.style.pointerEvents).toBe('none');
    expect(submenu.style.pointerEvents).toBe('auto');
  });

  it("measures the submenu's anchor from the tools menu that owns the item", async () => {
    render(<ToolsMenu />);
    const { parent } = await openToolsSubmenu();
    const item = screen.getByTestId('tools-menu-mcp');
    jest.spyOn(parent, 'getBoundingClientRect').mockReturnValue(rect(60, 530, 226, 166));
    jest.spyOn(item, 'getBoundingClientRect').mockReturnValue(rect(69, 647, 208, 40));

    const submenuProps = mockMenuProps.findLast((props) => props.getAnchorRect != null);
    expect(submenuProps?.getAnchorRect?.(item)).toEqual({ x: 60, y: 647, width: 226, height: 40 });
  });

  it('prefers the right side, then the left, then opens past the item over the menu', () => {
    renderSubMenu();

    const submenuProps = mockMenuProps.find((props) => props.getAnchorRect != null);
    expect(mockStoreOptions).toContainEqual(expect.objectContaining({ placement: 'right-end' }));
    expect(submenuProps).toMatchObject({
      gutter: 4,
      flip: 'right-start left-end left-start bottom-start bottom-end top-start top-end',
    });
  });

  it('scales in from the transform origin Ariakit computes for the placement', async () => {
    const user = userEvent.setup();
    renderSubMenu();

    await user.click(screen.getByText('MCP Servers'));

    const menu = screen.getByRole('menu', { name: /com_ui_mcp_servers/i });
    expect(menu).not.toHaveClass('animate-popover-left');
    expect(menu).toHaveClass('origin-[var(--popover-transform-origin)]');
    await waitFor(() =>
      expect(menu.parentElement?.style.getPropertyValue('--popover-transform-origin')).not.toBe(''),
    );
  });

  it("opens an item's tooltip inside the submenu, on its layer, within a dialog", async () => {
    mockMcpServerManager = {
      ...defaultMcpServerManager,
      getServerStatusIconProps: (serverName: string) => ({
        serverName,
        isInitializing: true,
        canCancel: true,
        onCancel: jest.fn(),
        onConfigClick: jest.fn(),
      }),
    } as unknown as typeof defaultMcpServerManager;
    render(
      <OGDialog open={true} onOpenChange={jest.fn()}>
        <OGDialogContent>
          <ToolsMenu />
        </OGDialogContent>
      </OGDialog>,
    );
    const { submenu } = await openToolsSubmenu();

    await userEvent
      .setup()
      .hover(within(submenu).getAllByRole('button', { name: 'com_ui_cancel' })[0]);

    const tooltip = await screen.findByRole('tooltip', {}, { timeout: 3000 });
    expect(submenu).toContainElement(tooltip);
  });
});
