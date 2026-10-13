import React from 'react';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Artifacts from './Artifacts';
import store from '~/store';

const mockUseArtifacts = jest.fn();
let mockIsMobile = false;
let mockPrefersReducedMotion = false;

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useMediaQuery: (query: string) =>
    query === '(prefers-reduced-motion: reduce)' ? mockPrefersReducedMotion : mockIsMobile,
}));

jest.mock('~/Providers', () => ({
  useMutationState: () => ({ isMutating: false }),
  useShareContext: () => ({ isSharedConvo: false }),
}));

jest.mock('~/hooks', () => ({
  useLocalize:
    () =>
    (key: string): string =>
      key,
  useFocusTrap: (
    containerRef: React.RefObject<HTMLElement | null>,
    active: boolean,
    onEscape?: () => void,
  ) => {
    const ReactModule = jest.requireActual<typeof import('react')>('react');
    ReactModule.useEffect(() => {
      if (!active) {
        return;
      }
      const container = containerRef.current;
      const firstFocusable = container?.querySelector<HTMLElement>('button, [tabindex="0"]');
      firstFocusable?.focus();
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          onEscape?.();
        }
      };
      container?.addEventListener('keydown', handleKeyDown);
      return () => container?.removeEventListener('keydown', handleKeyDown);
    }, [active, containerRef, onEscape]);
  },
}));

jest.mock('~/hooks/Artifacts/useArtifacts', () => ({
  __esModule: true,
  default: () => mockUseArtifacts(),
}));

jest.mock('./ArtifactTabs', () => ({
  __esModule: true,
  default: () => <div data-testid="artifact-content" />,
}));

jest.mock('./ArtifactVersion', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('./DownloadArtifact', () => ({
  __esModule: true,
  default: () => <div data-testid="download-artifact" />,
}));

jest.mock('./Mermaid/Export', () => ({
  __esModule: true,
  default: () => <div data-testid="mermaid-export" />,
}));

jest.mock('~/components/Messages/Content/CopyButton', () => ({
  __esModule: true,
  default: () => null,
}));

/** Jest 30 has advanceTimersToNextFrame; the repo's @types/jest predates it. */
const fakeTimers = jest as typeof jest & { advanceTimersToNextFrame(): void };

const ArtifactStateProbe = () => {
  const currentArtifactId = useRecoilValue(store.currentArtifactId);
  const isVisible = useRecoilValue(store.artifactsVisibility);
  return (
    <output
      data-testid="artifact-state"
      data-current-id={currentArtifactId ?? ''}
      data-visible={isVisible}
    />
  );
};

describe('Artifacts panel accessibility', () => {
  beforeEach(() => {
    mockIsMobile = false;
    mockPrefersReducedMotion = false;
    mockUseArtifacts.mockReturnValue({
      activeTab: 'code',
      setActiveTab: jest.fn(),
      currentIndex: 0,
      currentArtifact: {
        id: 'mermaid-artifact-1',
        type: 'application/vnd.mermaid',
        title: 'Diagram',
        content: 'graph TD\nA-->B',
        lastUpdateTime: 1,
      },
      orderedArtifactIds: ['mermaid-artifact-1'],
      setCurrentArtifactId: jest.fn(),
    });
  });

  it('hides the Sandpack refresh action for Mermaid previews', async () => {
    mockUseArtifacts.mockReturnValue({
      activeTab: 'preview',
      setActiveTab: jest.fn(),
      currentIndex: 0,
      currentArtifact: {
        id: 'mermaid-artifact-1',
        type: 'application/vnd.mermaid',
        title: 'Diagram',
        content: 'graph TD\nA-->B',
        lastUpdateTime: 1,
      },
      orderedArtifactIds: ['mermaid-artifact-1'],
      setCurrentArtifactId: jest.fn(),
    });

    render(
      <RecoilRoot>
        <Artifacts />
      </RecoilRoot>,
    );

    await screen.findByRole('region', { name: 'Diagram' });
    expect(screen.queryByRole('button', { name: 'com_ui_refresh' })).not.toBeInTheDocument();
    expect(screen.getByTestId('mermaid-export')).toBeInTheDocument();
    /* The export menu owns SVG, PNG and the source, so a second download
     * control beside it would be a fourth, unlabelled way to save the same
     * diagram. */
    expect(screen.queryByTestId('download-artifact')).not.toBeInTheDocument();
  });

  it('opens a preview-capable artifact on its preview tab after a code-only one', async () => {
    /* A code-only artifact forces the Code tab. That constraint used to be
     * written back into the panel's shared `activeTab`, so the next HTML or
     * diagram row opened on Code while announcing a rendered preview. */
    const setActiveTab = jest.fn();
    const codeOnly = {
      activeTab: 'code',
      setActiveTab,
      currentIndex: 0,
      currentArtifact: {
        id: 'code-artifact-1',
        type: 'application/vnd.code',
        title: 'ingest.py',
        content: 'print(1)',
        lastUpdateTime: 1,
      },
      orderedArtifactIds: ['code-artifact-1', 'html-artifact-1'],
      setCurrentArtifactId: jest.fn(),
    };
    mockUseArtifacts.mockReturnValue(codeOnly);

    const { rerender } = render(
      <RecoilRoot>
        <Artifacts />
      </RecoilRoot>,
    );
    await screen.findByRole('region', { name: 'ingest.py' });
    /* Nothing to reset while the constrained artifact is the open one. */
    expect(setActiveTab).not.toHaveBeenCalledWith('preview');

    mockUseArtifacts.mockReturnValue({
      ...codeOnly,
      currentIndex: 1,
      currentArtifact: {
        id: 'html-artifact-1',
        type: 'text/html',
        title: 'dashboard.html',
        content: '<h1>hi</h1>',
        lastUpdateTime: 2,
      },
    });
    rerender(
      <RecoilRoot>
        <Artifacts />
      </RecoilRoot>,
    );

    await waitFor(() => expect(setActiveTab).toHaveBeenCalledWith('preview'));
  });

  it('keeps the Mermaid export action on the code tab', async () => {
    render(
      <RecoilRoot>
        <Artifacts />
      </RecoilRoot>,
    );

    await screen.findByRole('region', { name: 'Diagram' });
    /* Saving the source never needed a rendered preview, and a download
     * control that disappears when the user switches tabs reads as a bug. */
    expect(screen.getByTestId('mermaid-export')).toBeInTheDocument();
    expect(screen.queryByTestId('download-artifact')).not.toBeInTheDocument();
  });

  it('keeps the generic download control for non-Mermaid artifacts', async () => {
    mockUseArtifacts.mockReturnValue({
      activeTab: 'preview',
      setActiveTab: jest.fn(),
      currentIndex: 0,
      currentArtifact: {
        id: 'html-artifact-1',
        type: 'text/html',
        title: 'Page',
        content: '<h1>Hi</h1>',
        lastUpdateTime: 1,
      },
      orderedArtifactIds: ['html-artifact-1'],
      setCurrentArtifactId: jest.fn(),
    });

    render(
      <RecoilRoot>
        <Artifacts />
      </RecoilRoot>,
    );

    await screen.findByRole('region', { name: 'Page' });
    expect(screen.getByTestId('download-artifact')).toBeInTheDocument();
    expect(screen.queryByTestId('mermaid-export')).not.toBeInTheDocument();
  });

  it('keeps the refresh action for sandboxed previews', async () => {
    mockUseArtifacts.mockReturnValue({
      activeTab: 'preview',
      setActiveTab: jest.fn(),
      currentIndex: 0,
      currentArtifact: {
        id: 'html-artifact-1',
        type: 'text/html',
        title: 'Page',
        content: '<h1>Hi</h1>',
        lastUpdateTime: 1,
      },
      orderedArtifactIds: ['html-artifact-1'],
      setCurrentArtifactId: jest.fn(),
    });

    render(
      <RecoilRoot>
        <Artifacts />
      </RecoilRoot>,
    );

    await screen.findByRole('region', { name: 'Page' });
    expect(screen.getByRole('button', { name: 'com_ui_refresh' })).toBeInTheDocument();
  });

  it('keeps the resizable layout ID distinct from the controlled Artifact region', async () => {
    const { container } = render(
      <RecoilRoot>
        <div id="artifacts-panel">
          <Artifacts />
        </div>
      </RecoilRoot>,
    );

    await screen.findByRole('region', { name: 'Diagram' });

    expect(container.querySelectorAll('#artifacts-panel')).toHaveLength(1);
    expect(container.querySelectorAll('#artifact-viewer')).toHaveLength(1);
  });

  it('supports keyboard resizing and restores focus after the mobile sheet closes', () => {
    mockIsMobile = true;
    const opener = document.createElement('button');
    opener.textContent = 'Open artifact';
    document.body.appendChild(opener);
    opener.focus();

    /* The sheet opens after a 50ms timer and hands focus back after the 250ms
     * slide-out plus one animation frame. On real timers those waits ran on
     * the wall clock inside waitFor's 1s budget, which a saturated CI worker
     * missed; here the test drives the clock itself. */
    jest.useFakeTimers();
    try {
      render(
        <RecoilRoot>
          <Artifacts />
        </RecoilRoot>,
      );

      const dialog = screen.getByRole('dialog', { name: 'Diagram' });
      const separator = screen.getByRole('separator', { name: 'com_ui_resize_artifact_panel' });
      act(() => {
        jest.advanceTimersByTime(50);
      });
      expect(separator).toHaveFocus();

      fireEvent.keyDown(separator, { key: 'ArrowDown' });
      expect(separator).toHaveAttribute('aria-valuenow', '80');
      expect(dialog).toHaveStyle({ height: '80vh' });

      fireEvent.keyDown(separator, { key: 'Home' });
      expect(separator).toHaveAttribute('aria-valuenow', '10');
      expect(dialog).toHaveStyle({ height: '10vh' });

      fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));
      expect(opener).not.toHaveFocus();

      act(() => {
        jest.advanceTimersByTime(249);
      });
      expect(opener).not.toHaveFocus();

      // the slide-out ends here and the focus waits for the next frame
      act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(opener).not.toHaveFocus();

      act(() => {
        fakeTimers.advanceTimersToNextFrame();
      });
      expect(opener).toHaveFocus();

      act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(opener).toHaveFocus();
    } finally {
      jest.useRealTimers();
      opener.remove();
    }
  });

  it('closes without the animation delay when reduced motion is preferred', () => {
    mockIsMobile = true;
    mockPrefersReducedMotion = true;
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();

    jest.useFakeTimers();
    try {
      render(
        <RecoilRoot
          initializeState={({ set }) => {
            set(store.currentArtifactId, 'mermaid-artifact-1');
            set(store.artifactsVisibility, true);
          }}
        >
          <ArtifactStateProbe />
          <Artifacts />
        </RecoilRoot>,
      );

      const separator = screen.getByRole('separator', { name: 'com_ui_resize_artifact_panel' });
      act(() => {
        jest.advanceTimersByTime(50);
      });
      expect(separator).toHaveFocus();

      fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));

      expect(screen.getByTestId('artifact-state')).toHaveAttribute('data-current-id', '');
      expect(screen.getByTestId('artifact-state')).toHaveAttribute('data-visible', 'false');
      expect(opener).not.toHaveFocus();

      // no slide-out to wait for: one frame hands focus back
      act(() => {
        fakeTimers.advanceTimersToNextFrame();
      });
      expect(opener).toHaveFocus();

      act(() => {
        jest.runOnlyPendingTimers();
      });
      expect(opener).toHaveFocus();
    } finally {
      jest.useRealTimers();
      opener.remove();
    }
  });
});
