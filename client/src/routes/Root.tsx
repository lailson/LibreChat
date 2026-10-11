import { useState, useEffect } from 'react';
import { Outlet } from 'react-router-dom';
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
import { UnifiedSidebar } from '~/components/UnifiedSidebar';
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
    <SetConvoProvider>
      <FileMapContext.Provider value={fileMap}>
        <AssistantsMapContext.Provider value={assistantsMap}>
          <AgentsMapContext.Provider value={agentsMap}>
            <PromptGroupsProvider>
              {/* Também atrás da gaveta: ele fica ACIMA do container do chat,
                  fora do `inert` abaixo, e um Shift+Tab a partir do painel
                  aberto vazava para ele — o foco saía do diálogo sem que nada
                  o anunciasse. É o que fecha a promessa do `role="dialog"`
                  sem declarar um `aria-modal` que não temos como sustentar
                  (não há armadilha de foco). */}
              {/* `display: contents` porque um wrapper comum vira o containing
                  block do `Banner`, cujo root é `sticky top-0`: a caixa
                  envolvente abraça o banner exatamente, o alcance do sticky
                  colapsa para zero e ele deixa de fixar no topo ao rolar.
                  Com `contents` a caixa não existe no layout e o `inert`
                  continua valendo para a subárvore. */}
              <div
                className="contents"
                inert={isSmallScreen && algumaGavetaAberta ? '' : undefined}
              >
                <Banner onHeightChange={setBannerHeight} />
              </div>
              <div className="flex" style={{ height: `calc(100dvh - ${bannerHeight}px)` }}>
                <div className="relative z-0 flex h-full w-full overflow-hidden">
                  <UnifiedSidebar />
                  <div
                    className="relative flex h-full max-w-full flex-1 flex-col overflow-hidden"
                    style={{
                      transform:
                        isSmallScreen && sidebarExpanded ? 'translateX(min(85vw, 380px))' : 'none',
                      transition: 'transform 300ms cubic-bezier(0.2, 0, 0, 1)',
                    }}
                    /** O `translateX` acima é só do histórico: a barra da
                     *  esquerda EMPURRA o chat, a da direita o COBRE. Já o
                     *  `inert` vale para as duas — o que está atrás de
                     *  qualquer uma delas não deve receber foco. */
                    inert={isSmallScreen && algumaGavetaAberta ? '' : undefined}
                  >
                    <Outlet />
                  </div>
                  {/*
                    LabsChat: a barra de FERRAMENTAS, à direita. O upstream
                    unificou tudo à esquerda; mantemos a divisão que a nossa base
                    de usuários conhece — histórico à esquerda, ferramentas à
                    direita. Ver DECISIONS #8.
                  */}
                  <UnifiedSidebar side="right" />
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
  );
}
