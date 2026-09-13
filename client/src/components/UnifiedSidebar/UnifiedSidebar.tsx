import { useCallback, useState, useEffect, useRef, memo, startTransition } from 'react';
import type { ReactNode } from 'react';
import { useRecoilState } from 'recoil';
import { useForm } from 'react-hook-form';
import { useMediaQuery } from '@librechat/client';
import type { ChatFormValues } from '~/common';
import { ChatContext, ChatFormProvider, ActivePanelProvider } from '~/Providers';
import useUnifiedSidebarLinks from '~/hooks/Nav/useUnifiedSidebarLinks';
import { useChatHelpers, useLocalize } from '~/hooks';
import SidePanelNav from '~/components/SidePanel/Nav';
import ExpandedPanel from './ExpandedPanel';
import Sidebar from './Sidebar';
import TenantBanner from './TenantBanner';
import { cn } from '~/utils';
import store from '~/store';

const COLLAPSED_WIDTH = 52;
/**
 * LabsChat: o piso garante só a tira com rótulo (~208px + respiro); o padrão
 * acompanha o upstream (360). O 540 de 11/09 era piso E padrão — o relato de
 * 13/09 ("menus simples, largos demais, não consigo diminuir") mostrou o
 * custo: dois painéis abertos comiam mais da metade da tela e o drag não
 * descia do piso. Largura agora é escolha de quem usa, guardada por lado.
 */
const EXPANDED_MIN = 260;
const EXPANDED_DEFAULT = 360;
/** Piso do regime anterior: valor salvo >= isto era imposição, não escolha. */
const LEGACY_FLOOR = 540;

const widthKey = (side: 'left' | 'right') => `side:width:${side}`;

const TRANSITION_MS = 300;
const EASING = 'cubic-bezier(0.2, 0, 0, 1)';

function getInitialWidth(side: 'left' | 'right'): number {
  const saved = Number(localStorage.getItem(widthKey(side)));
  if (Number.isFinite(saved) && saved > 0) {
    return Math.max(saved, EXPANDED_MIN);
  }
  // Migração única do regime antigo: as duas barras compartilhavam
  // `side:width` e o piso forçava tudo para >= 540 — valor salvo alto não
  // representa preferência, representa a imposição. Volta ao padrão novo.
  const legacy = Number(localStorage.getItem('side:width'));
  if (Number.isFinite(legacy) && legacy > 0) {
    return legacy >= LEGACY_FLOOR ? EXPANDED_DEFAULT : Math.max(legacy, EXPANDED_MIN);
  }
  return EXPANDED_DEFAULT;
}

/**
 * Isolates useChatHelpers Recoil subscriptions from the sidebar layout.
 * Atom changes (e.g. during streaming) only re-render this component
 * and the active panel — not the sidebar shell, resize logic, or icon strip.
 * This works because Recoil subscriptions don't propagate to parent components.
 */
function SidebarChatProvider({ children }: { children: ReactNode }) {
  const chatHelpers = useChatHelpers(0);
  const sidebarFormMethods = useForm<ChatFormValues>({ defaultValues: { text: '' } });
  return (
    <ChatFormProvider {...sidebarFormMethods}>
      <ChatContext.Provider value={chatHelpers}>{children}</ChatContext.Provider>
    </ChatFormProvider>
  );
}

/**
 * LabsChat: o upstream unificou histórico e ferramentas numa barra à esquerda.
 * Mantemos a divisão de sempre — `side="left"` é o histórico, `side="right"` são
 * as ferramentas (parâmetros, agentes, favoritos, arquivos). A base de usuários
 * é sensível a mudança de layout, e este é o layout que ela conhece.
 */
function UnifiedSidebar({ side = 'left' }: { side?: 'left' | 'right' } = {}) {
  const isTools = side === 'right';
  const localize = useLocalize();
  const isSmallScreen = useMediaQuery('(max-width: 768px)');
  const [expanded, setExpanded] = useRecoilState(
    isTools ? store.toolsSidebarExpanded : store.sidebarExpanded,
  );
  const [sidebarWidth, setSidebarWidth] = useState(() => getInitialWidth(side));
  const [isResizing, setIsResizing] = useState(false);
  const resizeHandlers = useRef<{ move: (e: MouseEvent) => void; up: () => void } | null>(null);

  const links = useUnifiedSidebarLinks(isTools ? 'right' : 'left');

  const handleCollapse = useCallback(() => {
    startTransition(() => {
      setExpanded(false);
    });
  }, [setExpanded]);

  const handleExpand = useCallback(() => {
    startTransition(() => {
      setExpanded(true);
    });
  }, [setExpanded]);

  const handleResizeStart = useCallback(() => {
    setIsResizing(true);
    document.body.style.userSelect = 'none';
    const maxWidth = window.innerWidth * 0.4;
    let rafId: number | null = null;

    const move = (e: MouseEvent) => {
      if (rafId != null) {
        return;
      }
      rafId = requestAnimationFrame(() => {
        rafId = null;
        // Na barra da direita o cursor mede a distância até a borda DIREITA —
        // clientX cru inverte o sentido do drag (arrastar para dentro
        // aumentava, para fora diminuía).
        const raw = isTools ? window.innerWidth - e.clientX : e.clientX;
        const next = Math.max(EXPANDED_MIN, Math.min(raw, maxWidth));
        setSidebarWidth(next);
      });
    };

    const up = () => {
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      document.body.style.userSelect = '';
      setIsResizing(false);
      resizeHandlers.current = null;
      setSidebarWidth((w) => {
        localStorage.setItem(widthKey(side), String(Math.round(w)));
        return w;
      });
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };

    resizeHandlers.current = { move, up };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }, [isTools, side]);

  const handleResizeKeyboard = useCallback(
    (direction: 'shrink' | 'grow') => {
      setSidebarWidth((w) => {
        const next =
          direction === 'shrink'
            ? Math.max(w - 20, EXPANDED_MIN)
            : Math.min(w + 20, window.innerWidth * 0.4);
        localStorage.setItem(widthKey(side), String(Math.round(next)));
        return next;
      });
    },
    [side],
  );

  useEffect(() => {
    return () => {
      if (resizeHandlers.current) {
        document.removeEventListener('mousemove', resizeHandlers.current.move);
        document.removeEventListener('mouseup', resizeHandlers.current.up);
      }
    };
  }, []);

  useEffect(() => {
    if (!isSmallScreen || !expanded) {
      return;
    }
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCollapse();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [isSmallScreen, expanded, handleCollapse]);

  if (isSmallScreen) {
    return (
      <>
        <div
          className={cn(
            'fixed top-0 z-[110] flex h-full flex-col bg-surface-primary-alt',
            isTools ? 'right-0' : 'left-0',
            expanded ? 'translate-x-0' : isTools ? 'translate-x-full' : '-translate-x-full',
          )}
          style={{
            width: 'min(85vw, 380px)',
            transition: `transform ${TRANSITION_MS}ms ${EASING}`,
          }}
          inert={!expanded ? '' : undefined}
        >
          <SidebarChatProvider>
            <ActivePanelProvider>
              <ExpandedPanel
                links={links}
                onCollapse={handleCollapse}
                variant={isTools ? 'tools' : 'full'}
              />
              <nav className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-primary-alt">
                <div className="min-h-0 flex-1 overflow-hidden">
                  <SidePanelNav links={links} />
                </div>
                {!isTools && <TenantBanner />}
              </nav>
            </ActivePanelProvider>
          </SidebarChatProvider>
        </div>
        <div
          className={cn(
            'fixed inset-0 z-[109] bg-black/50',
            expanded ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
          )}
          style={{ transition: `opacity ${TRANSITION_MS}ms ${EASING}` }}
          role="presentation"
        >
          <button
            className="h-full w-full"
            onClick={handleCollapse}
            aria-label={localize('com_nav_close_sidebar')}
            tabIndex={expanded ? 0 : -1}
          />
        </div>
      </>
    );
  }

  return (
    <SidebarChatProvider>
      <ActivePanelProvider>
        <aside
          className="relative flex h-full flex-shrink-0 overflow-hidden"
          style={{
            width: expanded ? sidebarWidth : COLLAPSED_WIDTH,
            minWidth: expanded ? EXPANDED_MIN : COLLAPSED_WIDTH,
            maxWidth: expanded ? '40%' : COLLAPSED_WIDTH,
            transition: isResizing
              ? 'none'
              : `width ${TRANSITION_MS}ms ${EASING}, min-width ${TRANSITION_MS}ms ${EASING}, max-width ${TRANSITION_MS}ms ${EASING}`,
          }}
          aria-label={localize('com_nav_control_panel')}
        >
          <Sidebar
            links={links}
            variant={isTools ? 'tools' : 'full'}
            expanded={expanded}
            onCollapse={handleCollapse}
            onExpand={handleExpand}
            onResizeStart={handleResizeStart}
            onResizeKeyboard={handleResizeKeyboard}
          />
        </aside>
      </ActivePanelProvider>
    </SidebarChatProvider>
  );
}

export default memo(UnifiedSidebar);
