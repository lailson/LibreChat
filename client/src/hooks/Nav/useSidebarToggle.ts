import { startTransition, useCallback, useMemo } from 'react';
import { useRecoilCallback, useSetRecoilState } from 'recoil';
import { useMediaQuery } from '@librechat/client';
import { MOBILE_VIEWPORT } from '~/common/viewport';
import type { DrawerKickMode } from './useDrawerSwipe';
import { getPendingDrawerFlip, kickDrawerAnimation } from './useDrawerSwipe';
import store from '~/store';

export type SidebarToggle = {
  /**
   * Opens/closes the sidebar with the slide-first contract. `afterSlide`
   * carries follow-up work — conversation navigation, focus handoffs — that
   * would otherwise run in the tap's task and flush its commit before the
   * slide's first frame. On 'slide' it runs on the same three-frame cadence
   * as the state flip; otherwise immediately.
   */
  setSidebarOpen: (next: boolean, afterSlide?: () => void) => DrawerKickMode;
  /**
   * Inverts the LATEST intent: a second press inside the deferral window
   * reads the pending flip target, not the still-uncommitted atom value, so
   * rapid presses alternate instead of piling onto the same direction.
   */
  toggleSidebar: () => void;
};

/**
 * The one path every sidebar open/close mutation takes. On mobile the drawer
 * slide starts imperatively (see kickDrawerAnimation) and the Recoil flip is
 * deferred past the first frames, so the commit — hundreds of ms on a large
 * conversation — cannot delay first motion. Setting the atom directly
 * reintroduces exactly that stall, which is why conversation selection and
 * the keyboard shortcuts route through here too, not just the toggle
 * buttons. On desktop the flip applies immediately and the width transition
 * animates as before.
 */
export default function useSidebarToggle(): SidebarToggle {
  const setSidebarExpanded = useSetRecoilState(store.sidebarExpanded);
  const setToolsExpanded = useSetRecoilState(store.toolsSidebarExpanded);
  const isSmallScreen = useMediaQuery(MOBILE_VIEWPORT);

  const setSidebarOpen = useCallback(
    (next: boolean, afterSlide?: () => void) => {
      /** LabsChat: no CELULAR as duas gavetas ocupam a tela inteira, então
       *  abrir esta fecha a outra. Sem isto, o atalho global de teclado abria
       *  o histórico POR CIMA do painel de ferramentas — dois diálogos z-110 e
       *  dois scrims empilhados —, e fechar o de cima deixava o foco preso: o
       *  botão que o recuperaria continua `display:none` enquanto a gaveta de
       *  baixo segue aberta.
       *
       *  `isSmallScreen` é a parte que faltava na primeira versão, e a falta
       *  custava caro: no DESKTOP as duas barras coexistem por projeto, cada
       *  uma um trilho ancorado. Sem o regime, todo caminho que abre o
       *  histórico — os atalhos globais, e o `OpenSidebar` que `PromptForm`,
       *  `SkillsView` e `Marketplace` montam sem gate de viewport — recolhia o
       *  painel de ferramentas de quem o deixara aberto. E o
       *  `atomWithLocalStorage` gravava, então a perda sobrevivia ao reload.
       *
       *  Só na ABERTURA e só num sentido; o `OpenToolsSidebar` faz o simétrico.
       *  Dois escritores que só agem ao abrir não se realimentam. */
      const mode = kickDrawerAnimation(next, () => {
        startTransition(() => {
          /** DENTRO do `applyState`, junto do flip, e não antes dele. O
           *  docstring acima explica que o commit é adiado três frames para
           *  não atrasar o primeiro frame do slide; uma escrita solta aqui
           *  fora commitava na task do toque, re-renderizando o `Root` (e com
           *  ele o `<Outlet/>` inteiro) antes de o animador começar —
           *  reintroduzindo exatamente a paralisia que a cadência evita. */
          if (next && isSmallScreen) {
            setToolsExpanded(false);
          }
          setSidebarExpanded(next);
        });
      });
      if (afterSlide != null) {
        if (mode === 'slide') {
          /** Same cadence as the deferred flip, but deliberately NOT gated
           * on the animator surviving: the user action carried here (a
           * navigation, a focus request) must not vanish because the
           * breakpoint crossed mid-slide. */
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              requestAnimationFrame(afterSlide);
            });
          });
        } else {
          afterSlide();
        }
      }
      return mode;
    },
    [setSidebarExpanded, setToolsExpanded, isSmallScreen],
  );

  const toggleSidebar = useRecoilCallback(
    ({ snapshot }) =>
      () => {
        const committed = snapshot.getLoadable(store.sidebarExpanded).valueMaybe() as
          | boolean
          | undefined;
        setSidebarOpen(!(getPendingDrawerFlip() ?? committed ?? false));
      },
    [setSidebarOpen],
  );

  return useMemo(() => ({ setSidebarOpen, toggleSidebar }), [setSidebarOpen, toggleSidebar]);
}
