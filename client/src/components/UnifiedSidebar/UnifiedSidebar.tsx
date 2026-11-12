import {
  useCallback,
  useState,
  useEffect,
  useRef,
  memo,
  startTransition,
  lazy,
  Suspense,
} from 'react';
import { useForm } from 'react-hook-form';
import { Skeleton } from '@librechat/client';
import type { ReactNode } from 'react';
import type { ChatFormValues } from '~/common';
import { ChatContext, ChatFormProvider, ActivePanelProvider } from '~/Providers';
import useUnifiedSidebarLinks from '~/hooks/Nav/useUnifiedSidebarLinks';
import { TOOLS_DRAWER_ID, HISTORY_DRAWER_ID } from './constants';
import { kickDrawerAnimation } from '~/hooks/Nav/useDrawerSwipe';
import useSidebarState from '~/hooks/Nav/useSidebarState';
import { useChatHelpers, useLocalize } from '~/hooks';
import SidePanelNav from '~/components/SidePanel/Nav';
import ExpandedPanel from './ExpandedPanel';
import { MobileBottomBar } from './mobile';
import TenantBanner from './TenantBanner';
import Sidebar from './Sidebar';
import { cn } from '~/utils';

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

const AccountSettings = lazy(() => import('~/components/Nav/AccountSettings'));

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
 * `isSliding` (upstream v0.8.8): cobre a janela de viagem da gaveta mobile.
 */
function UnifiedSidebar({
  side = 'left',
  isSliding: _isSliding = false,
}: {
  side?: 'left' | 'right';
  isSliding?: boolean;
} = {}) {
  const isTools = side === 'right';
  const localize = useLocalize();
  /** Lê pelo `useSidebarState`: é ele quem deriva o estado fechado DURANTE o
   *  render da travessia de breakpoint, e não um frame depois. */
  const { isSmallScreen, expanded, setExpanded } = useSidebarState(side);
  const drawerShift = (() => {
    if (expanded) {
      return 'translate-x-0';
    }
    return isTools ? 'translate-x-full' : '-translate-x-full';
  })();
  const [sidebarWidth, setSidebarWidth] = useState(() => getInitialWidth(side));
  const [isResizing, setIsResizing] = useState(false);
  const resizeHandlers = useRef<{ move: (e: MouseEvent) => void; up: () => void } | null>(null);

  const links = useUnifiedSidebarLinks(isTools ? 'right' : 'left');
  /** Um nome por barra. O `<aside>` do desktop rotulava as DUAS como "Control
   *  Panel", o que já era ruim — dois landmarks `complementary` homônimos — e
   *  virou pior quando este diff pôs `HISTORY_DRAWER_ID` nele: o
   *  `aria-controls` do "Open sidebar" passou a resolver para uma região
   *  anunciada com o nome do outro painel. */
  const nomeDaBarra = localize(isTools ? 'com_nav_control_panel' : 'com_ui_chat_history');

  /** Um caminho só para fechar a gaveta do histórico no celular — botão, scrim
   *  e Escape aqui, o `MobileBottomBar` pelo `useSidebarToggle` —: o slide
   *  começa antes do commit. É a mesma primitiva que `setSidebarOpen(false)`
   *  usa (fechar nunca toca a outra barra), chamada direto para reaproveitar o
   *  `isSmallScreen` e o átomo do `useSidebarState` em vez de assinar outra
   *  media query. A de ferramentas e o desktop seguem pelo flip de sempre. */
  const handleCollapse = useCallback(() => {
    const collapse = () => {
      startTransition(() => {
        setExpanded(false);
      });
    };
    if (isSmallScreen && !isTools) {
      kickDrawerAnimation(false, collapse);
      return;
    }
    collapse();
  }, [isSmallScreen, isTools, setExpanded]);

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
          id={isTools ? TOOLS_DRAWER_ID : HISTORY_DRAWER_ID}
          /** Alvo do handoff de foco: o botão que abre esta gaveta se oculta
           *  ao ser acionado, e sem um destino o foco cairia em `<body>`.
           *
           *  `role` e nome SÓ na de ferramentas, e isso é deliberado. Um
           *  diálogo nomeado promete que abrir move o foco para dentro e que o
           *  resto sai do caminho; para a direita isso existe (o botão faz o
           *  handoff, o `inert` do Root cobre o chat). Para a ESQUERDA o
           *  handoff depende de `useDrawerSwipe`/`mobile/Header`, que nenhum
           *  componente vivo monta — o foco só acaba no lugar certo por
           *  acidente. Declarar o role ali seria anunciar um contrato que não
           *  temos, e ainda com o nome errado: aquela é a gaveta do histórico,
           *  não o painel de controle.
           *
           *  Sem `aria-modal` de qualquer forma: não há armadilha de foco, e o
           *  `<Banner>` do Root fica fora do `inert`. */
          role={isTools ? 'dialog' : undefined}
          aria-label={isTools ? nomeDaBarra : undefined}
          tabIndex={isTools ? -1 : undefined}
          className={cn(
            'fixed top-0 z-[110] flex h-full flex-col bg-surface-primary-alt',
            isTools ? 'right-0' : 'left-0',
            drawerShift,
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
                showNewChat={false}
              />
              <nav className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-primary-alt">
                <div className="min-h-0 flex-1 overflow-hidden">
                  <SidePanelNav links={links} />
                </div>
                {!isTools && <TenantBanner />}
              </nav>
              {/* LabsChat: o rodapé do usuário (foto+nome+menu) existia só no
                  ramo desktop (Sidebar.tsx). No retrato o breakpoint joga o
                  histórico para ESTA gaveta — sem o rodapé, nome e menu do
                  usuário só apareciam na horizontal, quando a largura da
                  paisagem devolvia o ramo desktop (relato TASK-054). O mesmo
                  lazy+Suspense do outro ramo: carregamento idêntico nos dois. */}
              {!isTools && (
                <Suspense fallback={<Skeleton className="h-9 w-9 rounded-lg" />}>
                  <AccountSettings collapsed={false} />
                </Suspense>
              )}
              {/* LabsChat: busca de mensagens e novo-chat, no fundo da gaveta.
                  A travessia 0.8.8 (#113) trouxe do upstream o gate que tira o
                  campo do `ConversationsSection` no celular, mas manteve a
                  nossa gaveta (DECISIONS #9), que não montava este rodapé — e
                  a busca sumiu do celular. Por último, e não acima da conta: é
                  ele quem soma a margem da área segura do iPhone. */}
              {!isTools && <MobileBottomBar links={links} />}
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
          /** O mesmo id do ramo mobile: os dois ramos são exclusivos, nunca
           *  coexistem, e sem isto o `aria-controls` do `OpenSidebar` ficava
           *  pendurado em viewport larga. Hoje nenhum render site vivo o
           *  expõe lá — todos são `isSmallScreen &&` ou `md:hidden` —, mas
           *  isso é o CSS segurando um contrato de acessibilidade, e basta
           *  alguém montar o botão sem gate para o defeito voltar. */
          id={isTools ? TOOLS_DRAWER_ID : HISTORY_DRAWER_ID}
          className="relative flex h-full flex-shrink-0 overflow-hidden"
          style={{
            width: expanded ? sidebarWidth : COLLAPSED_WIDTH,
            minWidth: expanded ? EXPANDED_MIN : COLLAPSED_WIDTH,
            maxWidth: expanded ? '40%' : COLLAPSED_WIDTH,
            transition: isResizing
              ? 'none'
              : `width ${TRANSITION_MS}ms ${EASING}, min-width ${TRANSITION_MS}ms ${EASING}, max-width ${TRANSITION_MS}ms ${EASING}`,
          }}
          aria-label={nomeDaBarra}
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
