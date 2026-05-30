import { startTransition } from 'react';
import { ChevronRight } from 'lucide-react';
import { TooltipAnchor, Button } from '@librechat/client';
import { FAVICON_96 } from '~/utils/logoPath';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/** Element ID for the close sidebar button - used for focus management */
export const CLOSE_SIDEBAR_ID = 'close-sidebar-button';
/** Element ID for the open sidebar button - used for focus management */
export const OPEN_SIDEBAR_ID = 'open-sidebar-button';

export default function OpenSidebar({
  setNavVisible,
  className,
}: {
  setNavVisible: React.Dispatch<React.SetStateAction<boolean>>;
  className?: string;
}) {
  const localize = useLocalize();

  const handleClick = () => {
    // Use startTransition to mark this as a non-urgent update
    // This prevents blocking the main thread during the cascade of re-renders
    startTransition(() => {
      setNavVisible((prev) => {
        localStorage.setItem('navVisible', JSON.stringify(!prev));
        return !prev;
      });
    });
    // Delay focus until after the sidebar animation completes (200ms)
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
