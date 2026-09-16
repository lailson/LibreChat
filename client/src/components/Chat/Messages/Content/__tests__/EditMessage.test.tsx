import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RecoilRoot } from 'recoil';
import type { TMessage } from 'librechat-data-provider';
import EditMessage from '../EditMessage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

/**
 * LabsChat guard: message edit mode shows only Save + Cancel. The upstream
 * "save-only" middle button was dropped and the remaining submit button
 * relabeled to com_ui_save. Fails if a merge reintroduces the third button.
 */

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/Providers', () => ({
  useMessagesOperations: () => ({ getMessages: () => [] }),
  useMessagesConversation: () => ({ messages: [] }),
}));

jest.mock('~/hooks/Chat', () => ({
  useGetAddedConvo: () => () => undefined,
}));

jest.mock('@librechat/client', () => {
  const react = jest.requireActual('react');
  return {
    TextareaAutosize: react.forwardRef((props: any, ref: any) =>
      react.createElement('textarea', { ref, ...props }),
    ),
    TooltipAnchor: ({ render }: { render: React.ReactElement }) => render,
    Alert: ({ children }: { children?: React.ReactNode }) =>
      react.createElement('div', null, children),
    Button: ({ children, ...rest }: { children?: React.ReactNode }) =>
      react.createElement('button', rest, children),
  };
});

jest.mock('../Container', () => {
  const react = jest.requireActual('react');
  return {
    __esModule: true,
    default: ({ children }: { children: React.ReactNode }) =>
      react.createElement('div', null, children),
  };
});

const renderEdit = () =>
  render(
    <RecoilRoot>
      <QueryClientProvider client={qc}>
        <EditMessage
          text="hello"
          message={{ messageId: 'm1', parentMessageId: 'p1', conversationId: 'c1' } as TMessage}
          isSubmitting={false}
          ask={jest.fn()}
          enterEdit={jest.fn()}
          siblingIdx={0}
          setSiblingIdx={jest.fn()}
        />
      </QueryClientProvider>
    </RecoilRoot>,
  );

describe('EditMessage controls (LabsChat: Save + Cancel only)', () => {
  it('renders only Save and Cancel', () => {
    renderEdit();
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_cancel' })).toBeInTheDocument();
  });

  it('drops the save-only button', () => {
    renderEdit();
    expect(screen.queryByText('com_ui_save_submit')).not.toBeInTheDocument();
    expect(screen.queryAllByText('com_ui_save')).toHaveLength(1);
  });
});
