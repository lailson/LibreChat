import React from 'react';
import { render as rtlRender, screen, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RecoilRoot } from 'recoil';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Root from '~/routes/Root';
import { useCatalogReady, resetCatalogWarmup } from '~/hooks';

/**
 * TASK-054: o mount do `useCatalogWarmup` se perdeu num merge e nenhuma suíte
 * acusou — o hook tinha teste próprio (useCatalogWarmup.spec), mas o CONTRATO
 * "quem o monta é o Root" ficou sem dono. Com o warmup órfão, `ready` nascia
 * false e morria false: a query de servidores MCP nunca habilitava e o link
 * dos serviços MCP só aparecia se um painel visível chamasse `activateCatalog`
 * — no Fiepi, sem builder de agentes, nenhum caminho liberava.
 *
 * Este spec prende a ponta que quebrou: o Root autenticado libera os catálogos
 * sozinho, sem interação, depois do idle + stagger do warmup.
 */

let mockAutenticado = true;

/** Módulos-FOLHA, com factory seca: o barrel '~/hooks' real continua sendo
 *  carregado (o Root importa dele) e re-exporta estes mocks — e como nenhum
 *  factory chama `requireActual` de um sub-barrel, o carregamento circular
 *  (index → useTTSExternal → '~/hooks' → index) nunca passa por um objeto
 *  pela metade. Foi o que derrubou as duas primeiras tentativas: mockar o
 *  barrel exigia `requireActual` dele mesmo; mockar os sub-barrels
 *  (Agents/index etc.) repetia o ciclo uma camada abaixo. */
jest.mock('~/hooks/AuthContext', () => {
  const React = jest.requireActual('react');
  return {
    AuthContext: React.createContext(null),
    AuthContextProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useAuthContext: () => ({ isAuthenticated: mockAutenticado, logout: jest.fn() }),
  };
});
jest.mock('~/hooks/Conversations/useSearchEnabled', () => ({
  __esModule: true,
  default: () => {},
}));
jest.mock('~/hooks/Assistants/useAssistantsMap', () => ({
  __esModule: true,
  default: () => ({}),
}));
jest.mock('~/hooks/Agents/useAgentsMap', () => ({ __esModule: true, default: () => ({}) }));
jest.mock('~/hooks/Files/useFileMap', () => ({ __esModule: true, default: () => ({}) }));

jest.mock('~/data-provider', () => {
  const actual = jest.requireActual('~/data-provider');
  return {
    ...actual,
    useGetStartupConfig: () => ({ data: undefined }),
    useUserTermsQuery: () => ({ data: undefined }),
    useHealthCheck: () => {},
  };
});

jest.mock('~/hooks/useKeyboardShortcuts', () => ({ __esModule: true, default: () => {} }));
jest.mock('~/hooks/Nav/useSidebarState', () => ({
  __esModule: true,
  default: () => ({ isSmallScreen: false, expanded: false, setExpanded: jest.fn() }),
}));

jest.mock('~/components/UnifiedSidebar', () => ({
  UnifiedSidebar: () => <div data-testid="sidebar" />,
}));
jest.mock('~/components/Banners', () => ({ Banner: () => null }));
jest.mock('~/components/Nav/KeyboardShortcutsDialog', () => () => null);
jest.mock('~/components/Nav/KeyboardDeleteDialog', () => () => null);

/** O barrel ~/Providers arrasta queries; para este spec os providers são
 *  pass-through — o contrato é do Root, não das árvores que ele envolve. */
jest.mock('~/Providers', () => {
  const PassThrough = ({ children }: { children: React.ReactNode }) => <>{children}</>;
  return {
    SetConvoProvider: PassThrough,
    PromptGroupsProvider: PassThrough,
    FileMapContext: { Provider: PassThrough },
    AssistantsMapContext: { Provider: PassThrough },
    AgentsMapContext: { Provider: PassThrough },
  };
});

/** Lê o mesmo módulo que as queries de MCP consultam — a sonda é o que o
 *  usuário veria: catálogo liberado, link do MCP pode nascer. */
function Sonda() {
  const prompts = useCatalogReady('prompts');
  const mcpServers = useCatalogReady('mcpServers');
  const mcpTools = useCatalogReady('mcpTools');
  return (
    <>
      <span data-testid="pronto-prompts">{String(prompts)}</span>
      <span data-testid="pronto-mcp-servers">{String(mcpServers)}</span>
      <span data-testid="pronto-mcp-tools">{String(mcpTools)}</span>
    </>
  );
}

/** Sem autenticação o Root devolve null — mas o mount do hook ACONTECE antes
 *  do early return, e é isso que precisa continuar valendo: um reordenamento
 *  que coloque a chamada depois do `if` quebraria o warmup (hooks após
 *  retorno condicional violam as regras do React). A sonda fora do Root é
 *  quem enxerga o estado de módulo.
 *
 *  Render direto (não pelo layout-test-utils): o util já embrulha num
 *  BrowserRouter e o MemoryRouter daqui aninharia dois routers. O
 *  AuthContextProvider também não entra — o useAuthContext é mockado e nem
 *  lê contexto. */
function renderizaRoot() {
  return rtlRender(
    <QueryClientProvider client={new QueryClient()}>
      <RecoilRoot>
        <MemoryRouter initialEntries={['/c/new']}>
          <Sonda />
          <Routes>
            <Route element={<Root />}>
              <Route path="*" element={<div />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

/** jsdom não implementa requestIdleCallback: o hook cai no fallback
 *  `setTimeout(200)`. Pior caso do stagger (idle 200 + atraso 750 + jitter
 *  500 = 1450ms) fica abaixo dos 2000ms avançados. */
function avancaWarmup() {
  act(() => {
    jest.advanceTimersByTime(2000);
  });
}

describe('Root libera os catálogos de feature (mount do warmup)', () => {
  beforeEach(() => {
    mockAutenticado = true;
    resetCatalogWarmup();
    jest.useFakeTimers();
  });

  afterEach(() => {
    act(() => {
      jest.runOnlyPendingTimers();
    });
    jest.useRealTimers();
    resetCatalogWarmup();
  });

  it('autenticado: prompts, servidores e tools de MCP liberam sem interação', () => {
    renderizaRoot();
    avancaWarmup();

    expect(screen.getByTestId('pronto-prompts')).toHaveTextContent('true');
    expect(screen.getByTestId('pronto-mcp-servers')).toHaveTextContent('true');
    expect(screen.getByTestId('pronto-mcp-tools')).toHaveTextContent('true');
  });

  it('antes do idle+stagger, nada liberou — o gate existe de verdade', () => {
    renderizaRoot();
    expect(screen.getByTestId('pronto-mcp-servers')).toHaveTextContent('false');
    avancaWarmup();
    expect(screen.getByTestId('pronto-mcp-servers')).toHaveTextContent('true');
  });

  it('não autenticado: o Root não esquenta catálogo de sessão nenhuma', () => {
    mockAutenticado = false;
    renderizaRoot();
    avancaWarmup();
    expect(screen.getByTestId('pronto-mcp-servers')).toHaveTextContent('false');
  });
});
