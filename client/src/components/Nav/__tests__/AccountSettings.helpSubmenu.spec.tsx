import 'test/matchMedia.mock';
import React from 'react';
import userEvent from '@testing-library/user-event';
import type * as AriakitMenu from '@ariakit/react/menu';
import { render, screen } from 'test/layout-test-utils';
import AccountSettings from '../AccountSettings';

const mockMenuProps: AriakitMenu.MenuProps[] = [];

jest.mock('@ariakit/react/menu', () => {
  const actual = jest.requireActual('@ariakit/react/menu');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require('react');
  return {
    ...actual,
    Menu: R.forwardRef((props: AriakitMenu.MenuProps, ref: React.Ref<HTMLDivElement>) => {
      mockMenuProps.push(props);
      return R.createElement(actual.Menu, { ...props, ref });
    }),
  };
});

const rect = (x: number, y: number, width: number, height: number) =>
  ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height }) as DOMRect;

/**
 * At 390 px the account menu leaves 44 px on its right and none on its left, so
 * a Help submenu that could only open beside it went off screen (labschat#407).
 */
describe('AccountSettings Help submenu', () => {
  beforeEach(() => {
    mockMenuProps.length = 0;
  });

  it('falls back to opening over the account menu when neither side has room', async () => {
    render(<AccountSettings />);
    await userEvent.click(screen.getByRole('button', { name: /account settings/i }));

    const help = mockMenuProps.findLast((props) => props['data-testid'] === 'help-submenu');
    expect(help).toMatchObject({
      flip: 'right-start right-end left-start left-end bottom-start bottom-end top-start top-end',
    });
  });

  it("anchors the Help submenu to the account menu's border box", async () => {
    render(<AccountSettings />);
    await userEvent.click(screen.getByRole('button', { name: /account settings/i }));

    const item = await screen.findByRole('menuitem', { name: /^help$/i });
    const accountMenu = item.closest('[role="menu"]') as HTMLElement;
    jest.spyOn(accountMenu, 'getBoundingClientRect').mockReturnValue(rect(29, 400, 305, 360));
    jest.spyOn(item, 'getBoundingClientRect').mockReturnValue(rect(35, 450, 293, 36));

    const help = mockMenuProps.findLast((props) => props['data-testid'] === 'help-submenu');
    expect(help?.getAnchorRect?.(item)).toEqual({ x: 29, y: 450, width: 305, height: 36 });
  });
});
