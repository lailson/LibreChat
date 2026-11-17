import { getSubmenuAnchorRect } from '../Submenu';

const rect = (x: number, y: number, width: number, height: number) =>
  ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height }) as DOMRect;

describe('getSubmenuAnchorRect', () => {
  it("spans the parent menu's border box horizontally and the item vertically", () => {
    const menu = document.createElement('div');
    const item = document.createElement('button');
    jest.spyOn(menu, 'getBoundingClientRect').mockReturnValue(rect(60, 530, 226, 166));
    jest.spyOn(item, 'getBoundingClientRect').mockReturnValue(rect(69, 647, 208, 40));

    expect(getSubmenuAnchorRect(item, menu)).toEqual({ x: 60, y: 647, width: 226, height: 40 });
  });

  it('falls back to the item itself outside a menu', () => {
    expect(getSubmenuAnchorRect(document.createElement('button'), null)).toBeNull();
    expect(getSubmenuAnchorRect(null, document.createElement('div'))).toBeNull();
  });
});
