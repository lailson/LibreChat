import { useMemo, memo } from 'react';
import { getEndpointField } from 'librechat-data-provider';
import { useUserKeyQuery } from 'librechat-data-provider/react-query';
import { ResizableHandleAlt, ResizablePanel } from '@librechat/client';
import type { TEndpointsConfig, TInterfaceConfig } from 'librechat-data-provider';
import type { ImperativePanelHandle } from 'react-resizable-panels';
import useSideNavLinks from '~/hooks/Nav/useSideNavLinks';
import { useGetEndpointsQuery } from '~/data-provider';
import { useSidePanelContext } from '~/Providers';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import Nav from './Nav';

const SidePanel = ({
  defaultSize,
  panelRef,
  hasArtifacts,
  open,
  setOpen,
  isSmallScreen,
  interfaceConfig,
}: {
  defaultSize?: number;
  hasArtifacts: boolean;
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isSmallScreen: boolean;
  panelRef: React.RefObject<ImperativePanelHandle>;
  interfaceConfig: TInterfaceConfig;
}) => {
  const localize = useLocalize();
  const { endpoint } = useSidePanelContext();
  const { data: endpointsConfig = {} as TEndpointsConfig } = useGetEndpointsQuery();

  const { data: keyExpiry = { expiresAt: undefined } } = useUserKeyQuery(endpoint ?? '');

  const defaultActive = useMemo(() => {
    const activePanel = localStorage.getItem('side:active-panel');
    return typeof activePanel === 'string' ? activePanel : undefined;
  }, []);

  const endpointType = useMemo(
    () => getEndpointField(endpointsConfig, endpoint, 'type'),
    [endpoint, endpointsConfig],
  );

  const userProvidesKey = useMemo(
    () => !!(endpointsConfig?.[endpoint ?? '']?.userProvide ?? false),
    [endpointsConfig, endpoint],
  );
  const keyProvided = useMemo(
    () => (userProvidesKey ? !!(keyExpiry.expiresAt ?? '') : true),
    [keyExpiry.expiresAt, userProvidesKey],
  );

  const Links = useSideNavLinks({
    endpoint,
    keyProvided,
    endpointType,
    interfaceConfig,
    endpointsConfig,
  });

  return (
    <>
      {open && !isSmallScreen && (
        <ResizableHandleAlt withHandle className="bg-transparent text-text-primary" />
      )}
      <ResizablePanel
        tagName="nav"
        id="controls-nav"
        order={hasArtifacts ? 3 : 2}
        aria-label={localize('com_ui_controls')}
        role="navigation"
        collapsedSize={0}
        defaultSize={defaultSize}
        collapsible={true}
        minSize={20}
        maxSize={40}
        ref={panelRef}
        style={{
          overflowY: 'auto',
          transition: 'width 0.2s ease, visibility 0s linear 0.2s',
        }}
        onExpand={() => {
          if (!open) {
            setOpen(true);
          }
        }}
        onCollapse={() => {
          if (open) {
            setOpen(false);
          }
        }}
        className={cn(
          'sidenav hide-scrollbar border-l border-border-light bg-background py-1 transition-opacity',
          open ? 'min-w-[340px] opacity-100 sm:min-w-[352px]' : 'hidden min-w-0',
        )}
      >
        <Nav defaultActive={defaultActive} links={Links} />
      </ResizablePanel>
    </>
  );
};

export default memo(SidePanel);
