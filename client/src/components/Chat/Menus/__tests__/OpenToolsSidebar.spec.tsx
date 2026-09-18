import React from 'react';
import { useRecoilValue, useSetRecoilState } from 'recoil';
import userEvent from '@testing-library/user-event';
import { act, render, screen } from 'test/layout-test-utils';
import OpenToolsSidebar, { OPEN_TOOLS_SIDEBAR_ID, perdeuOLugar } from '../OpenToolsSidebar';
import { TOOLS_DRAWER_ID } from '~/components/UnifiedSidebar/constants';
import store from '~/store';

/** O componente lê por `useSidebarState`, que consulta a media query. O mock
 *  NOTIFICA, e não só devolve o valor: o `isSmallScreen` precisa mudar de
 *  verdade para que a travessia de breakpoint aconteça. */
const mockMobileViewport = '(max-width: 767.98px)';
let mockIsSmallScreen = true;
const mockOuvintes = new Set<() => void>();
jest.mock('@librechat/client', () => {
  const real = jest.requireActual('@librechat/client');
  const React2 = jest.requireActual('react');
  return {
    ...real,
    useMediaQuery: (query: string) => {
      const [, redesenha] = React2.useState(0);
      React2.useEffect(() => {
        const ouvinte = () => redesenha((n: number) => n + 1);
        mockOuvintes.add(ouvinte);
        return () => {
          mockOuvintes.delete(ouvinte);
        };
      }, []);
      return mockIsSmallScreen && query === mockMobileViewport;
    },
  };
});

/**
 * A barra de ferramentas ficou inalcançável no celular: o ramo `isSmallScreen`
 * do UnifiedSidebar renderiza só a gaveta (fechada em `translate-x-full`), sem
 * o trilho de ícones que a abre no desktop, e nada fora dele escrevia
 * `toolsSidebarExpanded` — o átomo existia com um consumidor e zero
 * escritores. Quem pagou foi o usuário de celular, que só via parâmetros,
 * agentes, favoritos e arquivos pedindo "versão para computador".
 *
 * O que estes testes prendem é o ESCRITOR, não o desenho do botão: enquanto
 * este arquivo passar, o átomo tem quem o ligue de fora do painel.
 */
function AtomProbe() {
  const expanded = useRecoilValue(store.toolsSidebarExpanded);
  return <span data-testid="atom">{String(expanded)}</span>;
}

const setup = () =>
  render(
    <>
      <OpenToolsSidebar />
      <AtomProbe />
    </>,
  );

describe('OpenToolsSidebar', () => {
  /** O REGIME junto do localStorage: `mockIsSmallScreen` é módulo, e o caso de
   *  desktop abaixo o altera. Sem restaurar, ele vaza para os seguintes — que
   *  é o mesmo defeito que já apareceu no describe irmão. */
  beforeEach(() => {
    mockIsSmallScreen = true;
    localStorage.clear();
  });

  it('parte de fechado, como o átomo', () => {
    setup();
    expect(screen.getByTestId('atom')).toHaveTextContent('false');
    expect(screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID)).toHaveAttribute('aria-expanded', 'false');
  });

  it('abre a barra de ferramentas ao ser acionado', async () => {
    setup();
    await userEvent.click(screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID));
    expect(await screen.findByText('true')).toBeInTheDocument();
  });

  it('alterna: um segundo toque fecha', async () => {
    setup();
    const botao = screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID);
    await userEvent.click(botao);
    expect(await screen.findByText('true')).toBeInTheDocument();
    await userEvent.click(botao);
    expect(await screen.findByText('false')).toBeInTheDocument();
  });

  /** O `aria-controls` tem de nomear a gaveta que o UnifiedSidebar monta no
   *  ramo mobile; um id que não existe é pior que nenhum, porque o leitor de
   *  tela anuncia um alvo e não o encontra. O id vive em UnifiedSidebar.tsx. */
  it('aponta para a gaveta que existe', () => {
    setup();
    expect(screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID)).toHaveAttribute(
      'aria-controls',
      TOOLS_DRAWER_ID,
    );
  });

  /** E SÓ no celular. Hoje este botão só é montado com `md:hidden`, então o
   *  caminho é inalcançável em produção e nenhuma mutação da guarda ficava
   *  vermelha — o que torna o caso mais necessário, não menos: `OpenSidebar`,
   *  o irmão que este espelha, JÁ é montado sem gate de viewport em
   *  `PromptForm`, `CreatePromptForm`, `Marketplace` e `SkillsView`. No dia em
   *  que alguém montar este igual, clicar no desktop recolheria a barra do
   *  histórico e o `atomWithLocalStorage` gravaria a perda — o defeito da
   *  rodada 9, no outro átomo, com a suíte verde. */
  it('no desktop não mexe na barra do histórico', async () => {
    mockIsSmallScreen = false;
    const LeftProbe = () => {
      const open = useRecoilValue(store.sidebarExpanded);
      return <span data-testid="left">{String(open)}</span>;
    };
    render(
      <>
        <OpenToolsSidebar />
        <LeftProbe />
      </>,
    );
    const antes = screen.getByTestId('left').textContent;

    await userEvent.click(screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID));

    expect(screen.getByTestId('left')).toHaveTextContent(String(antes));
  });

  /** Ao ABRIR, fecha o histórico: no celular as duas gavetas cobrem a tela
   *  inteira, e tê-las abertas ao mesmo tempo empilha dois diálogos e dois
   *  scrims — estado em que a restauração de foco vira no-op, porque o botão
   *  que a faria segue `display:none` enquanto a de baixo está aberta.
   *
   *  O que ele NÃO pode é abrir o histórico, que seria a troca de átomo fácil
   *  de fazer sem querer (os dois moram lado a lado em store/settings.ts). */
  it('fecha a barra do histórico ao abrir', async () => {
    const LeftProbe = () => {
      const open = useRecoilValue(store.sidebarExpanded);
      return <span data-testid="left">{String(open)}</span>;
    };
    render(
      <>
        <OpenToolsSidebar />
        <LeftProbe />
      </>,
    );
    await userEvent.click(screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID));
    expect(screen.getByTestId('left')).toHaveTextContent('false');
  });
});

/**
 * A guarda de restauração do foco, exercitada onde ela decide.
 *
 * A primeira versão perguntava só `activeElement === document.body`, e com
 * isso perdia o caminho MAIS comum de fechamento no celular: o toque no
 * scrim. O scrim é um `<button>`; o clique o foca, e ao fechar ele apenas
 * passa a `tabIndex={-1}` — segue sendo o `activeElement`, agora invisível e
 * no fim do documento, de onde o próximo Tab abandona a página.
 *
 * Aqui e não numa coreografia de foco em jsdom: o que foi corrigido é a
 * decisão, e um teste que empurra foco entre nós falsos mede o empurrão.
 */
/**
 * O que decide o retorno do foco é a CAUSA do fechamento.
 *
 * A primeira tentativa marcava "foi este botão" no clique — e com isso o ramo
 * de fechamento virou inalcançável, porque o botão se esconde enquanto a
 * gaveta está aberta: nenhum fechamento chegava com a marca. O caminho mais
 * comum no celular (tocar no scrim, apertar Escape) voltava a largar o foco em
 * `<body>`, que é exatamente o defeito que a guarda existia para corrigir.
 *
 * O que não deve mover o foco é o fechamento AUTOMÁTICO, por travessia de
 * breakpoint: redimensionar uma janela não é um gesto de navegação.
 */
describe('a quem o foco volta quando a gaveta fecha', () => {
  /** Restaura o REGIME, e não só o localStorage: `mockIsSmallScreen` é módulo
   *  e os casos abaixo o alteram. Sem isto, um caso novo neste arquivo — cujo
   *  tema é justamente o celular — rodaria em silêncio no regime desktop. */
  beforeEach(() => {
    mockIsSmallScreen = true;
    localStorage.clear();
  });

  let fecharDeFora: (() => void) | undefined;
  let abrirDeFora: (() => void) | undefined;
  function Fechador() {
    const setOpen = useSetRecoilState(store.toolsSidebarExpanded);
    fecharDeFora = () => setOpen(false);
    abrirDeFora = () => setOpen(true);
    return null;
  }

  /** Troca de regime como o navegador faria: valor novo e notificação. */
  function cruzaBreakpoint(paraCelular: boolean) {
    act(() => {
      mockIsSmallScreen = paraCelular;
      mockOuvintes.forEach((ouvinte) => ouvinte());
    });
  }

  /** Abre pelo átomo e larga o foco, como ficaria após o scrim ou o Escape —
   *  sem passar pelo clique, que marca e foca coisas. */
  const montarAberto = async () => {
    render(
      <>
        <OpenToolsSidebar />
        <Fechador />
        <div id={TOOLS_DRAWER_ID} tabIndex={-1} />
      </>,
    );
    const botao = screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID);
    await act(async () => abrirDeFora?.());
    expect(botao).toHaveAttribute('aria-expanded', 'true');
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    return botao;
  };

  const abrir = async () => {
    render(
      <>
        <OpenToolsSidebar />
        <Fechador />
        <div id={TOOLS_DRAWER_ID} tabIndex={-1} />
      </>,
    );
    const botao = screen.getByTestId(OPEN_TOOLS_SIDEBAR_ID);
    expect(botao).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(botao);
    expect(botao).toHaveAttribute('aria-expanded', 'true');
    /** Como fica após o scrim ou o Escape: a gaveta some e o foco não tem dono. */
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    return botao;
  };

  it('volta para o botão num fechamento comum — scrim, Escape', async () => {
    const botao = await abrir();

    act(() => fecharDeFora?.());

    expect(botao).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(botao);
  });

  /** A travessia REAL, sem fechamento manual: o `useSidebarState` só fecha ao
   *  ENTRAR no mobile, então é desktop → celular que precisa ser exercitado.
   *  O caso anterior forçava celular → desktop mais um `setOpen(false)` no
   *  mesmo `act` — um par que produção nunca produz. Foi por isso que a
   *  rodada anterior trocou uma guarda quebrada por outra sem nada acusar. */
  it('não volta quando quem fechou foi a travessia de breakpoint', async () => {
    mockIsSmallScreen = false;
    const botao = await montarAberto();

    cruzaBreakpoint(true);

    expect(botao).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(document.body);
  });

  /** O ida e volta, que é onde a ref da viewport parava no tempo: sair do
   *  mobile não fecha nada e o efeito saía cedo SEM avançar a ref, então o
   *  fechamento automático da volta se comparava contra um valor obsoleto e
   *  deixava o foco saltar. */
  it('nem no ida e volta celular → desktop → celular', async () => {
    mockIsSmallScreen = true;
    const botao = await montarAberto();

    cruzaBreakpoint(false);
    cruzaBreakpoint(true);

    expect(botao).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(document.body);
  });
});

describe('perdeuOLugar', () => {
  const comTabIndex = (valor: number) => {
    const el = document.createElement('button');
    el.tabIndex = valor;
    document.body.appendChild(el);
    return el;
  };

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('considera perdido quando não há foco', () => {
    expect(perdeuOLugar(null)).toBe(true);
    expect(perdeuOLugar(document.body)).toBe(true);
  });

  it('considera perdido o nó que saiu do tab order — o scrim fechado', () => {
    expect(perdeuOLugar(comTabIndex(-1))).toBe(true);
  });

  it('considera perdido o que ficou dentro de um [inert] — fechou por dentro', () => {
    const gaveta = document.createElement('div');
    gaveta.setAttribute('inert', '');
    const botao = document.createElement('button');
    gaveta.appendChild(botao);
    document.body.appendChild(gaveta);
    expect(perdeuOLugar(botao)).toBe(true);
  });

  /** O contrário também importa: quem tabulou para um destino legítimo não
   *  pode ser puxado de volta para o botão. */
  it('respeita o foco que alguém tomou de propósito', () => {
    expect(perdeuOLugar(comTabIndex(0))).toBe(false);
  });
});
