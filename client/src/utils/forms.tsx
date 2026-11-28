import { EarthIcon } from 'lucide-react';
import {
  FileSources,
  alternateName,
  EModelEndpoint,
  EToolResources,
  defaultAgentFormValues,
} from 'librechat-data-provider';
import type { Agent, TFile, StatefulCodeEnvironment } from 'librechat-data-provider';
import type { DropdownValueSetter, TAgentOption, ExtendedFile } from '~/common';

/**
 * Creates a Dropdown value setter that always passes a string value,
 * for when options (object with label/value fields) are used for the
 * available values, and a string value is expected when selected.
 *
 * Only necessary when the available values are objects with label/value fields
 * and the selected value is expected to be a string.
 **/
export const createDropdownSetter = (setValue: (value: string) => void): DropdownValueSetter => {
  return (value) => {
    if (!value) {
      setValue('');
      return;
    }

    if (typeof value === 'string') {
      setValue(value);
      return;
    }

    if (value.value) {
      setValue(value.value + '');
    }
  };
};

/**
 * Creates an Option object for a provider dropdown.
 **/
export const createProviderOption = (provider: string) => ({
  label: (alternateName[provider] as string | undefined) ?? provider,
  value: provider,
});

/** Gets default agent form values. */
export const getDefaultAgentFormValues = (
  statefulCodeEnvironment: StatefulCodeEnvironment = 'user',
) => ({
  ...defaultAgentFormValues,
  stateful_code_environment: statefulCodeEnvironment,
  avatar_file: null,
  avatar_preview: '',
  avatar_action: null,
});

/**
 * The builder's entry for one attached file id. A file the map does not hold keeps its id and
 * an empty name: callers resolve or label it, since an empty name renders as a bare type label
 * that looks like a real file.
 */
export const buildAgentFileEntry = ({
  file_id,
  file,
  tool_resource,
}: {
  file_id: string;
  file?: TFile;
  tool_resource: EToolResources;
}): ExtendedFile => {
  const source =
    tool_resource === EToolResources.file_search
      ? FileSources.vectordb
      : (file?.source ?? FileSources.local);

  if (!file) {
    return {
      file_id,
      type: '',
      filename: '',
      size: 1,
      progress: 1,
      filepath: EModelEndpoint.agents,
      source,
    };
  }
  return {
    file_id: file.file_id,
    type: file.type,
    filepath: file.filepath,
    filename: file.filename,
    width: file.width,
    height: file.height,
    size: file.bytes,
    preview: file.filepath,
    metadata: file.metadata,
    progress: 1,
    source,
  };
};

export const processAgentOption = ({
  agent: _agent,
  fileMap,
}: {
  agent?: Agent;
  fileMap?: Record<string, TFile | undefined>;
}): TAgentOption => {
  const isGlobal = _agent?.isPublic ?? false;

  /** Legacy `ocr` ids are read as context files. Copied rather than pushed into the agent's own
   *  array, which is the query cache's: pushing grew it by the ocr ids on every call. */
  const context_files = [
    ...(_agent?.tool_resources?.context?.file_ids ?? []),
    ...(_agent?.tool_resources?.ocr?.file_ids ?? []),
  ];

  const agent: TAgentOption = {
    ...(_agent ?? ({} as Agent)),
    label: _agent?.name ?? '',
    value: _agent?.id ?? '',
    icon: isGlobal ? <EarthIcon className="icon-md text-status-success" /> : null,
    context_files: context_files.length > 0 ? ([] as Array<[string, ExtendedFile]>) : undefined,
    knowledge_files: _agent?.tool_resources?.file_search?.file_ids
      ? ([] as Array<[string, ExtendedFile]>)
      : undefined,
    code_files: _agent?.tool_resources?.execute_code?.file_ids
      ? ([] as Array<[string, ExtendedFile]>)
      : undefined,
  };

  if (!fileMap) {
    return agent;
  }

  const handleFile = ({
    file_id,
    tool_resource,
    list,
  }: {
    file_id: string;
    tool_resource: EToolResources;
    list?: Array<[string, ExtendedFile]>;
  }) => {
    list?.push([file_id, buildAgentFileEntry({ file_id, file: fileMap[file_id], tool_resource })]);
  };

  if (agent.context_files && context_files.length > 0) {
    context_files.forEach((file_id) =>
      handleFile({
        file_id,
        list: agent.context_files,
        tool_resource: EToolResources.context,
      }),
    );
  }

  if (agent.knowledge_files && _agent?.tool_resources?.file_search?.file_ids) {
    _agent.tool_resources.file_search.file_ids.forEach((file_id) =>
      handleFile({
        file_id,
        list: agent.knowledge_files,
        tool_resource: EToolResources.file_search,
      }),
    );
  }

  if (agent.code_files && _agent?.tool_resources?.execute_code?.file_ids) {
    _agent.tool_resources.execute_code.file_ids.forEach((file_id) =>
      handleFile({ file_id, list: agent.code_files, tool_resource: EToolResources.execute_code }),
    );
  }

  return agent;
};
