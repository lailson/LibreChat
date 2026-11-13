/**
 * Anchors a submenu to the parent menu's border box horizontally and to the
 * item vertically, so the gutter and the bottom/top fallbacks are measured from
 * the menu's edge rather than from an item inset by the menu's padding. Outside
 * a menu there is no padding to clear, and the item itself is the anchor.
 */
export function getSubmenuAnchorRect(anchor: HTMLElement | null, menu?: HTMLElement | null) {
  if (!anchor || !menu) {
    return null;
  }
  const item = anchor.getBoundingClientRect();
  const edges = menu.getBoundingClientRect();
  return { x: edges.x, y: item.y, width: edges.width, height: item.height };
}
