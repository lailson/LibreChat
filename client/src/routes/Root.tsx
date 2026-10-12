import { useState, useEffect, useRef } from 'react';
import { useMediaQuery } from '@librechat/client';
import { useRecoilValue } from 'recoil';
import store from '~/store';
import { Outlet } from 'react-router-dom';
import {
  CodeHighlightThrottleContext,
  normalizeCodeHighlightThrottleMs,
} from '~/components/Chat/Messages/Content/Parts/useLazyHighlight';
import {
  PromptGroupsProvider,
  AssistantsMapContext,
  AgentsMapContext,
  SetConvoProvider,
  FileMapContext,
} from '~/Providers';
import {
  useSearchEnabled,
  useAssistantsMap,
  useAuthContext,
  useAgentsMap,
  useCatalogWarmup,
  useFileMap,
} from '~/hooks';
import KeyboardShortcutsDialog from '~/components/Nav/KeyboardShortcutsDialog';
import KeyboardDeleteDialog from '~/components/Nav/KeyboardDeleteDialog';
import { useUserTermsQuery, useGetStartupConfig } from '~/data-provider';
import useKeyboardShortcuts from '~/hooks/useKeyboardShortcuts';
import {
  UnifiedSidebar,
  SIDEBAR_TRANSITION,
  MOBILE_DRAWER_WIDTH_VAR,
  MOBILE_DRAWER_STRIP_WIDTH,
  MOBILE_DRAWER_FULL_WIDTH,
  MOBILE_PANE_SHIFT,
} from '~/components/UnifiedSidebar';
import { MobileDrawerScrim } from '~/components/UnifiedSidebar/mobile';
import useDrawerDismiss from '~/hooks/Nav/useDrawerDismiss';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { TermsAndConditionsModal } from '~/components/ui';
import { useHealthCheck } from '~/data-provider';
import { Banner } from '~/components/Banners';
import useSidebarState from '~/hooks/Nav/useSidebarState';

/** Isolates keyboard shortcut listeners so they only mount after auth. */
function KeyboardShortcutsProvider() {
  useKeyboardShortcuts();
  return (
    <>
      <KeyboardShortcutsDialog />
      <KeyboardDeleteDialog />
    </>
  );
}

export default function Root() {
  const [showTerms, setShowTerms] = useState(false);
  const [bannerHeight, setBannerHeight] = useState(0);
  /**
   * Pelo hook, não pelo átomo: o docstring dele diz que "both the drawer and
   * the content pane read through here so they can never disagree about that
   * frame", e este componente É o content pane.
   *
   * Lendo o átomo cru, ao girar um tablet para retrato a gaveta já se derivava
   * fechada enquanto o painel do chat seguia com `translateX` e `inert` até o
   * efeito comitar — e como a transição é de 300ms, o chat arrancava para o
   * lado e voltava.
   */
  const { isSmallScreen, expanded: sidebarExpanded } = useSidebarState();
  /** LabsChat: a gaveta de FERRAMENTAS também cobre o chat, e o scrim dela
   *  barra o mouse mas não o teclado. Sem isto, com o painel aberto no
   *  celular, um Tab percorria o composer, os botões de anexo e enviar e a
   *  lista de mensagens — tudo atrás do overlay. */
  const { expanded: toolsSidebarExpanded } = useSidebarState('right');
  const algumaGavetaAberta = sidebarExpanded || toolsSidebarExpanded;

  /** The one path drawer mutations take: it kicks the slide imperatively and
   *  defers the Recoil flip, so a large conversation cannot stall first motion. */
  const { setSidebarOpen } = useSidebarToggle();
  /** The drawer and pane snap under reduced motion (see kickDrawerAnimation),
   *  so the scrim must not keep fading on its own. */
  const prefersReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  /** Off by default, matching the drawer that covers the screen and closes by
   *  swipe. Opting in narrows it and gives the strip a dismiss target. */
  const drawerStrip = useRecoilValue(store.mobileDrawerStrip);
  const paneRef = useRef<HTMLDivElement>(null);
  /** Keyed off the committed state rather than the scrim's own click, because
   *  the header button, Escape, conversation selection and the bottom bar all
   *  close the drawer too. */
  const { isSliding, onScrimClick } = useDrawerDismiss({
    expanded: sidebarExpanded,
    isSmallScreen,
    prefersReducedMotion,
    paneRef,
    setOpen: setSidebarOpen,
  });

  const { isAuthenticated, logout } = useAuthContext();

  /** LabsChat: este mount se perdeu num merge da 0.8.6 e o link dos serviços
   *  MCP passou a nascer só quando um painel visível chamava `activateCatalog`
   *  (o do AgentPanelContext, ou o próprio MCPBuilderPanel — que só monta
   *  DEPOIS do link que ele destravaria). Num tenant sem builder de agentes,
   *  nenhum caminho liberava o catálogo: o link não aparecia no load e a query
   *  de servers jamais rodava. É o mount do upstream #15047, de volta. */
  useCatalogWarmup(isAuthenticated);

  useHealthCheck(isAuthenticated);

  const assistantsMap = useAssistantsMap({ isAuthenticated });
  const agentsMap = useAgentsMap({ isAuthenticated });
  const fileMap = useFileMap({ isAuthenticated });

  const { data: config } = useGetStartupConfig();
  const { data: termsData } = useUserTermsQuery({
    enabled: isAuthenticated && config?.interface?.termsOfService?.modalAcceptance === true,
  });
  const highlightThrottleMs = normalizeCodeHighlightThrottleMs(
    config?.interface?.codeHighlightThrottleMs,
  );

  useSearchEnabled(isAuthenticated);

  useEffect(() => {
    if (termsData) {
      setShowTerms(!termsData.termsAccepted);
    }
  }, [termsData]);

  const handleAcceptTerms = () => {
    setShowTerms(false);
  };

  const handleDeclineTerms = () => {
    setShowTerms(false);
    logout('/login?redirect=false');
  };

  if (!isAuthenticated) {
    return null;
  }

  return (
    <CodeHighlightThrottleContext.Provider value={highlightThrottleMs}>
      <SetConvoProvider>
        <FileMapContext.Provider value={fileMap}>
          <AssistantsMapContext.Provider value={assistantsMap}>
            <AgentsMapContext.Provider value={agentsMap}>
              <PromptGroupsProvider>
                {/* LabsChat: o banner também atrás da gaveta — ele fica ACIMA do
                    container do chat, fora do `inert` abaixo, e um Shift+Tab a
                    partir do painel aberto vazava para ele. `display: contents`
                    porque um wrapper comum vira o containing block do `Banner`,
                    cujo root é `sticky top-0`: o alcance do sticky colapsa e ele
                    deixa de fixar no topo. Com `contents` a caixa não existe no
                    layout e o `inert` continua valendo para a subárvore. */}
                <div
                  className="contents"
                  inert={isSmallScreen && algumaGavetaAberta ? '' : undefined}
                >
                  <Banner onHeightChange={setBannerHeight} />
                </div>
                <div className="flex" style={{ height: `calc(100dvh - ${bannerHeight}px)` }}>
                  <div
                    className="relative z-0 flex h-full w-full overflow-hidden"
                    /** The drawer and the pane both read this, so their travel
                     *  cannot disagree about how far the drawer opens. */
                    style={
                      {
                        [MOBILE_DRAWER_WIDTH_VAR]: drawerStrip
                          ? MOBILE_DRAWER_STRIP_WIDTH
                          : MOBILE_DRAWER_FULL_WIDTH,
                      } as React.CSSProperties
                    }
                  >
                    {/* The drawer stops being painted once it is closed and
                        settled, so it needs the same travel window the scrim and
                        the pane's `inert` read. */}
                    <UnifiedSidebar isSliding={isSliding} />
                    <div
                      ref={paneRef}
                      /** Focus target of last resort when the drawer closes on a
                       *  route that renders no opener. Not in the tab order. */
                      tabIndex={-1}
                      className="relative flex h-full max-w-full flex-1 flex-col overflow-hidden focus:outline-none"
                      style={{
                        /** A percentage of the pane's own width, so it tracks the
                         *  drawer without a literal and survives rotation. */
                        transform: isSmallScreen && sidebarExpanded ? MOBILE_PANE_SHIFT : 'none',
                        transition: prefersReducedMotion ? undefined : SIDEBAR_TRANSITION,
                      }}
                      /** LabsChat: o `transform` acima é só do histórico — a
                       *  barra da esquerda EMPURRA o chat, a da direita o COBRE.
                       *  O `inert` vale para as duas (`algumaGavetaAberta`):
                       *  o que está atrás de qualquer uma não recebe foco.
                       *  Upstream note: recoil's flip is deferred past the
                       *  opening frames and the closing transition outlives it,
                       *  so `isSliding` covers the travel brackets. */
                      inert={isSmallScreen && (algumaGavetaAberta || isSliding) ? '' : undefined}
                    >
                      <Outlet />
                    </div>
                    {/*
                      LabsChat: a barra de FERRAMENTAS, à direita. O upstream
                      unificou tudo à esquerda; mantemos a divisão que a nossa
                      base de usuários conhece — histórico à esquerda,
                      ferramentas à direita. Ver DECISIONS #8.
                    */}
                    <UnifiedSidebar side="right" />
                    {/* Without the strip the scrim exists only for the travel:
                        through a close that began while the strip was still on
                        (disabling it unmounts the scrim at once, but the drawer
                        needs the whole transition to widen), and through an open
                        the deferred flip has not committed yet. Once expanded
                        lands, a full-width drawer covers it, so keeping it
                        mounted would only expose a duplicate dismiss control. */}
                    {isSmallScreen && (drawerStrip || (isSliding && !sidebarExpanded)) && (
                      <MobileDrawerScrim
                        expanded={sidebarExpanded}
                        isSliding={isSliding}
                        prefersReducedMotion={prefersReducedMotion}
                        onClick={onScrimClick}
                      />
                    )}
                  </div>
                </div>
              </PromptGroupsProvider>
            </AgentsMapContext.Provider>
            {config?.interface?.termsOfService?.modalAcceptance === true && (
              <TermsAndConditionsModal
                open={showTerms}
                onOpenChange={setShowTerms}
                onAccept={handleAcceptTerms}
                onDecline={handleDeclineTerms}
                title={config.interface.termsOfService.modalTitle}
                modalContent={config.interface.termsOfService.modalContent}
              />
            )}
            <KeyboardShortcutsProvider />
          </AssistantsMapContext.Provider>
        </FileMapContext.Provider>
      </SetConvoProvider>
    </CodeHighlightThrottleContext.Provider>
  );
}
