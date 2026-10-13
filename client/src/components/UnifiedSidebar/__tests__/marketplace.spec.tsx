/* eslint-disable i18next/no-literal-string -- botão de teste: o rótulo é
   indiferente ao contrato e a regra existe para a UI, não para a suíte */
import React from 'react';
import { useSetRecoilState } from 'recoil';
import userEvent from '@testing-library/user-event';
import { PermissionTypes } from 'librechat-data-provider';
import { render, screen } from 'test/layout-test-utils';
import { HISTORY_DRAWER_ID } from '../constants';
import UnifiedSidebar from '../UnifiedSidebar';
import store from '~/store';

/**
 * LabsChat: a loja de agentes na barra da esquerda. O #15057 (upstream) a pôs
 * abaixo do novo-chat no ExpandedPanel; o nosso ExpandedPanel (contrato #9)
 * não absorveu a linha na travessia 0.8.8 e a loja sumiu da barra — só se
 * chegava a ela digitando /agents, porque a frota roda `modelSelect: false` e
 * o item do seletor de modelo nunca aparece.
 *
 * Aqui monta-se o UnifiedSidebar com o ExpandedPanel, o botão e o
 * `useShowMarketplace` REAIS; só a permissão do papel é simulada.
 */
const mockAcesso: Partial<Record<PermissionTypes, boolean>> = {};
jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: ({ permissionType }: { permissionType: PermissionTypes }) =>
    mockAcesso[permissionType] ?? false,
}));

const mockMobileViewport = '(max-width: 767.98px)';
let mockIsSmallScreen = false;
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useMediaQuery: (query: string) => mockIsSmallScreen && query === mockMobileViewport,
}));

/** O conteúdo das seções, o banner e o rodapé da conta arrastam queries que
 *  não fazem parte do contrato: a entrada mora no cabeçalho da barra. */
jest.mock('~/hooks/Nav/useUnifiedSidebarLinks', () => ({
  __esModule: true,
  default: () => [],
}));
jest.mock('~/components/SidePanel/Nav', () => ({
  __esModule: true,
  default: () => <div data-testid="side-panel-nav" />,
}));
jest.mock('../TenantBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/Nav/AccountSettings', () => ({
  __esModule: true,
  default: () => <div data-testid="nav-user" />,
}));

const ENTRADA = 'nav-agents-marketplace-button';

/** O rodapé da conta é `lazy`: esperar por ele fecha o Suspense dentro do
 *  `act`, antes das asserções. */
async function montar(ui: React.ReactElement) {
  render(ui);
  await screen.findByTestId('nav-user');
}

function Abridor() {
  const setOpen = useSetRecoilState(store.sidebarExpanded);
  return (
    <button data-testid="abre" onClick={() => setOpen(true)}>
      abrir
    </button>
  );
}

describe('loja de agentes na barra da esquerda', () => {
  beforeEach(() => {
    mockIsSmallScreen = false;
    mockAcesso[PermissionTypes.AGENTS] = true;
    mockAcesso[PermissionTypes.MARKETPLACE] = true;
    localStorage.clear();
  });

  it('aparece no desktop, com rótulo, apontando para /agents', async () => {
    await montar(<UnifiedSidebar />);
    const entrada = screen.getByTestId(ENTRADA);
    expect(entrada).toHaveAttribute('href', '/agents');
    expect(entrada).toHaveAccessibleName('Agent Marketplace');
    expect(entrada).toHaveTextContent('Agent Marketplace');
  });

  it('é alcançável pelo teclado logo depois do novo-chat', async () => {
    await montar(<UnifiedSidebar />);
    screen.getByTestId('new-chat-button').focus();
    await userEvent.tab();
    expect(screen.getByTestId(ENTRADA)).toHaveFocus();
  });

  it('some sem MARKETPLACE.USE', async () => {
    mockAcesso[PermissionTypes.MARKETPLACE] = false;
    await montar(<UnifiedSidebar />);
    expect(screen.queryByTestId(ENTRADA)).toBeNull();
  });

  it('some sem AGENTS.USE', async () => {
    mockAcesso[PermissionTypes.AGENTS] = false;
    await montar(<UnifiedSidebar />);
    expect(screen.queryByTestId(ENTRADA)).toBeNull();
  });

  it('não entra na barra de ferramentas da direita', () => {
    render(<UnifiedSidebar side="right" />);
    expect(screen.queryByTestId(ENTRADA)).toBeNull();
  });

  describe('no celular', () => {
    beforeEach(() => {
      mockIsSmallScreen = true;
    });

    it('aparece uma vez só, na gaveta do histórico', async () => {
      await montar(
        <>
          <UnifiedSidebar />
          <UnifiedSidebar side="right" />
        </>,
      );
      const entradas = screen.getAllByTestId(ENTRADA);
      expect(entradas).toHaveLength(1);
      expect(document.getElementById(HISTORY_DRAWER_ID)).toContainElement(entradas[0]);
    });

    it('fecha a gaveta ao navegar', async () => {
      await montar(
        <>
          <UnifiedSidebar />
          <Abridor />
        </>,
      );
      await userEvent.click(screen.getByTestId('abre'));
      const gaveta = document.getElementById(HISTORY_DRAWER_ID)!;
      expect(gaveta).not.toHaveAttribute('inert');

      await userEvent.click(screen.getByTestId(ENTRADA));
      expect(gaveta).toHaveAttribute('inert');
    });
  });
});
