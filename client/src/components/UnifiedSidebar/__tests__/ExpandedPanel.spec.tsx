import React from 'react';
import { RecoilRoot } from 'recoil';
import '@testing-library/jest-dom/extend-expect';
import { MessagesSquare, NotebookPen } from 'lucide-react';
import { render, fireEvent, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MutableSnapshot } from 'recoil';
import { ActivePanelProvider, DEFAULT_PANEL } from '~/Providers/ActivePanelContext';

const mockNewConversation = jest.fn();
const mockClearMessagesCache = jest.fn();

jest.mock('~/store', () => {
  const { atom } = jest.requireActual('recoil');
  let counter = 0;
  const switchAtom = atom({
    key: 'mock-newChatSwitchToHistory',
    default: true,
  });
  const customShortcutsAtom = atom({
    key: 'mock-customShortcuts',
    default: {},
  });
  const shortcutsEnabledAtom = atom({
    key: 'mock-shortcutsEnabled',
    default: true,
  });
  return {
    __esModule: true,
    default: {
      conversationByIndex: () =>
        atom({ key: `mock-conversationByIndex-${counter++}`, default: null }),
      newChatSwitchToHistory: switchAtom,
      customShortcuts: customShortcutsAtom,
      shortcutsEnabled: shortcutsEnabledAtom,
    },
  };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useNewConvo: () => ({ newConversation: mockNewConversation }),
  useShowMarketplace: () => false,
}));

jest.mock('~/utils', () => ({
  clearMessagesCache: (...args: unknown[]) => mockClearMessagesCache(...args),
  cn: (...classes: unknown[]) => classes.filter(Boolean).join(' '),
}));

jest.mock('~/components/Chat/Menus/OpenSidebar', () => ({
  CLOSE_SIDEBAR_ID: 'close-sidebar',
}));

jest.mock('~/components/Nav/AccountSettings', () => ({
  __esModule: true,
  default: () => <div data-testid="account-settings" />,
}));

import ExpandedPanel from '../ExpandedPanel';
import store from '~/store';

const createLinks = () => [
  {
    title: 'com_ui_chat_history' as const,
    icon: MessagesSquare,
    id: DEFAULT_PANEL,
  },
  {
    title: 'com_ui_prompts' as const,
    icon: NotebookPen,
    id: 'prompts',
  },
];

const createQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderPanel({
  expanded = true,
  variant,
  showNewChat,
  onCollapse = jest.fn(),
  onExpand = jest.fn(),
  initialPanel = DEFAULT_PANEL,
  initializeState,
}: {
  expanded?: boolean;
  variant?: 'full' | 'tools';
  showNewChat?: boolean;
  onCollapse?: jest.Mock;
  onExpand?: jest.Mock;
  initialPanel?: string;
  initializeState?: (snapshot: MutableSnapshot) => void;
} = {}) {
  if (initialPanel !== DEFAULT_PANEL) {
    localStorage.setItem('side:active-panel', initialPanel);
  }

  const result = render(
    <QueryClientProvider client={createQueryClient()}>
      <RecoilRoot initializeState={initializeState}>
        <ActivePanelProvider>
          <ExpandedPanel
            links={createLinks()}
            expanded={expanded}
            variant={variant}
            showNewChat={showNewChat}
            onCollapse={onCollapse}
            onExpand={onExpand}
          />
        </ActivePanelProvider>
      </RecoilRoot>
    </QueryClientProvider>,
  );

  return { ...result, onCollapse, onExpand };
}

describe('ExpandedPanel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  describe('NavIconButton collapse toggle', () => {
    it('collapses sidebar when clicking the active icon while expanded', () => {
      const { onCollapse } = renderPanel({ expanded: true });
      const activeButton = screen.getByRole('button', { name: 'com_ui_chat_history' });
      fireEvent.click(activeButton);
      expect(onCollapse).toHaveBeenCalledTimes(1);
    });

    it('switches panel when clicking an inactive icon while expanded', () => {
      const { onCollapse } = renderPanel({ expanded: true });
      const inactiveButton = screen.getByRole('button', { name: 'com_ui_prompts' });
      fireEvent.click(inactiveButton);
      expect(onCollapse).not.toHaveBeenCalled();
      expect(localStorage.getItem('side:active-panel')).toBe('prompts');
    });

    it('expands sidebar when clicking any icon while collapsed', () => {
      const { onExpand } = renderPanel({ expanded: false });
      const activeButton = screen.getByRole('button', { name: 'com_ui_chat_history' });
      fireEvent.click(activeButton);
      expect(onExpand).toHaveBeenCalledTimes(1);
    });

    it('sets active panel and expands when clicking an inactive icon while collapsed', () => {
      const { onExpand } = renderPanel({ expanded: false });
      const inactiveButton = screen.getByRole('button', { name: 'com_ui_prompts' });
      fireEvent.click(inactiveButton);
      expect(onExpand).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem('side:active-panel')).toBe('prompts');
    });
  });

  describe('NewChatButton panel switch', () => {
    it('switches to chat history panel on new chat click when setting is enabled', () => {
      renderPanel({ expanded: true, initialPanel: 'prompts' });

      const newChatLink = screen.getByTestId('new-chat-button');
      fireEvent.click(newChatLink);

      expect(mockNewConversation).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem('side:active-panel')).toBe(DEFAULT_PANEL);
    });

    it('does not switch panel on new chat click when setting is disabled', () => {
      renderPanel({
        expanded: true,
        initialPanel: 'prompts',
        initializeState: ({ set }: MutableSnapshot) => {
          set(store.newChatSwitchToHistory, false);
        },
      });

      const newChatLink = screen.getByTestId('new-chat-button');
      fireEvent.click(newChatLink);

      expect(mockNewConversation).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem('side:active-panel')).toBe('prompts');
    });
  });

  /**
   * LabsChat: o contrato de layout do fork (DECISIONS #8 + reunião 11/09).
   * O merge 0.8.6 trocou o cabeçalho h-auto/w-full por h-full fixo e devolveu
   * uma coluna de ícones solta dentro de um aside de 540px — barras "gigantes"
   * e conteúdo da seção ativa com altura zero. Estas asserções travam o formato.
   */
  describe('LabsChat layout contract', () => {
    it('collapsed panel is the 56px icon rail (h-full w-14)', () => {
      const { container } = renderPanel({ expanded: false });
      const root = container.firstChild as HTMLElement;
      expect(root.className).toContain('h-full');
      expect(root.className).toContain('w-14');
      expect(root.className).not.toContain('w-full');
    });

    it('expanded panel header is h-auto w-full so the section content below keeps its height', () => {
      const { container } = renderPanel({ expanded: true });
      const root = container.firstChild as HTMLElement;
      expect(root.className).toContain('h-auto');
      expect(root.className).toContain('w-full');
      expect(root.className).not.toContain('w-14');
    });

    it('expanded panel shows visible labels next to icons', () => {
      renderPanel({ expanded: true });
      const button = screen.getByRole('button', { name: 'com_ui_chat_history' });
      expect(button.textContent).toContain('com_ui_chat_history');
    });

    it('collapsed panel hides labels (icon + tooltip only)', () => {
      renderPanel({ expanded: false });
      const button = screen.getByRole('button', { name: 'com_ui_chat_history' });
      expect(button.textContent).not.toContain('com_ui_chat_history');
    });

    it('tools variant (right bar) has no new-chat button', () => {
      renderPanel({ expanded: true, variant: 'tools' });
      expect(screen.queryByTestId('new-chat-button')).toBeNull();
    });

    it('full variant (left bar) has the new-chat button', () => {
      renderPanel({ expanded: true, variant: 'full' });
      expect(screen.getByTestId('new-chat-button')).toBeInTheDocument();
    });

    /** A gaveta do celular leva o novo-chat para o `MobileBottomBar`; o topo
     *  não pode repeti-lo. O padrão continua mostrando — é o desktop. */
    it('full variant drops the new-chat button when the drawer owns it', () => {
      renderPanel({ expanded: true, variant: 'full', showNewChat: false });
      expect(screen.queryByTestId('new-chat-button')).toBeNull();
      expect(screen.getByRole('button', { name: 'com_ui_chat_history' })).toBeInTheDocument();
    });
  });
});
