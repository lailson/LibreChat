/* eslint-disable i18next/no-literal-string -- botões de teste: o rótulo é
   indiferente ao contrato e a regra existe para a UI, não para a suíte */
import React from 'react';
import { useSetRecoilState } from 'recoil';
import userEvent from '@testing-library/user-event';
import { act, render, screen } from 'test/layout-test-utils';
import resolveConfig from 'tailwindcss/resolveConfig';
import type { Config } from 'tailwindcss';
import tailwindConfig from '../../../../tailwind.config.cjs';
import { MOBILE_VIEWPORT, TOOLS_DRAWER_ID, HISTORY_DRAWER_ID } from '../constants';
import OpenSidebar, { OPEN_SIDEBAR_ID } from '~/components/Chat/Menus/OpenSidebar';
import UnifiedSidebar from '../UnifiedSidebar';
import store from '~/store';

/**
 * O ramo `isSmallScreen` do UnifiedSidebar não tinha teste nenhum — as suítes
 * em `mobile/__tests__` cobriam componentes que ninguém importava (só o
 * `BottomBar` voltou a ser montado, e a busca no celular sumiu justamente
 * por isso), e o CI ficava verde sobre eles enquanto o caminho mobile de
 * verdade seguia sem cobertura. Foi assim que a barra da direita ficou inalcançável no
 * celular sem nada acusar.
 *
 * Aqui se prende o CONTRATO da gaveta de ferramentas: existe, nasce fechada e
 * fora do tab order, abre quando o átomo abre, e atende pelo id que o
 * `aria-controls` do botão do header promete.
 */
const mockMobileViewport = '(max-width: 767.98px)';
let mockIsSmallScreen = true;
/**
 * O mock precisa AVISAR a mudança, não só devolver o valor novo.
 *
 * `UnifiedSidebar` é `memo()` e recebe sempre a mesma prop, então um
 * `rerender` do teste não o alcança — o hook real é que dispara o
 * re-render, por ser ele quem escuta o `matchMedia`. Um mock que só lê uma
 * variável deixaria o caso da travessia de breakpoint passar sem nunca ter
 * trocado de regime.
 */
const mockOuvintes = new Set<() => void>();
jest.mock('@librechat/client', () => {
  const real = jest.requireActual('@librechat/client');
  const React = jest.requireActual('react');
  return {
    ...real,
    useMediaQuery: (query: string) => {
      const [, redesenha] = React.useState(0);
      React.useEffect(() => {
        const ouvinte = () => redesenha((n: number) => n + 1);
        mockOuvintes.add(ouvinte);
        return () => {
          mockOuvintes.delete(ouvinte);
        };
      }, []);
      /** Casa a QUERY, não só devolve o valor: um mock que ignora o argumento
       *  deixa a suíte verde mesmo que o componente volte a consultar
       *  `(max-width: 768px)` — nada aqui estaria ligado à fronteira real. */
      return mockIsSmallScreen && query === mockMobileViewport;
    },
  };
});

/** Troca de regime como o navegador faria: valor novo + notificação. */
function cruzaBreakpoint(paraCelular: boolean) {
  act(() => {
    mockIsSmallScreen = paraCelular;
    mockOuvintes.forEach((ouvinte) => ouvinte());
  });
}

/** A barra monta ExpandedPanel/SidePanelNav inteiros, que arrastam a árvore de
 *  endpoints, agentes e arquivos. O contrato sob teste é o do invólucro — a
 *  gaveta e seu estado —, não o conteúdo das seções. */
jest.mock('~/hooks/Nav/useUnifiedSidebarLinks', () => ({
  __esModule: true,
  default: () => [],
}));
jest.mock('~/components/SidePanel/Nav', () => ({
  __esModule: true,
  default: () => <div data-testid="side-panel-nav" />,
}));
jest.mock('../ExpandedPanel', () => ({
  __esModule: true,
  default: () => <div data-testid="expanded-panel" />,
}));

/** TASK-054: o rodapé da gaveta do histórico monta o AccountSettings via
 *  `lazy(() => import(...))` — o jest intercepta o import dinâmico e entrega
 *  este mock, o que mantém a suíte leve (o real arrasta queries de saldo,
 *  startup config e o menu inteiro). O testid é o MESMO do componente real
 *  (`nav-user`, do MenuButton): o contrato preso aqui é o do componente vivo.
 *  O lazy + Suspense é parte do que se testa — o fallback não pode vazar
 *  como estado final. */
jest.mock('~/components/Nav/AccountSettings', () => ({
  __esModule: true,
  default: () => (
    <button type="button" data-testid="nav-user">
      Nome do Usuário
    </button>
  ),
}));

const resolvido = resolveConfig(tailwindConfig as unknown as Config);

const DRAWER = TOOLS_DRAWER_ID;

function Abridor() {
  const setOpen = useSetRecoilState(store.toolsSidebarExpanded);
  return (
    <button data-testid="abre" onClick={() => setOpen(true)}>
      abrir
    </button>
  );
}

/**
 * O acordo que segura tudo o mais: a fronteira do JavaScript é o complemento
 * EXATO da do CSS.
 *
 * O `md` do Tailwind é `min-width: 768px` e o projeto não redefine `screens`.
 * Enquanto o hook foi `(max-width: 768px)`, os dois valiam ao mesmo tempo em
 * 768px — a largura do iPad em retrato —, e ali a gaveta montava com os
 * controles que a abrem já escondidos por `md:hidden`. O painel existia sem
 * caminho até ele, que é o bug que esta suíte inteira persegue.
 *
 * Uma asserção sobre a string da classe no header não pegaria isso: as duas
 * pontas pareciam certas separadamente. O defeito estava na relação.
 */
describe('fronteira entre gaveta e trilho', () => {
  /** Derivado do `md` que o projeto realmente usa — a config RESOLVIDA, não o
   *  tema padrão do pacote. Com `defaultTheme`, a promessa "se alguém
   *  redefinir `screens` no tailwind.config, é aqui que aparece" não se
   *  cumpria: um `screens.md` sobrescrito deixaria o CSS e a constante
   *  divergirem em silêncio, reabrindo a sobreposição que este arquivo inteiro
   *  persegue, com o caso verde. */
  it('é o complemento exato do breakpoint md do Tailwind', () => {
    const md = Number(resolvido.theme.screens.md.replace('px', ''));
    expect(MOBILE_VIEWPORT).toBe(`(max-width: ${md - 0.02}px)`);
  });

  /** O mock desta suíte precisa falar a MESMA query que o código consulta; com
   *  as duas soltas, ele responderia a uma pergunta que ninguém faz e todos os
   *  casos abaixo ficariam verdes por vacuidade. */
  it('e o mock desta suíte responde exatamente a ela', () => {
    expect(mockMobileViewport).toBe(MOBILE_VIEWPORT);
  });
});

describe('gaveta de ferramentas no celular', () => {
  beforeEach(() => {
    mockIsSmallScreen = true;
    localStorage.clear();
  });

  it('existe e atende pelo id que o botão do header promete', () => {
    render(<UnifiedSidebar side="right" />);
    expect(document.getElementById(DRAWER)).not.toBeNull();
  });

  it('nasce fechada: deslizada para fora e fora do tab order', () => {
    render(<UnifiedSidebar side="right" />);
    const gaveta = document.getElementById(DRAWER)!;
    /** Por TOKEN: `toContain('translate-x-full')` é satisfeito por
     *  `-translate-x-full`, o parque da gaveta ESQUERDA. Se o ternário de
     *  direção regredisse, a gaveta de ferramentas fechada ficaria uma tela
     *  inteira à esquerda — deslizando do lado errado — e este caso ficaria
     *  verde. */
    expect([...gaveta.classList]).toContain('translate-x-full');
    expect(gaveta).toHaveAttribute('inert');
  });

  it('abre quando o átomo abre', async () => {
    render(
      <>
        <UnifiedSidebar side="right" />
        <Abridor />
      </>,
    );
    await userEvent.click(screen.getByTestId('abre'));
    const gaveta = document.getElementById(DRAWER)!;
    expect([...gaveta.classList]).toContain('translate-x-0');
    expect(gaveta).not.toHaveAttribute('inert');
  });

  /** O id é do lado DIREITO. Se a esquerda o carregasse também, o
   *  `aria-controls` do botão de ferramentas resolveria para dois elementos e
   *  `getElementById` devolveria o errado. */
  it('a barra do histórico não usa o id da gaveta de ferramentas', () => {
    render(<UnifiedSidebar />);
    expect(document.getElementById(DRAWER)).toBeNull();
  });

  /** E tem o SEU: `OpenSidebar` anuncia `aria-controls="chat-history-nav"`
   *  desde sempre, e nenhum elemento vivo carregava esse id — o leitor de tela
   *  anunciava um controle e não achava o que ele controla.
   *
   *  A asserção parte do BOTÃO e resolve o id no DOM, em vez de comparar
   *  constante com constante: medido, um caso que afirmasse
   *  `getElementById(HISTORY_DRAWER_ID)` continuava verde com a constante
   *  renomeada, porque o `aria-controls` vivo usava um literal e os dois
   *  passavam a discordar em silêncio — exatamente o que a constante existe
   *  para impedir. */
  it('a barra do histórico atende pelo id que o OpenSidebar anuncia', () => {
    render(
      <>
        <OpenSidebar />
        <UnifiedSidebar />
      </>,
    );
    const anunciado = screen.getByTestId(OPEN_SIDEBAR_ID).getAttribute('aria-controls');
    expect(anunciado).toBe(HISTORY_DRAWER_ID);
    expect(document.getElementById(anunciado!)).not.toBeNull();
  });

  /** As gavetas se anunciam: um `<div tabIndex={-1}>` anônimo recebe o foco
   *  sem dizer nada a quem usa leitor de tela. */
  it('a gaveta se anuncia como diálogo com o nome DELA', () => {
    render(<UnifiedSidebar side="right" />);
    const gaveta = document.getElementById(DRAWER)!;
    expect(gaveta).toHaveAttribute('role', 'dialog');
    /** O VALOR, e não `toBeTruthy()`: o defeito levantado foi justamente o
     *  rótulo errado — as duas barras anunciavam "Control Panel", e o
     *  histórico não é o painel de controle. Qualquer string não vazia passava
     *  por uma asserção de existência, inclusive a chave crua sem tradução. */
    expect(gaveta).toHaveAttribute('aria-label', 'Control Panel');
  });

  /** E a do histórico não herda o nome da vizinha.
   *
   *  Em regime DESKTOP, que é onde o rótulo da esquerda existe: no ramo mobile
   *  ela não recebe `aria-label` nenhum, então um caso ali passava mesmo com as
   *  duas barras rotuladas "Control Panel" — medido. O `<aside>` ancorado é
   *  que anuncia as duas como landmark, e é ele que o `aria-controls` do
   *  "Open sidebar" passou a alcançar. */
  it('a barra do histórico não se anuncia como painel de controle', () => {
    mockIsSmallScreen = false;
    render(<UnifiedSidebar />);
    const barra = document.getElementById(HISTORY_DRAWER_ID)!;
    expect(barra.getAttribute('aria-label')).toBe('Chat History');
  });

  /** A metade DESKTOP da mesma correção: o comentário que a justifica fala de
   *  "o `aria-controls` pendurado em viewport larga", e nada exercitava isso —
   *  devolver o id a `undefined` no ramo ancorado deixava a suíte verde. */
  it('o aria-controls também resolve no desktop', () => {
    mockIsSmallScreen = false;
    render(
      <>
        <OpenSidebar />
        <UnifiedSidebar />
      </>,
    );
    const anunciado = screen.getByTestId(OPEN_SIDEBAR_ID).getAttribute('aria-controls');
    expect(document.getElementById(anunciado!)).not.toBeNull();
  });

  /** No desktop a gaveta não é o caminho: quem abre é o trilho de ícones, que
   *  este ramo nem renderiza. Sem esta prova, um teste que passasse por
   *  acidente no desktop esconderia a regressão que o arquivo persegue. */
  it('no desktop não existe gaveta — o trilho é que abre', () => {
    mockIsSmallScreen = false;
    render(<UnifiedSidebar side="right" />);
    /** O id continua lá, agora no `<aside>` ancorado: ele é o alvo do
     *  `aria-controls`, que precisa resolver nos DOIS regimes. O que não
     *  existe no desktop é a GAVETA — o diálogo que desliza por cima. */
    const alvo = document.getElementById(DRAWER)!;
    expect(alvo).not.toBeNull();
    expect(alvo.tagName).toBe('ASIDE');
    expect(alvo).not.toHaveAttribute('role', 'dialog');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  /** O átomo normaliza o estado salvo na INICIALIZAÇÃO, o que cobre abrir o
   *  app no celular mas não girar o aparelho com o painel aberto: o ramo
   *  mobile montava já expandido, a gaveta por cima da conversa e — com o
   *  `inert` do Root — o chat inteiro sem foco, sem ninguém ter pedido. */
  it('fecha ao cruzar do desktop para o celular', async () => {
    mockIsSmallScreen = false;
    render(
      <>
        <UnifiedSidebar side="right" />
        <Abridor />
      </>,
    );
    await userEvent.click(screen.getByTestId('abre'));
    /** Aberta no desktop: lá o painel é o trilho ancorado, não um diálogo. */
    expect(screen.queryByRole('dialog')).toBeNull();

    cruzaBreakpoint(true);

    const gaveta = document.getElementById(DRAWER)!;
    expect(gaveta).toHaveAttribute('role', 'dialog');
    /** Por TOKEN: `toContain('translate-x-full')` é satisfeito por
     *  `-translate-x-full`, o parque da gaveta ESQUERDA. Se o ternário de
     *  direção regredisse, a gaveta de ferramentas fechada ficaria uma tela
     *  inteira à esquerda — deslizando do lado errado — e este caso ficaria
     *  verde. */
    expect([...gaveta.classList]).toContain('translate-x-full');
  });
});

/**
 * TASK-054: o rodapé do usuário (foto+nome+menu) só existia no ramo DESKTOP
 * (Sidebar.tsx). No retrato o breakpoint joga o histórico para a gaveta —
 * sem o rodapé lá, nome e menu do usuário só apareciam na HORIZONTAL, quando
 * a largura da paisagem (≥768px) devolvia o ramo desktop. O relato veio do
 * Fiepi; aqui se prende que a gaveta do retrato carrega o usuário também.
 */
describe('rodapé do usuário na gaveta do histórico (TASK-054)', () => {
  beforeEach(() => {
    mockIsSmallScreen = true;
    localStorage.clear();
  });

  function AbridorHistorico() {
    const setOpen = useSetRecoilState(store.sidebarExpanded);
    return (
      <button data-testid="abre-historico" onClick={() => setOpen(true)}>
        abrir histórico
      </button>
    );
  }

  it('aberta no retrato, a gaveta do histórico mostra o usuário', async () => {
    render(
      <>
        <UnifiedSidebar />
        <AbridorHistorico />
      </>,
    );
    await userEvent.click(screen.getByTestId('abre-historico'));

    /** findBy: o AccountSettings é lazy — o fallback do Suspense resolve
     *  depois do microtask do import. Se o lazy regredisse para um render
     * que nunca resolve, é este await que falharia, não um queryBy seco. */
    const usuario = await screen.findByTestId('nav-user');
    expect(usuario).toHaveTextContent('Nome do Usuário');

    /** Dentro da GAVETA do histórico, não solto no fundo da página: o nome
     *  precisa pertencer ao painel que o usuário está olhando. */
    const gaveta = document.getElementById(HISTORY_DRAWER_ID)!;
    expect(gaveta.contains(usuario)).toBe(true);
  });

  /** Fechada pelo átomo, o rodapé VIAJA com a gaveta: o nav-user continua
   *  dentro dela (não vira um fantasma clicável fora do painel) e a gaveta
   *  recua para a esquerda com o token da ESQUERDA (`-translate-x-full`, não
   *  o parque da direita). */
  it('fechada, o rodapé viaja para fora junto com a gaveta', async () => {
    function FechaHistorico() {
      const setOpen = useSetRecoilState(store.sidebarExpanded);
      return (
        <button data-testid="fecha-historico" onClick={() => setOpen(false)}>
          fechar histórico
        </button>
      );
    }
    render(
      <>
        <UnifiedSidebar />
        <AbridorHistorico />
        <FechaHistorico />
      </>,
    );
    await userEvent.click(screen.getByTestId('abre-historico'));
    const usuario = await screen.findByTestId('nav-user');
    await userEvent.click(screen.getByTestId('fecha-historico'));

    const gaveta = document.getElementById(HISTORY_DRAWER_ID)!;
    expect(gaveta.contains(usuario)).toBe(true);
    expect([...gaveta.classList]).toContain('-translate-x-full');
  });

  /** A outra orientação do relato: na HORIZONTAL a largura devolve o ramo
   *  desktop — e o rodapé precisa continuar lá. Era o único lugar onde ele
   *  existia antes do fix; este caso prende que o fix não o tirou de onde
   *  funcionava. */
  it('na horizontal (ramo desktop), o rodapé continua no trilho expandido', async () => {
    mockIsSmallScreen = false;
    render(<UnifiedSidebar />);
    const usuario = await screen.findByTestId('nav-user');
    const barra = document.getElementById(HISTORY_DRAWER_ID)!;
    expect(barra.tagName).toBe('ASIDE');
    expect(barra.contains(usuario)).toBe(true);
  });

  /** A gaveta de FERRAMENTAS não herda o rodapé: nome e menu pertencem ao
   *  histórico (mesma divisão do ramo desktop, onde só variant 'full' os
   *  tem). */
  it('a gaveta de ferramentas não mostra o usuário', async () => {
    render(
      <>
        <UnifiedSidebar side="right" />
        <Abridor />
      </>,
    );
    await userEvent.click(screen.getByTestId('abre'));
    await screen.findByTestId('expanded-panel');
    expect(screen.queryByTestId('nav-user')).toBeNull();
  });
});

/**
 * A busca de mensagens sumiu do celular na travessia 0.8.8: o
 * `ConversationsSection` passou a desenhar o campo só no desktop, contando com
 * o `MobileBottomBar` do upstream, e a nossa gaveta não o montava. Aqui se
 * prende que o rodapé está NA gaveta do histórico, que o desktop não o ganha,
 * e que o novo-chat não aparece duas vezes (o topo é o `ExpandedPanel`,
 * mockado nesta suíte; o spec dele prende o `showNewChat`).
 */
describe('busca de mensagens na gaveta do histórico', () => {
  beforeEach(() => {
    mockIsSmallScreen = true;
    localStorage.clear();
  });

  function LigaBusca() {
    const setSearch = useSetRecoilState(store.search);
    return (
      <button data-testid="liga-busca" onClick={() => setSearch((s) => ({ ...s, enabled: true }))}>
        ligar busca
      </button>
    );
  }

  it('no celular, o campo e o novo-chat ficam no rodapé da gaveta', async () => {
    render(
      <>
        <UnifiedSidebar />
        <LigaBusca />
      </>,
    );
    await userEvent.click(screen.getByTestId('liga-busca'));

    const gaveta = document.getElementById(HISTORY_DRAWER_ID)!;
    const campo = screen.getByTestId('nav-search-input');
    expect(gaveta.contains(campo)).toBe(true);
    expect(gaveta.contains(screen.getByTestId('nav-new-chat-fab'))).toBe(true);
  });

  /** O rodapé é o último filho: é ele quem soma a área segura do iPhone. */
  it('o rodapé vem depois do usuário', async () => {
    render(
      <>
        <UnifiedSidebar />
        <LigaBusca />
      </>,
    );
    await userEvent.click(screen.getByTestId('liga-busca'));
    const usuario = await screen.findByTestId('nav-user');
    const novoChat = screen.getByTestId('nav-new-chat-fab');
    expect(
      usuario.compareDocumentPosition(novoChat) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('a gaveta de ferramentas não ganha o rodapé', async () => {
    render(
      <>
        <UnifiedSidebar side="right" />
        <LigaBusca />
      </>,
    );
    await userEvent.click(screen.getByTestId('liga-busca'));
    expect(screen.queryByTestId('nav-new-chat-fab')).toBeNull();
    expect(screen.queryByTestId('nav-search-input')).toBeNull();
  });

  /** Escape, scrim e botão fecham pelo MESMO caminho do rodapé
   *  (`useSidebarToggle`). Sem animador registrado (jsdom), ele aplica o átomo
   *  na hora — o caso prende que a gaveta do histórico fecha por ali. */
  it('Escape fecha a gaveta do histórico pelo caminho único', async () => {
    function AbreHistorico() {
      const setOpen = useSetRecoilState(store.sidebarExpanded);
      return (
        <button data-testid="abre-hist" onClick={() => setOpen(true)}>
          abrir
        </button>
      );
    }
    render(
      <>
        <UnifiedSidebar />
        <AbreHistorico />
      </>,
    );
    await userEvent.click(screen.getByTestId('abre-hist'));
    const gaveta = document.getElementById(HISTORY_DRAWER_ID)!;
    expect([...gaveta.classList]).toContain('translate-x-0');

    await userEvent.keyboard('{Escape}');

    expect([...gaveta.classList]).toContain('-translate-x-full');
    expect(gaveta).toHaveAttribute('inert');
  });

  it('no desktop nada muda: sem rodapé mobile', async () => {
    mockIsSmallScreen = false;
    render(
      <>
        <UnifiedSidebar />
        <LigaBusca />
      </>,
    );
    await userEvent.click(screen.getByTestId('liga-busca'));
    expect(screen.queryByTestId('nav-new-chat-fab')).toBeNull();
  });
});
