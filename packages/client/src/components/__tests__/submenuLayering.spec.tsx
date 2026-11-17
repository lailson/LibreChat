import '@testing-library/jest-dom';
import * as Ariakit from '@ariakit/react';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '@testing-library/react';
import { OGDialog, OGDialogContent, PopoverLayer, usePopoverZIndex } from '../OriginalDialog';
import DropdownPopup from '../DropdownPopup';

/**
 * A DropdownPopup submenu is portaled beside its parent menu. When the parent
 * shared its z-index, a submenu that flipped over the parent at a narrow
 * viewport was drawn above or below it by DOM order alone (labschat#451): each
 * nested menu must sit one popover layer above the menu that opened it.
 */
const layerOf = (menu: HTMLElement) =>
  Number(menu.style.zIndex || menu.parentElement?.style.zIndex);

function AttachMenu() {
  return (
    <DropdownPopup
      menuId="attach-menu"
      isOpen={true}
      setIsOpen={jest.fn()}
      portal={true}
      trigger={<Ariakit.MenuButton aria-label="Attach">+</Ariakit.MenuButton>}
      items={[
        { label: 'Upload', onClick: jest.fn() },
        {
          label: 'SharePoint',
          subItems: [{ label: 'Pick files', onClick: jest.fn() }],
        },
      ]}
    />
  );
}

async function openSubmenu() {
  /* `hidden`: inside a modal dialog Radix marks the portaled menus aria-hidden */
  await userEvent.setup().click(screen.getByRole('menuitem', { name: 'SharePoint', hidden: true }));
  const [parent, submenu] = await waitFor(() => {
    const menus = screen.getAllByRole('menu', { hidden: true });
    expect(menus).toHaveLength(2);
    return menus;
  });
  return { parent, submenu };
}

function ZProbe() {
  return <span data-testid="z">{usePopoverZIndex()}</span>;
}

describe('DropdownPopup submenu layering', () => {
  it('stacks the submenu one layer above its parent outside a dialog', async () => {
    render(<AttachMenu />);
    const { parent, submenu } = await openSubmenu();

    expect(layerOf(parent)).toBe(50);
    expect(layerOf(submenu)).toBe(60);
  });

  it('stacks the submenu one layer above its parent inside a dialog', async () => {
    render(
      <OGDialog open={true}>
        <OGDialogContent>
          <AttachMenu />
        </OGDialogContent>
      </OGDialog>,
    );
    const { parent, submenu } = await openSubmenu();

    expect(layerOf(parent)).toBe(150);
    expect(layerOf(submenu)).toBe(160);
  });
});

describe('usePopoverZIndex', () => {
  it('adds one step per popover layer', () => {
    render(
      <PopoverLayer>
        <PopoverLayer>
          <ZProbe />
        </PopoverLayer>
      </PopoverLayer>,
    );
    expect(screen.getByTestId('z')).toHaveTextContent('70');
  });

  it('starts a fresh popover stack inside a dialog opened from a menu', () => {
    render(
      <PopoverLayer>
        <OGDialog open={true}>
          <OGDialogContent>
            <ZProbe />
          </OGDialogContent>
        </OGDialog>
      </PopoverLayer>,
    );
    expect(screen.getByTestId('z')).toHaveTextContent('150');
  });
});
