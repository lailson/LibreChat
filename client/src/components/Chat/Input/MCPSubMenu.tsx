import React from 'react';
import * as Ariakit from '@ariakit/react';
import { ChevronRight } from 'lucide-react';
import { MCPIcon, PinIcon, usePopoverZIndex } from '@librechat/client';
import { matchesScope, ScopeMenuFilter, useScopeFilter } from '~/components/MCP/Scope';
import MCPServerMenuItem from '~/components/MCP/MCPServerMenuItem';
import MCPConfigDialog from '~/components/MCP/MCPConfigDialog';
import { useMCPRefresh } from '~/hooks/MCP/useMCPRefresh';
import { getSubmenuAnchorRect } from './submenu';
import { useBadgeRowContext } from '~/Providers';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

interface MCPSubMenuProps extends React.HTMLAttributes<HTMLButtonElement> {
  placeholder?: string;
}

/** Right first, then left; without room on either side, below or above the item, over the menu */
const SUBMENU_FLIP = 'right-start left-end left-start bottom-start bottom-end top-start top-end';

const MCPSubMenu = React.forwardRef<HTMLButtonElement, MCPSubMenuProps>(
  ({ placeholder, className, ...props }, ref) => {
    const localize = useLocalize();
    /* One step above the parent menu's layer; Ariakit copies it to the portal wrapper */
    const zIndex = usePopoverZIndex() + 10;
    const [scope, setScope] = useScopeFilter();
    const context = useBadgeRowContext();
    const { storageContextKey, mcpServerManager } = context ?? {};

    const menuStore = Ariakit.useMenuStore({
      focusLoop: true,
      showTimeout: 100,
      placement: 'right-end',
    });

    const isOpen = menuStore.useState('open');
    const contentElement = menuStore.useState('contentElement');
    const configDialogOpen = mcpServerManager?.getConfigDialogProps()?.isOpen === true;
    useMCPRefresh({
      enabled:
        (isOpen || configDialogOpen) && (mcpServerManager?.selectableServers.length ?? 0) > 0,
    });

    if (!mcpServerManager) {
      return null;
    }

    const {
      isPinned,
      mcpValues,
      setIsPinned,
      isInitializing,
      placeholderText,
      connectionStatus,
      selectableServers,
      getConfigDialogProps,
      toggleServerSelection,
      getServerStatusIconProps,
    } = mcpServerManager;

    if (!selectableServers || selectableServers.length === 0) {
      return null;
    }

    const configDialogProps = getConfigDialogProps();
    const getAnchorRect = (anchor: HTMLElement | null) =>
      getSubmenuAnchorRect(anchor, menuStore.parent?.getState().contentElement);
    const filteredServers = selectableServers.filter((server) =>
      matchesScope(server.config?.dataScope, scope),
    );

    return (
      <>
        <Ariakit.MenuProvider store={menuStore}>
          <Ariakit.MenuButton
            ref={ref}
            {...props}
            data-testid="tools-menu-mcp"
            onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
              e.stopPropagation();
              menuStore.toggle();
            }}
            className={cn(
              'flex w-full cursor-pointer items-center justify-between rounded-lg p-2 hover:bg-surface-hover',
              className,
            )}
          >
            <div className="flex items-center gap-2">
              <MCPIcon className="h-5 w-5 flex-shrink-0 text-text-primary" aria-hidden="true" />
              <span>{placeholder || placeholderText}</span>
              <ChevronRight className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsPinned(!isPinned);
              }}
              className={cn(
                'rounded p-1 transition-all duration-200',
                'hover:bg-surface-tertiary hover:shadow-sm',
                !isPinned && 'text-text-secondary hover:text-text-primary',
              )}
              aria-label={isPinned ? localize('com_ui_unpin') : localize('com_ui_pin')}
            >
              <div className="h-4 w-4">
                <PinIcon unpin={isPinned} />
              </div>
            </button>
          </Ariakit.MenuButton>

          <Ariakit.Menu
            portal={true}
            unmountOnHide={true}
            gutter={4}
            getAnchorRect={getAnchorRect}
            flip={SUBMENU_FLIP}
            /* pointer-events: a modal OGDialog disables them on body, as in DropdownPopup */
            style={{ zIndex, pointerEvents: 'auto' }}
            aria-label={localize('com_ui_mcp_servers')}
            className={cn(
              'flex min-w-[min(260px,calc(100vw-1rem))] max-w-[min(320px,calc(100vw-1rem))] flex-col rounded-xl',
              'border border-border-light bg-presentation p-1.5 shadow-lg',
              'origin-[var(--popover-transform-origin)] scale-95 opacity-0 transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none',
              'data-[enter]:scale-100 data-[enter]:opacity-100',
            )}
          >
            {/* Portals opened from the items (tooltips) mount inside the submenu, on its layer */}
            <Ariakit.PortalContext.Provider value={contentElement}>
              <ScopeMenuFilter value={scope} onChange={setScope} />
              <div className="flex max-h-[320px] flex-col gap-1 overflow-y-auto">
                {filteredServers.length === 0 && (
                  <p role="status" className="p-2 text-sm text-text-secondary">
                    {localize('com_ui_no_mcp_servers_match')}
                  </p>
                )}
                {filteredServers.map((server) => (
                  <MCPServerMenuItem
                    key={server.serverName}
                    server={server}
                    isSelected={mcpValues?.includes(server.serverName) ?? false}
                    connectionStatus={connectionStatus}
                    isInitializing={isInitializing}
                    statusIconProps={getServerStatusIconProps(server.serverName)}
                    onToggle={toggleServerSelection}
                  />
                ))}
              </div>
            </Ariakit.PortalContext.Provider>
          </Ariakit.Menu>
        </Ariakit.MenuProvider>
        {configDialogProps && (
          <MCPConfigDialog {...configDialogProps} storageContextKey={storageContextKey} />
        )}
      </>
    );
  },
);

MCPSubMenu.displayName = 'MCPSubMenu';

export default React.memo(MCPSubMenu);
