import { startTransition } from 'react';
import { Settings2, X } from 'lucide-react';
import { useRecoilState } from 'recoil';
import { TooltipAnchor, Button } from '@librechat/client';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import store from '~/store';

/** Element ID for the control panel toggle button - used for focus management */
export const TOGGLE_PANEL_ID = 'toggle-control-panel-button';

export default function TogglePanel({ className }: { className?: string }) {
  const localize = useLocalize();
  const [open, setOpen] = useRecoilState(store.sidePanelOpen);

  const handleClick = () => {
    startTransition(() => {
      setOpen((prev) => !prev);
    });
  };

  const label = localize(open ? 'com_ui_close_var' : 'com_ui_open_var', {
    0: localize('com_nav_control_panel'),
  });

  return (
    <TooltipAnchor
      side="bottom"
      description={label}
      render={
        <Button
          id={TOGGLE_PANEL_ID}
          size="icon"
          variant="outline"
          data-testid="toggle-panel-button"
          aria-label={label}
          aria-expanded={open}
          aria-controls="controls-nav"
          className={cn(
            'rounded-md border-0 bg-surface-tertiary duration-0 hover:bg-surface-active',
            className,
          )}
          onClick={handleClick}
        >
          {open ? <X aria-hidden="true" /> : <Settings2 aria-hidden="true" />}
        </Button>
      }
    />
  );
}
