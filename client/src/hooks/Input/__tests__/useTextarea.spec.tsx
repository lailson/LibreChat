import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';

jest.mock('@tanstack/react-query', () => ({
  useQuery: jest.fn(() => ({ data: undefined, isLoading: false })),
  useMutation: jest.fn(() => ({ mutate: jest.fn() })),
  useQueryClient: jest.fn(() => ({ setQueryData: jest.fn() })),
}));
import { Constants, EToolResources } from 'librechat-data-provider';
import type { UploadLifecycleCallbacks } from '~/hooks/Files/useFileHandling';
import {
  getDraft,
  getFilesDraft,
  getNewConversationDraftId,
  getPendingDraftId,
  renewNewConversationDraftToken,
} from '~/utils/drafts';

/** Reconstrução (22/09) do spec perdido no reset da working copy não-commitada.
 *  Cobre os comportamentos essenciais documentados: long-paste fallback,
 *  drafts de recovery, e o colar do Word/Office (imagem de fallback + texto). */

const mockForceResize = jest.fn();
const mockInsertTextAtCursor = jest.fn();
const mockResolvePastedTextFile = jest.fn();
const mockRouteFiles = jest.fn();
const mockGetUploadOptions = jest.fn(() => [EToolResources.context]);
const mockSetFilesLoading = jest.fn();
const mockShowToast = jest.fn();
const mockOpenModal = jest.fn();
const mockLocalize = jest.fn((key: string) => key);
const mockSetActivePrompt = jest.fn();
const mockSetPendingComposerText = jest.fn();
let mockPendingComposerText: string | undefined;

let useTextarea: typeof import('../useTextarea').default;
let mockIndex = 0;
let mockIsSubmitting = false;
let mockIsUploadConfigPending = false;
let mockConversation: { endpoint: string; conversationId?: string } = {
  endpoint: 'openAI',
  conversationId: 'convo-1',
};

const realUtils = {
  ...jest.requireActual('~/utils/drafts'),
  ...jest.requireActual('~/utils/files'),
};
jest.mock('~/utils/cn', () => ({ cn: jest.fn((...args: unknown[]) => args.filter(Boolean).join(' ')) }), { virtual: true });
jest.mock('~/utils', () => ({
  ...jest.requireActual('~/utils'),
  cn: jest.fn((...args: unknown[]) => args.filter(Boolean).join(' ')),

  forceResize: mockForceResize,
  insertTextAtCursor: mockInsertTextAtCursor,
  resolvePastedTextFile: mockResolvePastedTextFile,
  getEntityName: jest.fn(() => ''),
  getEntity: jest.fn(() => ({ entity: undefined, isAgent: false, isAssistant: false })),
  checkIfScrollable: jest.fn(() => false),
}));

jest.mock('recoil', () => {
  const anyFn = () =>
    new Proxy(jest.fn(), {
      get: (_t, prop) => (prop === '__esModule' ? false : anyFn()),
      apply: () => anyFn(),
    });
  return new Proxy(
    { useRecoilValue: jest.fn(() => true) },
    {
      get: (target, prop: string) => {
        if (prop === '__esModule') return false;
        if (prop === 'useRecoilValue') return target.useRecoilValue;
        if (prop === 'useRecoilState') {
          return jest.fn((atom: { key?: string }) =>
            atom?.key === 'pendingComposerText'
              ? [mockPendingComposerText, mockSetPendingComposerText]
              : [undefined, mockSetActivePrompt],
          );
        }
        return target[prop] ?? anyFn();
      },
    },
  );
});

jest.mock('@librechat/client', () => ({
  useToastContext: jest.fn(() => ({ showToast: mockShowToast })),
}));

jest.mock('~/hooks/Files/useFileUploadRouter', () => ({
  __esModule: true,
  default: jest.fn(() => mockRouteFiles),
}));

jest.mock('~/hooks', () => ({
  useLocalize: jest.fn(() => mockLocalize),
  useShortcutAriaKey: jest.fn(() => ''),
  useShortcutHint: jest.fn(() => ''),
  useHandleKeyUp: jest.fn(() => ({ handleKeyUp: jest.fn() })),
}));

jest.mock('~/hooks/Input/useComposerBindings', () => ({
  __esModule: true,
  default: jest.fn(() => ({ steerFromComposer: jest.fn(() => false) })),
}));

jest.mock('~/hooks/Messages/useLatestMessage', () => ({
  useLatestMessageMeta: jest.fn(() => ({ latestMessage: undefined })),
}));

jest.mock('~/Providers/ChatContext', () => ({
  useChatContext: jest.fn(() => ({
    index: 0,
    conversation: { conversationId: 'convo-1', endpoint: 'openAI' },
    isSubmitting: false,
    files: new Map(),
    setFiles: jest.fn(),
    setFilesLoading: jest.fn(),
  })),
}));

jest.mock('~/Providers/AssistantsMapContext', () => ({
  useAssistantsMapContext: jest.fn(() => new Map()),
}));

const pastedText = 'a'.repeat(2501);

beforeAll(async () => {
  useTextarea = (await import('../useTextarea')).default;
});

const createPasteEvent = (files: File[] = []) => ({
  clipboardData: {
    files,
    getData: jest.fn((type: string) => (type === 'text/plain' ? pastedText : '')),
  },
  preventDefault: jest.fn(),
});

/** Clipboard do Word colando texto formatado: o Office anexa a seleção como
 *  IMAGEM de fallback junto do texto real (html + plain). */
const createWordPasteEvent = (html: string, plain: string) => ({
  clipboardData: {
    files: [new File(['fake'], 'clipboard_image.png', { type: 'image/png' })],
    getData: jest.fn((type: string) => (type === 'text/html' ? html : plain)),
  },
  preventDefault: jest.fn(),
});

const renderTextareaHook = (initialAnswerModeActive = false) => {
  const textArea = document.createElement('textarea');
  const submitButtonRef = { current: document.createElement('button') };
  const setIsScrollable = jest.fn();
  let answerModeActive = initialAnswerModeActive;
  const hook = renderHook(() =>
    useTextarea({
      textAreaRef: { current: textArea },
      submitButtonRef,
      setIsScrollable,
      answerModeActive,
    }),
  );
  const rerender = (nextAnswerModeActive = answerModeActive) => {
    answerModeActive = nextAnswerModeActive;
    hook.rerender();
  };

  return { ...hook, rerender, textArea };
};

describe('useTextarea long-paste fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockPendingComposerText = undefined;
    mockIndex = 0;
    mockIsSubmitting = false;
    mockIsUploadConfigPending = false;
    mockConversation = { endpoint: 'openAI', conversationId: 'convo-1' };
    mockGetUploadOptions.mockReturnValue([EToolResources.context]);
    mockResolvePastedTextFile.mockImplementation((text: string) => ({
      file: new File([text], 'pasted-text.txt', { type: 'text/plain' }),
      toolResource: EToolResources.context,
    }));
  });

  it('keeps long pasted text inline while the composer is the answer box', () => {
    const { result } = renderTextareaHook(true);
    const event = createPasteEvent();

    act(() =>
      result.current.handlePaste(event as unknown as React.ClipboardEvent<HTMLTextAreaElement>),
    );

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(mockResolvePastedTextFile).not.toHaveBeenCalled();
    expect(mockRouteFiles).not.toHaveBeenCalled();
  });

  it('restores the paste when attachment validation rejects the file', async () => {
    mockRouteFiles.mockResolvedValueOnce(false);
    const { result, textArea } = renderTextareaHook();
    textArea.value = 'before  after';
    textArea.setSelectionRange(7, 7);
    const event = createPasteEvent();

    act(() =>
      result.current.handlePaste(event as unknown as React.ClipboardEvent<HTMLTextAreaElement>),
    );

    await waitFor(
      () =>
        expect(mockInsertTextAtCursor).toHaveBeenCalled(),
      { timeout: 15000 },
    );
    expect(textArea.value).toContain(pastedText);
  });

  it('does not restore the paste when the attachment is accepted', async () => {
    mockRouteFiles.mockResolvedValueOnce(true);
    const { result, textArea } = renderTextareaHook();
    textArea.value = 'before  after';
    textArea.setSelectionRange(7, 7);
    const event = createPasteEvent();

    act(() =>
      result.current.handlePaste(event as unknown as React.ClipboardEvent<HTMLTextAreaElement>),
    );

    await waitFor(
      () =>
        expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'com_ui_file_attached_as_text', status: 'info' }),
    ));
    expect(textArea.value).toBe('before  after');
  });

  it('replaces selected draft text when the attachment is accepted', async () => {
    mockRouteFiles.mockResolvedValueOnce(true);
    const { result, textArea } = renderTextareaHook();
    textArea.value = 'before selected after';
    textArea.setSelectionRange(7, 15);
    const event = createPasteEvent();

    act(() =>
      result.current.handlePaste(event as unknown as React.ClipboardEvent<HTMLTextAreaElement>),
    );

    await waitFor(
      () =>
        expect(getDraft('convo-1')).toEqual(
      expect.objectContaining({ value: 'before  after' }),
    ));
    expect(textArea.value).toBe('before  after');
  });

  it('restores the paste after an upload failure when the composer is unchanged', async () => {
    const event = createPasteEvent();
    let lifecycle: UploadLifecycleCallbacks | undefined;
    mockRouteFiles.mockImplementationOnce(
      (_files: File[], _toolResource: EToolResources, cb?: UploadLifecycleCallbacks) => {
        lifecycle = cb;
        lifecycle?.onStart?.('fail-file');
        lifecycle?.onError?.('fail-file');
        return Promise.resolve(false);
      },
    );
    const { result, textArea } = renderTextareaHook();
    textArea.value = '';

    act(() =>
      result.current.handlePaste(event as unknown as React.ClipboardEvent<HTMLTextAreaElement>),
    );

    await waitFor(
      () =>
        expect(textArea.value).toContain(pastedText));
  });

  it('skips upload-failure recovery when the conversation changed', async () => {
    const event = createPasteEvent();
    let lifecycle: UploadLifecycleCallbacks | undefined;
    mockConversation = { endpoint: 'openAI', conversationId: 'convo-A' };
    mockRouteFiles.mockImplementationOnce(
      (_files: File[], _toolResource: EToolResources, cb?: UploadLifecycleCallbacks) => {
        lifecycle = cb;
        return Promise.resolve(true);
      },
    );
    const { result, textArea } = renderTextareaHook();

    act(() =>
      result.current.handlePaste(event as unknown as React.ClipboardEvent<HTMLTextAreaElement>),
    );

    // muda a conversa após o paste e simula falha de upload
    mockConversation = { endpoint: 'openAI', conversationId: 'convo-B' };
    act(() => {
      lifecycle?.onError?.('any-file');
    });
    expect(textArea.value).toBe('');
  });

  it('skips upload-failure recovery when answer mode becomes active', async () => {
    const event = createPasteEvent();
    const { result, rerender } = renderTextareaHook();
    let lifecycle: UploadLifecycleCallbacks | undefined;
    mockRouteFiles.mockImplementationOnce(
      (_files: File[], _toolResource: EToolResources, cb?: UploadLifecycleCallbacks) => {
        lifecycle = cb;
        return Promise.resolve(true);
      },
    );

    act(() =>
      result.current.handlePaste(event as unknown as React.ClipboardEvent<HTMLTextAreaElement>),
    );

    rerender(true);
    act(() => {
      lifecycle?.onError?.('any-file');
    });
    expect(mockInsertTextAtCursor).not.toHaveBeenCalled();
  });
});

describe('useTextarea — colar do Word (imagem de fallback + texto)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockResolvePastedTextFile.mockReset();
    mockResolvePastedTextFile.mockImplementation(() => undefined);
    mockGetUploadOptions.mockReturnValue([EToolResources.context]);
  });

  const createWordPasteEvent = (html: string, plain: string) => ({
    clipboardData: {
      files: [new File(['fake'], 'clipboard_image.png', { type: 'image/png' })],
      getData: jest.fn((type: string) => (type === 'text/html' ? html : plain)),
    },
    preventDefault: jest.fn(),
  });

  it('prioriza o TEXTO quando o Office anexa a imagem de fallback', () => {
    const { result, textArea } = renderTextareaHook();
    const event = createWordPasteEvent(
      '<p>Texto com <b>negrito</b>.</p>',
      'Texto com negrito.',
    );

    act(() =>
      result.current.handlePaste(event as unknown as React.ClipboardEvent<HTMLTextAreaElement>),
    );

    expect(event.preventDefault).toHaveBeenCalled();
    expect(textArea.value).toContain('**negrito**');
    expect(mockRouteFiles).not.toHaveBeenCalled();
  });

  it('imagem SEM texto nenhum: anexa (screenshot real)', async () => {
    mockRouteFiles.mockResolvedValueOnce(true);
    const { result } = renderTextareaHook();
    const event = {
      clipboardData: {
        files: [new File(['fake'], 'clipboard_image.png', { type: 'image/png' })],
        getData: jest.fn(() => ''),
      },
      preventDefault: jest.fn(),
    };

    act(() =>
      result.current.handlePaste(event as unknown as React.ClipboardEvent<HTMLTextAreaElement>),
    );

    await waitFor(
      () =>
        expect(mockRouteFiles).toHaveBeenCalledTimes(1));
    expect(event.preventDefault).not.toHaveBeenCalled();
  });
});
