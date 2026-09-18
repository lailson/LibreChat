import { startTransition, useEffect, useRef } from 'react';
import { PanelRight } from 'lucide-react';
import { useSetRecoilState } from 'recoil';
import { TooltipAnchor, Button } from '@librechat/client';
import { TOOLS_DRAWER_ID } from '~/components/UnifiedSidebar/constants';
import useSidebarState from '~/hooks/Nav/useSidebarState';
import { useLocalize } from '~/hooks';
import store from '~/store';

export const OPEN_TOOLS_SIDEBAR_ID = 'open-tools-sidebar-button';

/**
 * O foco está num lugar que deixou de existir para quem navega por teclado.
 *
 * `=== body` sozinho não bastava, e o caminho que ele perdia é o MAIS comum no
 * celular: fechar tocando no scrim. O scrim é um `<button>`, o clique o foca, e
 * ao fechar ele apenas vira `tabIndex={-1}` — continua sendo o `activeElement`,
 * agora invisível e no fim do documento, de onde o próximo Tab sai da página.
 *
 * Um `tabIndex` negativo cobre tanto o scrim quanto a própria gaveta; `[inert]`
 * cobre quem fechou por um botão de dentro dela.
 */
export function perdeuOLugar(ativo: Element | null): boolean {
  if (ativo == null || ativo === document.body) {
    return true;
  }
  return (ativo as HTMLElement).tabIndex < 0 || ativo.closest('[inert]') != null;
}

/**
 * LabsChat: no celular a barra de FERRAMENTAS não tinha como ser aberta.
 *
 * As duas barras compartilham o `UnifiedSidebar`, mas só a da esquerda tem
 * controle fora dele: no desktop o trilho de ícones colapsado fica sempre
 * visível e é ele quem expande os dois lados; no ramo `isSmallScreen` esse
 * trilho não é renderizado — só a gaveta, fechada em `translate-x-full` — e o
 * `OpenSidebar` do header escreve exclusivamente `sidebarExpanded`. Resultado:
 * parâmetros, agentes, favoritos e arquivos só existiam pedindo "versão para
 * computador" ao navegador.
 *
 * Escreve o átomo direto, e não via `useSidebarToggle`, de propósito. Aquele
 * hook é o caminho único da barra da ESQUERDA porque o commit dela — a lista
 * de conversas, centenas de ms numa conversa grande — atrasaria o primeiro
 * frame do slide, e por isso ele adia o flip e dispara a animação
 * imperativamente. Toda essa máquina (`kickDrawerAnimation`,
 * `pendingFlipTarget`, o animador registrado pelo `useDrawerSwipe`) é estado
 * de MÓDULO, com um animador só, o da gaveta esquerda: passar a direita por
 * ele animaria o painel errado. A barra de ferramentas não carrega a lista de
 * conversas, então não tem o custo que justifica o desvio.
 */
export default function OpenToolsSidebar({ className }: { className?: string }) {
  const localize = useLocalize();
  /** Pelo hook, como o Root, o Header e a própria barra: ele deriva o estado
   *  fechado já no render da travessia, e entrega o `isSmallScreen` de que a
   *  guarda abaixo precisa. Lendo o átomo cru, este botão anunciava
   *  `aria-expanded="true"` por um frame depois de a gaveta já ter sido
   *  desenhada fechada. */
  const { expanded, setExpanded, isSmallScreen } = useSidebarState('right');
  /** O simétrico do que o `useSidebarToggle` faz: no CELULAR as duas gavetas
   *  cobrem a tela, então abrir esta fecha a do histórico. No desktop elas
   *  coexistem por projeto, e recolher a do vizinho seria destruir estado que
   *  alguém escolheu — ainda por cima persistido no localStorage. Escreve o
   *  átomo direto: o caminho da esquerda passa pelo animador, que é dela. */
  const setHistoricoExpanded = useSetRecoilState(store.sidebarExpanded);
  const label = localize('com_nav_control_panel');
  const anterior = useRef(expanded);
  /** A guarda é sobre a CAUSA do fechamento, não sobre quem o pediu.
   *
   *  A primeira versão marcava "foi este botão" no `onClick`, e isso tornava o
   *  ramo de fechamento inalcançável: o botão se esconde enquanto a gaveta está
   *  aberta, então nenhum fechamento chega com a marca — e o caminho mais comum
   *  no celular, tocar no scrim ou apertar Escape, voltava a perder o foco.
   *  Trocou-se o caso real por um que não existe.
   *
   *  O que de fato não deve mover o foco é o fechamento AUTOMÁTICO por
   *  travessia de breakpoint: redimensionar uma janela não é gesto de
   *  navegação. É o que esta ref detecta. */
  const viewportAnterior = useRef(isSmallScreen);

  /**
   * Handoff de foco, nos dois sentidos.
   *
   * Este botão se OCULTA ao ser acionado — a gaveta cobre o header, então o
   * header inteiro sai do tab order —, e um elemento que recebe `display:none`
   * enquanto tem o foco devolve o foco a `<body>`. Quem navega por teclado
   * perderia o lugar, e o leitor de tela ficaria anunciando um
   * `aria-expanded="true"` que já não está na árvore.
   *
   * Na abertura o foco vai para a própria gaveta (que é `tabIndex={-1}` por
   * isso), de onde o Tab seguinte alcança o conteúdo dela. No fechamento ele
   * volta para cá, exceto quando o fechamento foi automático — travessia de
   * breakpoint — ou quando alguém já tomou o foco de propósito.
   *
   * Guardado por `isSmallScreen` porque fora do celular nada disso se aplica:
   * o botão não se oculta e o foco nunca se perde. Antes a guarda era o
   * `getElementById` devolver null — o que deixou de valer quando o `<aside>`
   * ancorado do desktop passou a carregar o mesmo id, para o `aria-controls`
   * resolver nos dois regimes. Hoje focá-lo seria inofensivo (ele não é
   * focável), mas basta alguém lhe dar um `tabIndex` — o irmão mobile tem —
   * para o foco de quem expande a barra no desktop ser roubado em silêncio.
   */
  useEffect(() => {
    /** Antes do early return, e não depois: uma travessia que não mexe no
     *  `expanded` — sair do mobile, por exemplo, que o `useSidebarState` não
     *  fecha — saía por aqui sem avançar a ref, deixando-a parada no tempo.
     *  No ida e volta celular → desktop → celular, o fechamento automático da
     *  volta comparava contra um valor obsoleto, `cruzouBreakpoint` dava
     *  `false` e o foco era puxado para o botão. */
    const cruzouBreakpoint = isSmallScreen !== viewportAnterior.current;
    viewportAnterior.current = isSmallScreen;
    if (expanded === anterior.current) {
      return;
    }
    anterior.current = expanded;
    if (!isSmallScreen) {
      return;
    }
    if (expanded) {
      document.getElementById(TOOLS_DRAWER_ID)?.focus();
      return;
    }
    if (!cruzouBreakpoint && perdeuOLugar(document.activeElement)) {
      document.getElementById(OPEN_TOOLS_SIDEBAR_ID)?.focus();
    }
  }, [expanded, isSmallScreen]);

  return (
    <TooltipAnchor
      description={label}
      render={
        <Button
          id={OPEN_TOOLS_SIDEBAR_ID}
          size="icon"
          variant="header-action"
          data-testid={OPEN_TOOLS_SIDEBAR_ID}
          aria-label={label}
          aria-expanded={expanded}
          aria-controls={TOOLS_DRAWER_ID}
          className={className}
          onClick={() =>
            startTransition(() => {
              /** Só o vizinho sai do updater — aquele sim é efeito colateral,
               *  e o do Recoil precisa ser puro. O toggle continua FUNCIONAL:
               *  `(open) => !open` já era puro, e com o valor capturado um
               *  toque duplo dentro da janela do `startTransition` lia
               *  `expanded` desatualizado nas duas vezes, escrevendo `true`
               *  duas vezes em vez de abrir e fechar. */
              if (!expanded && isSmallScreen) {
                setHistoricoExpanded(false);
              }
              setExpanded((open) => !open);
            })
          }
        >
          <PanelRight className="icon-md" aria-hidden="true" />
        </Button>
      }
    />
  );
}
