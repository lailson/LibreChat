import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RecoilRoot } from 'recoil';
import EditTextPart from '../EditTextPart';

/**
 * LabsChat guard: message-part edit mode shows only Save + Cancel. The upstream
 * "save-only" middle button was dropped and the remaining submit button
 * relabeled to com_ui_save. Fails if a merge reintroduces the third button.
 */

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/Providers', () => ({
  useMessagesOperations: () => ({ ask: jest.fn(), getMessages: () => [] }),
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
  };
});

jest.mock('~/components/Chat/Messages/Content/Container', () => {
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
      <EditTextPart
        part={{ type: 'text', text: 'hello' } as any}
        index={0}
        messageId="m1"
        isSubmitting={false}
        enterEdit={jest.fn()}
        siblingIdx={0}
        setSiblingIdx={jest.fn()}
      />
    </RecoilRoot>,
  );

describe('EditTextPart controls (LabsChat: Save + Cancel only)', () => {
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
