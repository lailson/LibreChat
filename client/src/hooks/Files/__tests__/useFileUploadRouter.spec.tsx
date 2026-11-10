import React from 'react';
import { RecoilRoot } from 'recoil';
import { act, renderHook } from '@testing-library/react';
import { Constants, EToolResources } from 'librechat-data-provider';
import useFileUploadRouter from '../useFileUploadRouter';
import { ephemeralAgentByConvoId } from '~/store';

const mockHandleFiles = jest.fn(async () => true);

jest.mock('../useFileHandling', () => ({
  __esModule: true,
  default: () => ({ handleFiles: mockHandleFiles }),
}));

jest.mock('~/Providers/ChatContext', () => ({
  useChatContext: () => ({ conversation: null }),
}));

const renderRouter = (agent?: Record<string, boolean>) =>
  renderHook(() => useFileUploadRouter(), {
    wrapper: ({ children }: React.PropsWithChildren) => (
      <RecoilRoot
        initializeState={({ set }) => {
          if (agent != null) {
            set(ephemeralAgentByConvoId(Constants.NEW_CONVO), agent);
          }
        }}
      >
        {children}
      </RecoilRoot>
    ),
  }).result;

describe('useFileUploadRouter', () => {
  const files = [new File(['x'], 'run.py', { type: 'text/x-python' })];

  beforeEach(() => mockHandleFiles.mockClear());

  it('claims the toggle it turned on', async () => {
    const result = renderRouter();
    await act(async () => {
      await result.current(files, EToolResources.execute_code);
    });
    expect(mockHandleFiles).toHaveBeenCalledWith(files, EToolResources.execute_code, {
      enabledToolToggle: true,
    });
  });

  it('leaves a toggle that was already on unclaimed', async () => {
    const lifecycle = { fileId: 'file-1' };
    const result = renderRouter({ [EToolResources.execute_code]: true });
    await act(async () => {
      await result.current(files, EToolResources.execute_code, lifecycle);
    });
    expect(mockHandleFiles).toHaveBeenCalledWith(files, EToolResources.execute_code, lifecycle);
  });

  it('reads the toggle at call time, so a second call before a render does not claim it', async () => {
    const result = renderRouter();
    const route = result.current;
    await act(async () => {
      await route(files, EToolResources.execute_code);
      await route(files, EToolResources.execute_code);
    });
    expect(mockHandleFiles).toHaveBeenNthCalledWith(1, files, EToolResources.execute_code, {
      enabledToolToggle: true,
    });
    expect(mockHandleFiles).toHaveBeenNthCalledWith(
      2,
      files,
      EToolResources.execute_code,
      undefined,
    );
  });

  it('does not claim file search, which it never turns on', async () => {
    const result = renderRouter();
    await act(async () => {
      await result.current(files, EToolResources.file_search);
    });
    expect(mockHandleFiles).toHaveBeenCalledWith(files, EToolResources.file_search, undefined);
  });
});
