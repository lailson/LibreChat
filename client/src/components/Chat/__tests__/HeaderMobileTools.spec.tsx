import React from 'react';
import { useSetRecoilState } from 'recoil';
import userEvent from '@testing-library/user-event';
import { render, screen } from 'test/layout-test-utils';
import { OPEN_TOOLS_SIDEBAR_ID } from '../Menus/OpenToolsSidebar';
import { OPEN_SIDEBAR_ID } from '../Menus/OpenSidebar';
import Header from '../Header';

/**
 * O `setupTests` devolve `matches: false` para toda query, então sem este mock
 * o describe inteiro — cujo nome é "Header no celular" — rodava em regime
 * DESKTOP. O arquivo irmão já tinha ganhado esse cuidado; aqui faltava, e o
 * caso do handoff de foco resolvia o id num `<div>` fabricado pelo próprio
 * teste, seguindo verde ainda que a gaveta real deixasse de carregá-lo.
 */
const mockMobileViewport = '(max-width: 767.98px)';
jest.mock('@librechat/client', () => {
  const real = jest.requireActual('@librechat/client');
  return {
    ...real,
    useMediaQuery: (query: string) => query === mockMobileViewport,
  };
});
import { TOOLS_DRAWER_ID } from '~/components/UnifiedSidebar/constants';
import store from '~/store';

/** O PresetsMenu exige o ChatContext de uma conversa viva e não participa
 *  desta asserção — o header o renderiza ou não conforme a config, e em
 *  nenhum dos casos isso muda quais barras têm controle. Mesmo recorte que
 *  ChatView.spec.tsx faz com seus vizinhos. */
jest.mock('../Menus/PresetsMenu', () => ({ __esModule: true, default: () => <div /> }));

/**
 * A regressão que este arquivo prende: no celular a barra da DIREITA
 * (parâmetros, agentes, favoritos, arquivos) não tinha como ser aberta.
 *
 * No desktop as duas barras se abrem pelo trilho de ícones colapsado, que fica
 * sempre montado. O ramo `isSmallScreen` do UnifiedSidebar não renderiza esse
 * trilho — só a gaveta, fechada em `translate-x-full` — e o único controle no
 * header escrevia `sidebarExpanded`, o átomo da ESQUERDA. O painel da direita
 * ficava com um consumidor e nenhum escritor.
 *
 * Por isso a asserção é sobre o HEADER, e não sobre o botão isolado: o botão
 * passar nos seus próprios testes não diz nada se ninguém o montar. Remova a
 * montagem em Header.tsx e este arquivo fica vermelho.
 */
/** `sidebarExpanded` nasce ABERTO, e com ele o header já se retira do tab
 *  order. Sem fechar o histórico primeiro, o caso abaixo mediria a gaveta
 *  errada e passaria de graça. */
function FechaHistorico() {
  const setOpen = useSetRecoilState(store.sidebarExpanded);
  React.useEffect(() => {
    setOpen(false);
  }, [setOpen]);
  return null;
}

describe('Header no celular', () => {
  beforeEach(() => localStorage.clear());

  it('oferece um controle para CADA uma das duas barras', () => {
    render(<Header />);
    expect(screen.getByTestId('header-open-sidebar-button')).toBeInTheDocument();
    expect(screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID)).toBeInTheDocument();
  });

  /** Os dois controles são distintos: antes da correção existia só o da
   *  esquerda, e "tem um botão de barra no header" passaria do mesmo jeito. */
  it('e os dois controles não são o mesmo elemento', () => {
    render(<Header />);
    const esquerda = screen.getByTestId('header-open-sidebar-button');
    const direita = screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID);
    expect(esquerda).not.toBe(direita);
    expect(direita.id).toBe(OPEN_TOOLS_SIDEBAR_ID);
    expect(esquerda.id).toBe(OPEN_SIDEBAR_ID);
  });

  /** O controle das ferramentas é do celular: no desktop o trilho já faz esse
   *  papel, e dois caminhos para a mesma coisa é o que o `testId` do
   *  OpenSidebar existe para desambiguar.
   *
   *  `md:hidden` só é a classe certa porque `MOBILE_VIEWPORT` é o complemento
   *  exato do `md` do Tailwind — ver o caso de fronteira em
   *  `UnifiedSidebar/__tests__/mobileDrawerReachable.spec.tsx`, que é quem
   *  prende esse acordo. Se a fronteira do hook voltar a divergir, é lá que
   *  fica vermelho, e não aqui. */
  it('marca os controles do celular com a mesma classe do ramo mobile', () => {
    render(<Header />);
    /** Por TOKEN, não por substring: `toContain('md:hidden')` é satisfeito por
     *  `max-md:hidden`, que esconde o botão exatamente onde ele é necessário —
     *  o caso passaria verde provando o contrário do que promete. */
    expect([...screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID).classList]).toContain('md:hidden');
    expect([
      ...screen.getByTestId('header-open-sidebar-button').parentElement!.classList,
    ]).toContain('md:hidden');
  });

  /** Aberta, a gaveta de ferramentas cobre o header — z-110 sobre z-10 — e o
   *  overlay dela barra o mouse, não o teclado. O header já se retirava do tab
   *  order pela gaveta do HISTÓRICO; a da direita tinha de valer igual, senão
   *  um tab passeia pelos controles escondidos atrás do painel. */
  it('sai do tab order quando a gaveta de ferramentas abre', async () => {
    render(
      <>
        <FechaHistorico />
        <Header />
      </>,
    );
    const linha = screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID).parentElement!;
    const hamburguer = screen.getByTestId('header-open-sidebar-button').parentElement!;
    expect([...linha.classList]).not.toContain('max-md:hidden');
    expect([...hamburguer.classList]).not.toContain('max-md:hidden');

    await userEvent.click(screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID));

    expect([...linha.classList]).toContain('max-md:hidden');
    /** O hambúrguer do histórico junto: ele fica na faixa que a gaveta não
     *  cobre, e o scrim barra o mouse, não o teclado — um Tab chegava nele e
     *  abria a segunda gaveta por cima da primeira. */
    expect([...hamburguer.classList]).toContain('max-md:hidden');
  });

  /** Aberta a gaveta, este botão recebe `display:none`, e um elemento que
   *  perde a caixa com o foco devolve o foco a `<body>` — quem navega por
   *  teclado perde o lugar. O foco tem de ir PARA a gaveta. */
  it('entrega o foco à gaveta ao abrir', async () => {
    render(
      <>
        <FechaHistorico />
        <Header />
        <div id={TOOLS_DRAWER_ID} tabIndex={-1} />
      </>,
    );

    await userEvent.click(screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID));

    expect(document.activeElement).toBe(document.getElementById(TOOLS_DRAWER_ID));
  });
});
