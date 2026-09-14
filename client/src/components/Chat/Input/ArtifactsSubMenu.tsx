import * as Ariakit from '@ariakit/react';
import { PinIcon } from '@librechat/client';
import { ToolCase } from 'lucide-react';
import React from 'react';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

interface ArtifactsSubMenuProps extends React.HTMLAttributes<HTMLDivElement> {
  isArtifactsPinned: boolean;
  setIsArtifactsPinned: (value: boolean) => void;
  handleArtifactsToggle: () => void;
  // Extras do ToolsDropdown 0.8.7: chegam, não são usados pelo pin do fork
  artifactsMode?: string;
  handleShadcnToggle?: () => void;
  handleCustomToggle?: () => void;
}

const ArtifactsSubMenu = React.forwardRef<HTMLDivElement, ArtifactsSubMenuProps>(
  (
    { isArtifactsPinned, setIsArtifactsPinned, handleArtifactsToggle, className, ...props },
    ref,
  ) => {
    const localize = useLocalize();

    return (
      <div ref={ref}>
        <Ariakit.MenuItem
          {...props}
          hideOnClick={false}
          onClick={(e: React.MouseEvent<HTMLDivElement>) => {
            e.stopPropagation();
            handleArtifactsToggle();
          }}
          className={cn(className, 'justify-between')}
        >
          <div className="flex items-center gap-2">
            <ToolCase className="icon-md" aria-hidden="true" />
            <span>{localize('com_ui_artifacts')}</span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsArtifactsPinned(!isArtifactsPinned);
            }}
            className={cn(
              'rounded p-1 transition-all duration-200',
              'hover:bg-surface-tertiary hover:shadow-sm',
              !isArtifactsPinned && 'text-text-secondary hover:text-text-primary',
            )}
            aria-label={isArtifactsPinned ? 'Unpin' : 'Pin'}
          >
            <div className="h-4 w-4">
              <PinIcon unpin={isArtifactsPinned} />
            </div>
          </button>
        </Ariakit.MenuItem>
      </div>
    );
  },
);

ArtifactsSubMenu.displayName = 'ArtifactsSubMenu';

export default React.memo(ArtifactsSubMenu);
