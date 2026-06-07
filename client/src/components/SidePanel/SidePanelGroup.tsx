import { useState, useRef, useCallback, useEffect, useMemo, memo } from 'react';
import throttle from 'lodash/throttle';
import { useRecoilValue, useRecoilState } from 'recoil';
import { getConfigDefaults } from 'librechat-data-provider';
import { ResizablePanel, ResizablePanelGroup, useMediaQuery } from '@librechat/client';
import type { ImperativePanelHandle } from 'react-resizable-panels';
import { useGetStartupConfig } from '~/data-provider';
import { useLocalize } from '~/hooks';
import ArtifactsPanel from './ArtifactsPanel';
import { normalizeLayout, cn } from '~/utils';
import SidePanel from './SidePanel';
import store from '~/store';

interface SidePanelProps {
  defaultLayout?: number[] | undefined;
  artifacts?: React.ReactNode;
  children: React.ReactNode;
}

const defaultInterface = getConfigDefaults().interface;

const SidePanelGroup = memo(({ defaultLayout = [97, 3], artifacts, children }: SidePanelProps) => {
  const localize = useLocalize();
  const { data: startupConfig } = useGetStartupConfig();
  const interfaceConfig = useMemo(
    () => startupConfig?.interface ?? defaultInterface,
    [startupConfig],
  );

  const panelRef = useRef<ImperativePanelHandle>(null);
  const [open, setOpen] = useRecoilState(store.sidePanelOpen);
  const [shouldRenderArtifacts, setShouldRenderArtifacts] = useState(artifacts != null);

  const isSmallScreen = useMediaQuery('(max-width: 767px)');
  const hideSidePanel = useRecoilValue(store.hideSidePanel);

  const calculateLayout = useCallback(() => {
    if (artifacts == null) {
      const navSize = defaultLayout.length === 2 ? defaultLayout[1] : defaultLayout[2];
      return [100 - navSize, navSize];
    } else {
      const navSize = 0;
      const remainingSpace = 100 - navSize;
      const newMainSize = Math.floor(remainingSpace / 2);
      const artifactsSize = remainingSpace - newMainSize;
      return [newMainSize, artifactsSize, navSize];
    }
  }, [artifacts, defaultLayout]);

  const currentLayout = useMemo(() => normalizeLayout(calculateLayout()), [calculateLayout]);

  const throttledSaveLayout = useMemo(
    () =>
      throttle((sizes: number[]) => {
        const normalizedSizes = normalizeLayout(sizes);
        localStorage.setItem('react-resizable-panels:layout', JSON.stringify(normalizedSizes));
      }, 350),
    [],
  );

  /** Keep the imperative panel in sync with the persisted open/closed state */
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) {
      return;
    }
    if (open && panel.isCollapsed()) {
      panel.expand();
    } else if (!open && panel.isExpanded()) {
      panel.collapse();
    }
  }, [open]);

  const minSizeMain = useMemo(() => (artifacts != null ? 15 : 30), [artifacts]);

  const handleClosePanel = useCallback(() => setOpen(false), [setOpen]);

  return (
    <>
      <ResizablePanelGroup
        direction="horizontal"
        onLayout={(sizes) => throttledSaveLayout(sizes)}
        className="relative h-full w-full flex-1 overflow-auto bg-presentation"
      >
        <ResizablePanel
          defaultSize={currentLayout[0]}
          minSize={minSizeMain}
          order={1}
          id="messages-view"
        >
          {children}
        </ResizablePanel>

        {!isSmallScreen && (
          <ArtifactsPanel
            artifacts={artifacts}
            currentLayout={currentLayout}
            minSizeMain={minSizeMain}
            shouldRender={shouldRenderArtifacts}
            onRenderChange={setShouldRenderArtifacts}
          />
        )}

        {!hideSidePanel && interfaceConfig.sidePanel === true && (
          <SidePanel
            open={open}
            setOpen={setOpen}
            panelRef={panelRef}
            isSmallScreen={isSmallScreen}
            interfaceConfig={interfaceConfig}
            hasArtifacts={shouldRenderArtifacts}
            defaultSize={open ? 25 : 0}
          />
        )}
      </ResizablePanelGroup>
      {artifacts != null && isSmallScreen && (
        <div className="fixed inset-0 z-[100]">{artifacts}</div>
      )}
      {!hideSidePanel && interfaceConfig.sidePanel === true && (
        <button
          onClick={handleClosePanel}
          aria-label={localize('com_ui_close_right_side_panel')}
          className={cn('sidenav-mask', open ? 'active' : '')}
        />
      )}
    </>
  );
});

SidePanelGroup.displayName = 'SidePanelGroup';

export default SidePanelGroup;
