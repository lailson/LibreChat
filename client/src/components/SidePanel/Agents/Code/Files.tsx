import { memo, useMemo, useRef, useState } from 'react';
import { useFormContext } from 'react-hook-form';
import { EToolResources, EModelEndpoint, AgentCapabilities } from 'librechat-data-provider';
import type { UploadLifecycleCallbacks } from '~/hooks/Files/useFileHandling';
import type { ExtendedFile, AgentForm } from '~/common';
import { useFileHandlingNoChatContext } from '~/hooks/Files/useFileHandling';
import { useAgentFileConfig, useLocalize, useLazyEffect } from '~/hooks';
import DropzoneContent, { dropzoneClassName } from '../UploadDropzone';
import FileRow from '~/components/Chat/Input/Files/FileRow';
import { isEphemeralAgent } from '~/common';

const tool_resource = EToolResources.execute_code;

function Files({
  agent_id,
  files: _files,
}: {
  agent_id: string;
  files?: [string, ExtendedFile][];
}) {
  const localize = useLocalize();
  const { setValue, getValues } = useFormContext<AgentForm>();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Map<string, ExtendedFile>>(new Map());
  const fileHandlingState = useMemo(() => ({ files, setFiles, conversation: null }), [files]);
  const { endpointFileConfig, providerValue, endpointType } = useAgentFileConfig();
  const endpointOverride = providerValue || EModelEndpoint.agents;
  /* Code execution turns on when the server accepts a file: a selection the client refuses
   * never dispatches, and one the server refuses never succeeds, so neither leaves the agent
   * with code execution on for nothing. */
  const uploadLifecycle = useMemo<UploadLifecycleCallbacks>(
    () => ({
      onSuccess: () => {
        /* The builder's form is shared across agents: an upload that finishes after the user
         * switched to another agent belongs to the agent it started on, not the one on screen. */
        if (getValues('id') !== agent_id) {
          return;
        }
        setValue(AgentCapabilities.execute_code, true, { shouldDirty: true });
      },
    }),
    [agent_id, getValues, setValue],
  );
  const { abortUpload, handleFileChange } = useFileHandlingNoChatContext(
    {
      fileSetter: setFiles,
      additionalMetadata: { agent_id, tool_resource },
      endpointOverride,
      endpointTypeOverride: endpointType,
    },
    fileHandlingState,
  );

  useLazyEffect(
    () => {
      if (_files) {
        setFiles(new Map(_files));
      }
    },
    [_files],
    750,
  );

  const isUploadDisabled = endpointFileConfig?.disabled ?? false;
  const uploadDisabled = isEphemeralAgent(agent_id);

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    try {
      await handleFileChange(event, undefined, uploadLifecycle);
    } catch (error) {
      console.error('Code environment upload error:', error);
    }
  };

  if (isUploadDisabled) {
    return null;
  }

  const handleButtonClick = () => {
    // necessary to reset the input
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    fileInputRef.current?.click();
  };

  return (
    <div className="mb-2 w-full">
      <div className="flex flex-col gap-3">
        <div className="rounded-lg text-xs text-text-secondary">
          {localize('com_agents_run_code_files')}
        </div>
        <FileRow
          files={files}
          setFiles={setFiles}
          agent_id={agent_id}
          abortUpload={abortUpload}
          tool_resource={tool_resource}
          Wrapper={({ children }) => <div className="flex flex-wrap gap-2">{children}</div>}
        />
        <div>
          <button
            type="button"
            disabled={uploadDisabled}
            className={dropzoneClassName}
            onClick={handleButtonClick}
          >
            <DropzoneContent
              label={localize('com_ui_upload_code_environment')}
              hint={localize('com_ui_upload_files_hint')}
            />
          </button>
          <input
            multiple={true}
            type="file"
            style={{ display: 'none' }}
            tabIndex={-1}
            ref={fileInputRef}
            disabled={uploadDisabled}
            onChange={handleFileUpload}
          />
        </div>
      </div>
    </div>
  );
}

const MemoizedFiles = memo(Files);
MemoizedFiles.displayName = 'Files';

export default MemoizedFiles;
