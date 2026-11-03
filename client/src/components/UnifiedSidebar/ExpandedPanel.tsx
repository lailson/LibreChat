import { memo, useCallback } from 'react';
import { useRecoilValue } from 'recoil';
import { SquarePen } from 'lucide-react';
import { QueryKeys } from 'librechat-data-provider';
import { useQueryClient } from '@tanstack/react-query';
import { Sidebar, Button, TooltipAnchor, useMediaQuery } from '@librechat/client';
import type { NavLink } from '~/common';
import { useShortcutAriaKey, useShortcutHint } from '~/hooks/useKeyboardShortcuts';
import { useActivePanel, resolveActivePanel, DEFAULT_PANEL } from '~/Providers';
import AgentMarketplaceButton from '~/components/Nav/AgentMarketplaceButton';
import { CLOSE_SIDEBAR_ID } from '~/components/Chat/Menus/OpenSidebar';
import { useLocalize, useNewConvo } from '~/hooks';
import { clearMessagesCache, cn } from '~/utils';
import { MOBILE_VIEWPORT } from './constants';
import BrandLogo from './BrandLogo';
import store from '~/store';

const NewChatButton = memo(function NewChatButton({
  showLabel = false,
  setActive,
}: {
  showLabel?: boolean;
  setActive: (id: string) => void;
}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const { newConversation } = useNewConvo();
  const conversation = useRecoilValue(store.conversationByIndex(0));
  const switchToHistory = useRecoilValue(store.newChatSwitchToHistory);
  const tooltipDescription = useShortcutHint('newChat', localize('com_ui_new_chat'));
  const ariaKey = useShortcutAriaKey('newChat');

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (e.button === 0 && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        clearMessagesCache(queryClient, conversation?.conversationId);
        queryClient.invalidateQueries([QueryKeys.messages]);
        newConversation();
        if (switchToHistory) {
          setActive(DEFAULT_PANEL);
        }
      }
    },
    [queryClient, conversation?.conversationId, newConversation, switchToHistory, setActive],
  );

  /**
   * LabsChat: com a barra aberta o rótulo fica VISÍVEL ao lado do ícone. O
   * upstream mostra só o ícone e esconde o nome atrás de tooltip; a nossa base
   * de usuários é mais velha e o produto é novo para ela — descobrir função por
   * hover é barreira de uso, não economia de espaço. Fechada, volta ao ícone
   * puro com tooltip. A11y do 0.8.7 absorvida: atalho no aria-keyshortcuts e
   * dica de teclado no tooltip do estado fechado.
   */
  const link = (
    <a
      href="/c/new"
      data-testid="new-chat-button"
      aria-label={localize('com_ui_new_chat')}
      aria-keyshortcuts={ariaKey}
      className={cn(
        'flex h-9 items-center rounded-lg transition-colors hover:bg-surface-hover',
        showLabel ? 'w-full gap-3 px-2' : 'w-9 justify-center',
      )}
      onClick={handleClick}
    >
      <SquarePen className="h-5 w-5 flex-shrink-0 text-text-primary" />
      {showLabel && (
        <span className="truncate text-sm font-medium text-text-primary">
          {localize('com_ui_new_chat')}
        </span>
      )}
    </a>
  );

  if (showLabel) {
    return link;
  }

  return <TooltipAnchor side="right" description={tooltipDescription} render={link} />;
});

const NavIconButton = memo(function NavIconButton({
  link,
  isActive,
  expanded,
  setActive,
  onExpand,
  onCollapse,
  showLabel = false,
}: {
  link: NavLink;
  isActive: boolean;
  expanded: boolean;
  /** LabsChat: rótulo visível ao lado do ícone — ver NewChatButton. */
  showLabel?: boolean;
  setActive: (id: string) => void;
  onExpand?: () => void;
  onCollapse?: () => void;
}) {
  const localize = useLocalize();

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (link.onClick) {
        link.onClick(e);
        return;
      }
      if (isActive && expanded) {
        onCollapse?.();
        return;
      }
      if (!isActive) {
        setActive(link.id);
      }
      if (!expanded) {
        onExpand?.();
      }
    },
    [link, isActive, setActive, expanded, onExpand, onCollapse],
  );

  // Contrato #9 (rótulo visível) + a11y do 0.8.7 absorvida (testid por painel)
  const button = (
    <Button
      size={showLabel ? 'default' : 'icon'}
      variant="ghost"
      aria-label={localize(link.title)}
      aria-pressed={isActive}
      disabled={link.disabled}
      data-testid={`nav-panel-${link.id}`}
      className={cn(
        'h-9 rounded-lg',
        showLabel ? 'w-full justify-start gap-3 px-2' : 'w-9',
        isActive ? 'bg-surface-active-alt text-text-primary' : 'text-text-secondary',
      )}
      onClick={handleClick}
    >
      <link.icon className="h-5 w-5 flex-shrink-0" aria-hidden="true" />
      {showLabel && <span className="truncate text-sm font-medium">{localize(link.title)}</span>}
    </Button>
  );

  if (showLabel) {
    return button;
  }

  return <TooltipAnchor description={localize(link.title)} side="right" render={button} />;
});

function ExpandedPanel({
  links,
  variant = 'full',
  expanded = true,
  onCollapse,
  onExpand,
}: {
  links: NavLink[];
  /**
   * LabsChat: 'tools' é a barra da direita — só o alternador e os links.
   * Novo-chat e menu da conta pertencem à barra do histórico, à esquerda, e
   * duplicá-los seria confuso. 'full' é o comportamento do upstream.
   */
  variant?: 'full' | 'tools';
  expanded?: boolean;
  onCollapse?: () => void;
  onExpand?: () => void;
}) {
  const localize = useLocalize();
  const { active, setActive } = useActivePanel();
  const effectiveActive = resolveActivePanel(active, links);

  const toggleLabel = expanded ? 'com_nav_close_sidebar' : 'com_nav_open_sidebar';
  const toggleClick = expanded ? onCollapse : onExpand;
  const toggleSidebarHint = useShortcutHint('toggleSidebar', localize(toggleLabel));
  const toggleSidebarAriaKey = useShortcutAriaKey('toggleSidebar');
  /** No celular este painel é o topo da gaveta, que não fecha sozinha ao trocar
   *  de rota; no desktop recolher a barra seria perder a preferência salva. */
  const isSmallScreen = useMediaQuery(MOBILE_VIEWPORT);

  return (
    <div
      className={cn(
        'flex flex-shrink-0 flex-col gap-2 border-border-light bg-surface-primary-alt px-2 py-2',
        // LabsChat: coluna única (reunião 11/09) — aberta, este bloco é o
        // CABEÇALHO de largura total da barra: alternador, novo-chat (esquerda)
        // e as seções; o conteúdo da seção ativa abre ABAIXO, no mesmo bloco de
        // rolagem, não em coluna ao lado. Fechada, volta à tira de ícones.
        // O merge 0.8.6 trocou estas classes por h-full fixo: a tira de ícones
        // passava a ocupar a coluna inteira e o conteúdo da seção ativa ficava
        // com altura zero — "clico e não aparece nada". Ver DECISIONS #8.
        expanded ? 'h-auto w-full' : 'h-full w-14',
        variant === 'tools' ? 'border-b' : '',
      )}
    >
      <div className={cn('flex items-center gap-2', expanded ? '' : 'flex-col')}>
        <TooltipAnchor
          side="right"
          description={toggleSidebarHint}
          render={
            <Button
              id={expanded ? CLOSE_SIDEBAR_ID : undefined}
              data-testid={expanded ? 'close-sidebar-button' : 'open-sidebar-button'}
              size="icon"
              variant="ghost"
              aria-label={localize(toggleLabel)}
              aria-expanded={expanded}
              aria-keyshortcuts={toggleSidebarAriaKey}
              className="group h-9 w-9 rounded-lg"
              onClick={toggleClick}
            >
              {expanded ? (
                <Sidebar aria-hidden="true" className="h-5 w-5 text-text-primary" />
              ) : (
                <>
                  <BrandLogo className="block h-5 w-5 group-hover:hidden" />
                  <Sidebar
                    aria-hidden="true"
                    className="hidden h-5 w-5 text-text-primary group-hover:block"
                  />
                </>
              )}
            </Button>
          }
        />
        {variant === 'full' && <NewChatButton showLabel={expanded ?? true} setActive={setActive} />}
      </div>
      {/* LabsChat: o #15057 (upstream) pôs a loja de agentes logo abaixo do
          novo-chat neste painel; o nosso (contrato #9) não absorveu a linha na
          travessia 0.8.8 e a loja sumiu da barra — no desktop e na gaveta, que
          monta este mesmo painel (o `mobile/Header`, que também a tem, não é
          montado por ninguém). Só à esquerda: é navegação, não ferramenta. */}
      {variant === 'full' && (
        <AgentMarketplaceButton
          showLabel={expanded ?? true}
          onNavigate={isSmallScreen ? onCollapse : undefined}
        />
      )}
      {variant === 'full' &&
        isSmallScreen &&
        links
          .filter((link) => link.id === 'files')
          .map((link) => (
            <NavIconButton
              key={link.id}
              link={link}
              isActive={link.id === effectiveActive}
              expanded={expanded}
              showLabel
              setActive={setActive}
              onExpand={onExpand}
              onCollapse={onCollapse}
            />
          ))}
      <div className="border-b border-border-light" />
      {expanded ? (
        <div className={cn('flex gap-1', variant === 'tools' ? 'flex-wrap' : 'flex-col')}>
          {links
            .filter((link) => !(variant === 'full' && isSmallScreen && link.id === 'files'))
            .map((link) => (
              <NavIconButton
                key={link.id}
                link={link}
                isActive={link.id === effectiveActive}
                expanded={expanded ?? true}
                showLabel
                setActive={setActive}
                onExpand={onExpand}
                onCollapse={onCollapse}
              />
            ))}
        </div>
      ) : (
        <div className="flex flex-col gap-1 overflow-y-auto">
          {links
            .filter((link) => !(variant === 'full' && isSmallScreen && link.id === 'files'))
            .map((link) => (
              <NavIconButton
                key={link.id}
                link={link}
                isActive={link.id === effectiveActive}
                expanded={false}
                setActive={setActive}
                onExpand={onExpand}
                onCollapse={onCollapse}
              />
            ))}
        </div>
      )}
    </div>
  );
}

export default memo(ExpandedPanel);
