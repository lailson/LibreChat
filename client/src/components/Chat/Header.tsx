import { memo, useMemo } from 'react';
import { useParams } from 'react-router-dom';
import {
  getConfigDefaults,
  Constants,
  PermissionTypes,
  Permissions,
} from 'librechat-data-provider';
import { OpenSidebar, PresetsMenu, NewChat, HeaderMenu, OpenToolsSidebar } from './Menus';
import { TemporaryChat, TemporaryChatIndicator } from './TemporaryChat';
import useSidebarState from '~/hooks/Nav/useSidebarState';
import { useRecoilValue } from 'recoil';
import store from '~/store';
import { BackgroundTasksButton } from './BackgroundTasks';
import { TraceButton, useTraceControl } from './Trace';
import { useGetStartupConfig } from '~/data-provider';
import ExportAndShareMenu from './ExportAndShareMenu';
import SubagentThreadLink from './SubagentThreadLink';
import BookmarkMenu from './Menus/BookmarkMenu';
import AddMultiConvo from './AddMultiConvo';
import { useHasAccess } from '~/hooks';
import { cn } from '~/utils';

const defaultInterface = getConfigDefaults().interface;

/**
 * Three zones in a single DOM order that serves both layouts: hidden items
 * generate no flex gap, so each breakpoint collapses to the right row without
 * reordering. Branching is CSS-only — `useMediaQuery` resolves after paint and
 * would pop the row a frame late on every mount.
 */
function Header({
  parentConversationId,
  readOnly = false,
}: {
  parentConversationId?: string;
  readOnly?: boolean;
}) {
  const { data: startupConfig } = useGetStartupConfig();
  /** Pelo `useSidebarState`, como o Root e a própria barra: é ele que deriva o
   *  estado fechado no render da travessia de breakpoint. Lendo o átomo cru, o
   *  header ficaria escondido por um frame a mais que a gaveta que o cobria. */
  const { expanded: navVisible } = useSidebarState();
  /** A gaveta de FERRAMENTAS cobre o header do mesmo jeito que a do histórico
   *  — z-110 sobre um header z-10 —, e o overlay que a acompanha barra o
   *  mouse mas não o teclado. Sem ler este estado aqui, um tab com o painel
   *  aberto passeava pelos controles atrás dele. */
  const { expanded: toolsVisible } = useSidebarState('right');
  const isSubmitting = useRecoilValue(store.isSubmittingFamily(0));

  /** The mobile row only offers a new chat when there is one to leave. Read
   *  from the route rather than the context conversation, which still holds the
   *  previous chat for a render after a history or link navigation. An unsaved
   *  conversation has no id in the route yet, so absence counts as new too. */
  const { conversationId: routeConversationId } = useParams();
  const isNewChat = routeConversationId == null || routeConversationId === Constants.NEW_CONVO;

  const interfaceConfig = useMemo(
    () => startupConfig?.interface ?? defaultInterface,
    [startupConfig],
  );

  const hasAccessToBookmarks = useHasAccess({
    permissionType: PermissionTypes.BOOKMARKS,
    permission: Permissions.USE,
  });

  const hasAccessToMultiConvo = useHasAccess({
    permissionType: PermissionTypes.MULTI_CONVO,
    permission: Permissions.USE,
  });

  const hasAccessToTemporaryChat = useHasAccess({
    permissionType: PermissionTypes.TEMPORARY_CHAT,
    permission: Permissions.USE,
  });

  /** Child threads are view-only records of their parent's run and have no trace of their own. */
  const trace = useTraceControl({
    conversationId: isNewChat ? null : routeConversationId,
    traceViewer: interfaceConfig.traceViewer,
    isSubmitting,
    enabled: parentConversationId == null,
  });

  /** The drawer covers the header on mobile; keep its controls out of the tab
   * order. Either drawer: both are z-110 over a z-10 header. */
  const hiddenBehindNav = (navVisible === true || toolsVisible === true) && 'max-md:hidden';

  return (
    /* The composer review is in a z-10 stacking context. Keep header controls
       above it when a tall review reaches the top of a short viewport. */
    <div className="absolute top-0 z-20 flex h-[52px] w-full items-center gap-2 bg-gradient-to-b from-presentation via-presentation/70 to-transparent p-2 font-semibold text-text-primary md:from-presentation/80 md:via-presentation/50 2xl:from-presentation/0 2xl:via-transparent">
      {/* Também se retira com as gavetas. O `inert` que o Root passou a armar
          já tira o header do tab order — este componente vive dentro daquele
          `<div>` —, então não é o Tab que isto resolve: é o intervalo. O
          `display:none` cai no commit, enquanto a gaveta leva 300ms
          deslizando; numa viewport mobile mais larga, parte do header fica
          exposta durante a animação. */}
      <div className={cn('flex flex-shrink-0 items-center md:hidden', hiddenBehindNav)}>
        <OpenSidebar testId="header-open-sidebar-button" />
      </div>

      <div
        className={cn(
          'flex min-w-0 flex-1 items-center gap-2 md:pl-3 md:transition-all md:duration-200 md:ease-in-out',
          hiddenBehindNav,
        )}
      >
        {parentConversationId != null && (
          <SubagentThreadLink threadId={parentConversationId} labelClassName="hidden lg:inline" />
        )}
        {!readOnly && interfaceConfig.presets === true && interfaceConfig.modelSelect === true && (
          <PresetsMenu />
        )}
        {hasAccessToBookmarks === true && (
          <div className="hidden items-center md:flex">
            <BookmarkMenu />
          </div>
        )}
        {hasAccessToMultiConvo === true && (
          <div className="hidden items-center md:flex">
            <AddMultiConvo />
          </div>
        )}
      </div>

      <div className={cn('flex flex-shrink-0 items-center gap-2', hiddenBehindNav)}>
        {hasAccessToTemporaryChat === true && <TemporaryChatIndicator />}
        {!isNewChat && <NewChat className="md:hidden" />}
        {/* LabsChat: no desktop as ferramentas se abrem pelo trilho de ícones
            da barra da direita, que fica sempre visível. O ramo mobile do
            UnifiedSidebar não renderiza esse trilho — só a gaveta — então sem
            este botão o painel não tem como ser aberto no celular.

            `md:hidden` casa exatamente com o ramo mobile porque
            MOBILE_VIEWPORT é o complemento do `md` do Tailwind. A primeira
            tentativa foi `min-[768.02px]:hidden`, para contornar um `md` que
            discordava do hook em 768px — mas isso consertava UM botão e
            deixava o hambúrguer do histórico com o mesmo defeito. A fronteira
            foi alinhada na origem, em constants.ts. */}
        <OpenToolsSidebar className="md:hidden" />
        {!isNewChat && parentConversationId == null && (
          <BackgroundTasksButton
            key={routeConversationId}
            conversationId={routeConversationId}
            isSubmitting={isSubmitting}
          />
        )}
        <HeaderMenu startupConfig={startupConfig} trace={trace} className="md:hidden" />
        <div className="hidden items-center gap-2 md:flex">
          {trace.show && <TraceButton onClick={trace.open} />}
          <ExportAndShareMenu isSharedButtonEnabled={startupConfig?.sharedLinksEnabled ?? false} />
          {hasAccessToTemporaryChat === true && <TemporaryChat />}
        </div>
      </div>
    </div>
  );
}

const MemoizedHeader = memo(Header);
MemoizedHeader.displayName = 'Header';

export default MemoizedHeader;
