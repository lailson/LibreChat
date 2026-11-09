import React, { useRef, useState, useMemo } from 'react';
import { useRecoilState } from 'recoil';
import { AttachmentIcon, SharePointIcon } from '@librechat/client';
import {
  FileSearch,
  ImageUpIcon,
  FileType2Icon,
  FileImageIcon,
  TerminalSquareIcon,
} from 'lucide-react';
import {
  Constants,
  Providers,
  supportsFiles,
  EToolResources,
  EModelEndpoint,
  mergeFileConfig,
  isAgentsEndpoint,
  resolveEndpointType,
  isAssistantsEndpoint,
  getEndpointFileConfig,
  defaultAgentCapabilities,
  bedrockDocumentExtensions,
  isDocumentSupportedProvider,
} from 'librechat-data-provider';
import type { TConversation } from 'librechat-data-provider';
import type { MenuItemProps } from '~/common';
import {
  useAgentToolPermissions,
  useAgentCapabilities,
  useGetAgentsConfig,
  useFileSearchAvailable,
  useFileHandling,
  useLocalize,
} from '~/hooks';
import {
  useGetFileConfig,
  useGetEndpointsQuery,
  useGetAgentByIdQuery,
  useGetStartupConfig,
} from '~/data-provider';
import useSharePointFileHandling from '~/hooks/Files/useSharePointFileHandling';
import { useAgentsMapContext } from '~/Providers';
import { ephemeralAgentByConvoId } from '~/store';

type FileUploadType =
  | 'image'
  | 'document'
  | 'image_document'
  | 'image_document_extended'
  | 'image_document_video_audio';

interface UseFileAttachmentResult {
  available: boolean;
  items: MenuItemProps[];
  inputRef: React.RefObject<HTMLInputElement>;
  handleFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  isSharePointDialogOpen: boolean;
  setIsSharePointDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  handleSharePointFilesSelected: (sharePointFiles: any[]) => Promise<void>;
  isSharePointProcessing: boolean;
  sharePointDownloadProgress: ReturnType<typeof useSharePointFileHandling>['downloadProgress'];
  fileLimit?: number;
}

/**
 * Resolves whether the active conversation supports file uploads and builds the
 * corresponding upload menu items (image/document/OCR/file-search/code/SharePoint).
 * Merges the gating previously in AttachFileChat with the item-building of
 * AttachFileMenu so the unified add menu can present uploads as a section.
 */
export default function useFileAttachment({
  conversation,
  disableInputs,
}: {
  conversation: TConversation | null;
  disableInputs: boolean;
}): UseFileAttachmentResult {
  const localize = useLocalize();
  const inputRef = useRef<HTMLInputElement>(null);
  const agentsMap = useAgentsMapContext();

  const conversationId = conversation?.conversationId ?? Constants.NEW_CONVO;
  const { endpoint } = conversation ?? { endpoint: null };
  const isAgents = useMemo(() => isAgentsEndpoint(endpoint), [endpoint]);
  const isAssistants = useMemo(() => isAssistantsEndpoint(endpoint), [endpoint]);

  const [ephemeralAgent, setEphemeralAgent] = useRecoilState(
    ephemeralAgentByConvoId(conversationId),
  );
  const [toolResource, setToolResource] = useState<EToolResources | undefined>();
  /** Whether the clicked item is what turned its tool on, for a refused upload to restore. */
  const enabledToolRef = useRef(false);
  const { handleFileChange: rawHandleFileChange } = useFileHandling();

  const { handleSharePointFiles, isProcessing, downloadProgress } = useSharePointFileHandling({
    toolResource,
  });
  const [isSharePointDialogOpen, setIsSharePointDialogOpen] = useState(false);

  const { agentsConfig } = useGetAgentsConfig();
  const { data: startupConfig } = useGetStartupConfig();
  const sharePointEnabled = startupConfig?.sharePointFilePickerEnabled;

  const needsAgentFetch = useMemo(() => {
    if (!isAgents || !conversation?.agent_id) {
      return false;
    }
    const agent = agentsMap?.[conversation.agent_id];
    return !agent?.model_parameters;
  }, [isAgents, conversation?.agent_id, agentsMap]);

  const { data: agentData } = useGetAgentByIdQuery(conversation?.agent_id, {
    enabled: needsAgentFetch,
  });

  const useResponsesApi = useMemo(() => {
    if (!isAgents || !conversation?.agent_id || conversation?.useResponsesApi) {
      return conversation?.useResponsesApi;
    }
    const agent = agentData || agentsMap?.[conversation.agent_id];
    return agent?.model_parameters?.useResponsesApi;
  }, [isAgents, conversation?.agent_id, conversation?.useResponsesApi, agentData, agentsMap]);

  const { data: fileConfig = null } = useGetFileConfig({
    select: (data) => mergeFileConfig(data),
  });
  const { data: endpointsConfig } = useGetEndpointsQuery();

  const agentProvider = useMemo(() => {
    if (!isAgents || !conversation?.agent_id) {
      return undefined;
    }
    const agent = agentData || agentsMap?.[conversation.agent_id];
    return agent?.provider;
  }, [isAgents, conversation?.agent_id, agentData, agentsMap]);

  const endpointType = useMemo(
    () => resolveEndpointType(endpointsConfig, endpoint, agentProvider),
    [endpointsConfig, endpoint, agentProvider],
  );

  const fileConfigEndpoint = useMemo(
    () => (isAgents && agentProvider ? agentProvider : endpoint),
    [isAgents, agentProvider, endpoint],
  );
  const endpointFileConfig = useMemo(
    () =>
      getEndpointFileConfig({
        fileConfig,
        endpointType,
        endpoint: fileConfigEndpoint,
      }),
    [fileConfigEndpoint, fileConfig, endpointType],
  );
  const endpointSupportsFiles: boolean = useMemo(
    () => supportsFiles[endpointType ?? endpoint ?? ''] ?? false,
    [endpointType, endpoint],
  );
  const isUploadDisabled = useMemo(
    () => (disableInputs || endpointFileConfig?.disabled) ?? false,
    [disableInputs, endpointFileConfig?.disabled],
  );

  const capabilities = useAgentCapabilities(agentsConfig?.capabilities ?? defaultAgentCapabilities);
  const { fileSearchAllowedByAgent, codeAllowedByAgent, provider } = useAgentToolPermissions(
    conversation?.agent_id,
    ephemeralAgent,
  );
  /** Capability, grant and `interface.chatFileSearch`; only offered once known available. */
  const fileSearchAvailable =
    useFileSearchAvailable(conversation?.agent_id, conversation?.endpoint) === true;

  const handleUploadClick = (fileType?: FileUploadType) => {
    if (!inputRef.current) {
      return;
    }
    inputRef.current.value = '';
    if (fileType === 'image') {
      inputRef.current.accept = 'image/*,.heif,.heic';
    } else if (fileType === 'document') {
      inputRef.current.accept = '.pdf,application/pdf';
    } else if (fileType === 'image_document') {
      inputRef.current.accept = 'image/*,.heif,.heic,.pdf,application/pdf';
    } else if (fileType === 'image_document_extended') {
      inputRef.current.accept = `image/*,.heif,.heic,${bedrockDocumentExtensions}`;
    } else if (fileType === 'image_document_video_audio') {
      inputRef.current.accept = 'image/*,.heif,.heic,.pdf,application/pdf,video/*,audio/*';
    } else {
      inputRef.current.accept = '';
    }
    inputRef.current.click();
    inputRef.current.accept = '';
  };

  const mode = useMemo<'none' | 'simple' | 'menu'>(() => {
    if (isAssistants && endpointSupportsFiles && !isUploadDisabled) {
      return 'simple';
    }
    if ((isAgents || endpointSupportsFiles) && !isUploadDisabled) {
      return 'menu';
    }
    return 'none';
  }, [isAssistants, isAgents, endpointSupportsFiles, isUploadDisabled]);

  const items = useMemo<MenuItemProps[]>(() => {
    if (mode === 'none') {
      return [];
    }

    if (mode === 'simple') {
      return [
        {
          label: localize('com_sidepanel_attach_files'),
          onClick: () => {
            setToolResource(undefined);
            handleUploadClick();
          },
          icon: <AttachmentIcon className="icon-md" />,
        },
      ];
    }

    const createMenuItems = (onAction: (fileType?: FileUploadType) => void) => {
      const menuItems: MenuItemProps[] = [];

      let currentProvider = provider || endpoint;
      if (currentProvider?.toLowerCase() === Providers.OPENROUTER) {
        currentProvider = Providers.OPENROUTER;
      }

      const isAzureWithResponsesApi =
        currentProvider === EModelEndpoint.azureOpenAI && useResponsesApi;

      if (
        isDocumentSupportedProvider(endpointType) ||
        isDocumentSupportedProvider(currentProvider) ||
        isAzureWithResponsesApi
      ) {
        menuItems.push({
          label: localize('com_ui_upload_provider'),
          onClick: () => {
            setToolResource(undefined);
            let fileType: Exclude<FileUploadType, 'image' | 'document'> = 'image_document';
            if (currentProvider === Providers.GOOGLE || currentProvider === Providers.OPENROUTER) {
              fileType = 'image_document_video_audio';
            } else if (
              currentProvider === Providers.BEDROCK ||
              endpointType === EModelEndpoint.bedrock
            ) {
              fileType = 'image_document_extended';
            }
            onAction(fileType);
          },
          icon: <FileImageIcon className="icon-md" />,
        });
      } else {
        menuItems.push({
          label: localize('com_ui_upload_image_input'),
          onClick: () => {
            setToolResource(undefined);
            onAction('image');
          },
          icon: <ImageUpIcon className="icon-md" />,
        });
      }

      if (capabilities.contextEnabled) {
        menuItems.push({
          label: localize('com_ui_upload_ocr_text'),
          onClick: () => {
            setToolResource(EToolResources.context);
            onAction();
          },
          icon: <FileType2Icon className="icon-md" />,
        });
      }

      if (capabilities.fileSearchEnabled && fileSearchAllowedByAgent && fileSearchAvailable) {
        menuItems.push({
          label: localize('com_ui_upload_file_search'),
          onClick: () => {
            setToolResource(EToolResources.file_search);
            enabledToolRef.current = ephemeralAgent?.[EToolResources.file_search] !== true;
            setEphemeralAgent((prev) => ({
              ...prev,
              [EToolResources.file_search]: true,
            }));
            onAction();
          },
          icon: <FileSearch className="icon-md" />,
        });
      }

      if (capabilities.codeEnabled && codeAllowedByAgent) {
        menuItems.push({
          label: localize('com_ui_upload_code_files'),
          onClick: () => {
            setToolResource(EToolResources.execute_code);
            enabledToolRef.current = ephemeralAgent?.[EToolResources.execute_code] !== true;
            setEphemeralAgent((prev) => ({
              ...prev,
              [EToolResources.execute_code]: true,
            }));
            onAction();
          },
          icon: <TerminalSquareIcon className="icon-md" />,
        });
      }

      return menuItems;
    };

    const localItems = createMenuItems(handleUploadClick);

    if (sharePointEnabled) {
      const sharePointItems = createMenuItems(() => {
        setIsSharePointDialogOpen(true);
      });
      localItems.push({
        label: localize('com_files_upload_sharepoint'),
        onClick: () => {},
        icon: <SharePointIcon className="icon-md" />,
        subItems: sharePointItems,
      });
    }

    return localItems;
  }, [
    mode,
    localize,
    endpoint,
    provider,
    endpointType,
    capabilities,
    useResponsesApi,
    sharePointEnabled,
    codeAllowedByAgent,
    fileSearchAllowedByAgent,
    fileSearchAvailable,
    ephemeralAgent,
    setEphemeralAgent,
  ]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    rawHandleFileChange(
      e,
      toolResource,
      enabledToolRef.current ? { enabledToolToggle: true } : undefined,
    );
    enabledToolRef.current = false;
  };

  const handleSharePointFilesSelected = async (sharePointFiles: any[]) => {
    try {
      await handleSharePointFiles(sharePointFiles);
      setIsSharePointDialogOpen(false);
    } catch (error) {
      console.error('SharePoint file processing error:', error);
    }
  };

  return {
    available: mode !== 'none',
    items,
    inputRef,
    handleFileChange,
    isSharePointDialogOpen,
    setIsSharePointDialogOpen,
    handleSharePointFilesSelected,
    isSharePointProcessing: isProcessing,
    sharePointDownloadProgress: downloadProgress,
    fileLimit: endpointFileConfig?.fileLimit,
  };
}
