import { useRef } from 'react';
import { render, screen, waitFor } from 'test/layout-test-utils';
import '@testing-library/jest-dom';
import type { TConversation } from 'librechat-data-provider';
import ExportModal from '../ExportModal';

jest.mock('~/hooks/ScreenshotContext', () => ({
  useScreenshot: () => ({ captureScreenshot: jest.fn() }),
}));

const conversation = { conversationId: 'abc', title: 'Test' } as TConversation;

function Harness({ open }: { open: boolean }) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={triggerRef} data-testid="trigger">
        trigger
      </button>
      <ExportModal
        open={open}
        onOpenChange={jest.fn()}
        conversation={conversation}
        triggerRef={triggerRef}
      />
    </>
  );
}

describe('ExportModal focus restoration', () => {
  it('does not steal focus to the trigger when it mounts already closed', () => {
    render(<Harness open={false} />);
    expect(screen.getByTestId('trigger')).not.toHaveFocus();
  });

  it('restores focus to the trigger when the modal closes', async () => {
    const { rerender } = render(<Harness open={true} />);
    rerender(<Harness open={false} />);
    await waitFor(() => expect(screen.getByTestId('trigger')).toHaveFocus());
  });
});
