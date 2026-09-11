import { startTransition } from 'react';
import { ChevronRight } from 'lucide-react';
import { useSetRecoilState } from 'recoil';
import { TooltipAnchor, Button } from '@librechat/client';
import { FAVICON_96 } from '~/utils/logoPath';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import store from '~/store';

export const CLOSE_SIDEBAR_ID = 'close-sidebar-button';
export const OPEN_SIDEBAR_ID = 'open-sidebar-button';

export default function OpenSidebar({ className }: { className?: string }) {
  const localize = useLocalize();
  const setSidebarExpanded = useSetRecoilState(store.sidebarExpanded);

  const handleClick = () => {
    startTransition(() => {
      setSidebarExpanded(true);
    });
    setTimeout(() => {
      document.getElementById(CLOSE_SIDEBAR_ID)?.focus();
    }, 250);
  };

  return (
    <TooltipAnchor
      description={localize('com_nav_open_sidebar')}
      render={
        <Button
          id={OPEN_SIDEBAR_ID}
          size="icon"
          variant="outline"
          data-testid="open-sidebar-button"
          aria-label={localize('com_nav_open_sidebar')}
          aria-expanded={false}
          aria-controls="chat-history-nav"
          className={cn(
            'group rounded-md border-0 bg-transparent duration-0 hover:bg-surface-active focus-visible:bg-surface-active',
            className,
          )}
          onClick={handleClick}
        >
          <img
            src={FAVICON_96}
            alt=""
            aria-hidden="true"
            className="size-8 rounded-md object-cover group-hover:hidden group-focus-visible:hidden"
          />
          <ChevronRight
            aria-hidden="true"
            className="hidden group-hover:block group-focus-visible:block"
          />
        </Button>
      }
    />
  );
}
