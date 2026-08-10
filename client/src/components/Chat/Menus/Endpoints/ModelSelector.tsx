import React, { useMemo } from 'react';
import { ChevronDown } from 'lucide-react';
import { TooltipAnchor } from '@librechat/client';
import { getConfigDefaults } from 'librechat-data-provider';
import type { ModelSelectorProps, ModelSelectorVariant } from '~/common';
import {
  renderModelSpecs,
  renderEndpoints,
  renderSearchResults,
  renderCustomGroups,
} from './components';
import { ModelSelectorProvider, useModelSelectorContext } from './ModelSelectorContext';
import { ModelSelectorChatProvider } from './ModelSelectorChatContext';
import { getSelectedIcon, getDisplayValue } from './utils';
import { CustomMenu as Menu } from './CustomMenu';
import ModelPillMenu from './ModelPillMenu';
import DialogManager from './DialogManager';
import { useLocalize } from '~/hooks';

const defaultInterface = getConfigDefaults().interface;

function ModelSelectorContent({ variant = 'default' }: { variant?: ModelSelectorVariant }) {
  const localize = useLocalize();
  const isPill = variant === 'pill';

  const {
    // LibreChat
    agentsMap,
    modelSpecs,
    mappedEndpoints,
    endpointsConfig,
    // State
    searchValue,
    searchResults,
    selectedValues,
    // Functions
    setSearchValue,
    setSelectedValues,
    // Dialog
    keyDialogOpen,
    onOpenChange,
    keyDialogEndpoint,
  } = useModelSelectorContext();

  const selectedIcon = useMemo(
    () =>
      getSelectedIcon({
        mappedEndpoints: mappedEndpoints ?? [],
        selectedValues,
        modelSpecs,
        endpointsConfig,
      }),
    [mappedEndpoints, selectedValues, modelSpecs, endpointsConfig],
  );
  const selectedDisplayValue = useMemo(
    () =>
      getDisplayValue({
        localize,
        agentsMap,
        modelSpecs,
        selectedValues,
        mappedEndpoints,
      }),
    [localize, agentsMap, modelSpecs, selectedValues, mappedEndpoints],
  );

  const triggerIcon = selectedIcon && React.isValidElement(selectedIcon) && (
    <div className="flex flex-shrink-0 items-center justify-center overflow-hidden">
      {selectedIcon}
    </div>
  );

  const trigger = isPill ? (
    <TooltipAnchor
      aria-label={localize('com_ui_select_model')}
      description={localize('com_ui_select_model')}
      render={
        <button
          className="flex h-8 max-w-[45vw] items-center justify-start gap-1.5 rounded-full border border-border-light bg-surface-secondary px-2.5 text-xs font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary sm:max-w-[16rem]"
          aria-label={localize('com_ui_select_model')}
        >
          {triggerIcon}
          <span className="truncate">{selectedDisplayValue}</span>
          <ChevronDown className="h-3.5 w-3.5 flex-shrink-0 opacity-70" aria-hidden="true" />
        </button>
      }
    />
  ) : (
    <TooltipAnchor
      aria-label={localize('com_ui_select_model')}
      description={localize('com_ui_select_model')}
      render={
        <button
          className="my-1 flex h-10 w-full max-w-[70vw] items-center justify-start gap-2 rounded-md border-0 bg-surface-tertiary px-2 py-2 text-sm font-medium text-text-primary hover:bg-surface-active"
          aria-label={localize('com_ui_select_model')}
        >
          {triggerIcon}
          <span className="flex-grow truncate text-left">{selectedDisplayValue}</span>
        </button>
      }
    />
  );

  const handleValuesChange = (values: Record<string, any>) => {
    setSelectedValues({
      endpoint: values.endpoint || '',
      model: values.model || '',
      modelSpec: values.modelSpec || '',
    });
  };

  const menuChildren = searchResults ? (
    renderSearchResults(searchResults, localize, searchValue)
  ) : (
    <>
      {/* Render ungrouped modelSpecs (no group field) */}
      {renderModelSpecs(
        modelSpecs?.filter((spec) => !spec.group) || [],
        selectedValues.modelSpec || '',
      )}
      {/* Render endpoints (will include grouped specs matching endpoint names) */}
      {renderEndpoints(mappedEndpoints ?? [])}
      {/* Render custom groups (specs with group field not matching any endpoint) */}
      {renderCustomGroups(modelSpecs || [], mappedEndpoints ?? [])}
    </>
  );

  return (
    <div
      className={
        isPill ? 'relative flex' : 'relative flex w-full max-w-md flex-col items-center gap-2'
      }
    >
      {isPill ? (
        <ModelPillMenu
          trigger={trigger}
          values={selectedValues}
          onValuesChange={handleValuesChange}
        >
          {menuChildren}
        </ModelPillMenu>
      ) : (
        <Menu
          values={selectedValues}
          onValuesChange={handleValuesChange}
          onSearch={(value) => setSearchValue(value)}
          combobox={<input id="model-search" placeholder=" " />}
          comboboxLabel={localize('com_endpoint_search_models')}
          trigger={trigger}
        >
          {menuChildren}
        </Menu>
      )}
      <DialogManager
        keyDialogOpen={keyDialogOpen}
        onOpenChange={onOpenChange}
        endpointsConfig={endpointsConfig || {}}
        keyDialogEndpoint={keyDialogEndpoint || undefined}
      />
    </div>
  );
}

export default function ModelSelector({ startupConfig, variant = 'default' }: ModelSelectorProps) {
  const interfaceConfig = startupConfig?.interface ?? defaultInterface;
  const modelSpecs = startupConfig?.modelSpecs?.list ?? [];

  // Hide the selector when modelSelect is false and there are no model specs to show
  if (interfaceConfig.modelSelect === false && modelSpecs.length === 0) {
    return null;
  }

  return (
    <ModelSelectorChatProvider>
      <ModelSelectorProvider startupConfig={startupConfig}>
        <ModelSelectorContent variant={variant} />
      </ModelSelectorProvider>
    </ModelSelectorChatProvider>
  );
}
