import { useEffect, useRef } from 'react';
import { useRecoilState } from 'recoil';
import { useMediaQuery } from '@librechat/client';

import type { SetterOrUpdater } from 'recoil';

import { MOBILE_VIEWPORT } from '~/components/UnifiedSidebar/constants';
import store from '~/store';

export type SidebarState = {
  isSmallScreen: boolean;
  expanded: boolean;
  setExpanded: SetterOrUpdater<boolean>;
};

/**
 * Shared reader for the sidebar's open state.
 *
 * The persisted value is normalized when the atom initializes, which covers
 * loading straight onto a phone. Crossing the breakpoint afterwards — narrowing
 * a window, rotating a tablet — has no such moment, and an expanded desktop
 * sidebar would become a drawer covering the whole app.
 *
 * Correcting that in an effect would still paint one frame with the drawer open
 * and the conversation translated fully offscreen, then animate both back over
 * 300ms. So the closed state is *derived during the transition render* and the
 * effect only commits it. Both the drawer and the content pane read through
 * here so they can never disagree about that frame.
 *
 * LabsChat: `side` porque mantemos DUAS barras, e as duas têm o problema. Este
 * hook nasceu na travessia já sem consumidor — só comentários o citavam —, e
 * ao atacar a travessia de breakpoint pela barra de ferramentas a lógica foi
 * reescrita num efeito do UnifiedSidebar, pior: um efeito corrige depois do
 * paint, que é justamente o frame que o parágrafo acima existe para evitar.
 * Generalizar por lado é seguro aqui, ao contrário de `useSidebarToggle` — este
 * hook não tem estado de módulo, só lê um átomo e a media query.
 */
export default function useSidebarState(side: 'left' | 'right' = 'left'): SidebarState {
  const isSmallScreen = useMediaQuery(MOBILE_VIEWPORT);
  const [expanded, setExpanded] = useRecoilState(
    side === 'right' ? store.toolsSidebarExpanded : store.sidebarExpanded,
  );
  const wasSmallScreen = useRef(isSmallScreen);

  const enteredMobile = isSmallScreen && !wasSmallScreen.current;

  useEffect(() => {
    wasSmallScreen.current = isSmallScreen;
    if (enteredMobile) {
      setExpanded(false);
    }
  }, [isSmallScreen, enteredMobile, setExpanded]);

  return {
    isSmallScreen,
    expanded: enteredMobile ? false : expanded,
    setExpanded,
  };
}
