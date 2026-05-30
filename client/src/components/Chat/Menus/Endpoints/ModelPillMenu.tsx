import * as Ariakit from '@ariakit/react';
import type React from 'react';
import { useState } from 'react';
import { cn } from '~/utils';

interface ModelPillMenuProps {
  trigger: Ariakit.MenuButtonProps['render'];
  values?: Record<string, any>;
  onValuesChange?: (values: Record<string, any>) => void;
  children: React.ReactNode;
}

/**
 * Controlled dropdown for the composer model pill: a plain Ariakit menu that
 * toggles on re-click and closes on any outside interaction. Anchored bottom-end
 * so it opens below the pill, flipping above when there's no room (active chat).
 */
export default function ModelPillMenu({
  trigger,
  values,
  onValuesChange,
  children,
}: ModelPillMenuProps) {
  const [open, setOpen] = useState(false);
  const menuStore = Ariakit.useMenuStore({
    open,
    setOpen,
    focusLoop: true,
    placement: 'bottom-end',
  });

  return (
    <Ariakit.MenuProvider store={menuStore} values={values} setValues={onValuesChange}>
      <Ariakit.MenuButton render={trigger} />
      <Ariakit.Menu
        modal
        flip={true}
        preventBodyScroll={false}
        gutter={4}
        unmountOnHide
        className={cn(
          'animate-popover outline-none! z-40 flex flex-col overflow-auto',
          'rounded-xl border border-border-light bg-presentation p-1 text-sm text-text-primary shadow-lg',
          'max-h-[min(420px,var(--popover-available-height))]',
          'min-w-[240px] max-w-[calc(100vw-2rem)] sm:max-w-[360px]',
        )}
      >
        {children}
      </Ariakit.Menu>
    </Ariakit.MenuProvider>
  );
}
