import { useMemo } from 'react';
import { atom, useAtom } from 'jotai';
import * as Ariakit from '@ariakit/react';
import type { MCPOptions } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export type DataScope = NonNullable<MCPOptions['dataScope']>;
export type ScopeFilter = DataScope | 'all' | 'unclassified';

const labels = {
  all: 'com_ui_all',
  group: 'com_ui_mcp_scope_group',
  individual: 'com_ui_mcp_scope_individual',
  unclassified: 'com_ui_mcp_scope_unclassified',
} as const;
const filters = ['all', 'group', 'individual', 'unclassified'] as const;

export function matchesScope(scope: MCPOptions['dataScope'], filter: ScopeFilter) {
  return filter === 'all' || (scope ?? 'unclassified') === filter;
}

export function scopeLabelKey(scope: MCPOptions['dataScope']) {
  return labels[scope ?? 'unclassified'];
}

export function useScopeFilter() {
  const filterAtom = useMemo(() => atom<ScopeFilter>('all'), []);
  return useAtom(filterAtom);
}

export function ScopeBadge({ scope }: { scope: MCPOptions['dataScope'] }) {
  const localize = useLocalize();
  return (
    <span className="shrink-0 whitespace-nowrap rounded border border-border-light px-1.5 text-xs text-text-secondary">
      {localize(scopeLabelKey(scope))}
    </span>
  );
}

export function ScopeMenuFilter({
  value,
  onChange,
}: {
  value: ScopeFilter;
  onChange: (value: ScopeFilter) => void;
}) {
  const localize = useLocalize();
  return (
    <div
      role="group"
      aria-label={localize('com_ui_mcp_scope_filter')}
      className="mb-1 flex flex-wrap gap-1 border-b border-border-light pb-1"
    >
      {filters.map((scope) => (
        <Ariakit.MenuItemRadio
          key={scope}
          name="mcp-data-scope"
          value={scope}
          checked={value === scope}
          hideOnClick={false}
          onClick={() => onChange(scope)}
          className={cn(
            'rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-surface-hover',
            value === scope && 'bg-surface-active-alt text-text-primary',
          )}
        >
          {localize(labels[scope])}
        </Ariakit.MenuItemRadio>
      ))}
    </div>
  );
}

export function ScopeSelect({
  value,
  onChange,
}: {
  value: ScopeFilter;
  onChange: (value: ScopeFilter) => void;
}) {
  const localize = useLocalize();
  return (
    <select
      aria-label={localize('com_ui_mcp_scope_filter')}
      value={value}
      onChange={(event) => {
        const scope = filters.find((item) => item === event.target.value);
        if (scope) onChange(scope);
      }}
      className="w-full rounded-lg border border-border-light bg-surface-primary p-2 text-sm text-text-primary"
    >
      {filters.map((scope) => (
        <option key={scope} value={scope}>
          {localize(labels[scope])}
        </option>
      ))}
    </select>
  );
}
