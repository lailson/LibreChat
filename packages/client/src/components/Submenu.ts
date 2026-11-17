/**
 * Placements a submenu tries in order: beside the item (right, then left, each
 * aligned to the item's top and then its bottom, so an item near the viewport's
 * bottom edge still opens beside the menu) and, when neither side has room — a
 * phone-width viewport — below or above the item, over the parent menu. Landing over the parent is only safe because a submenu
 * stacks one popover layer above it (see `PopoverLayer`).
 */
export const SUBMENU_FLIP =
  'right-start right-end left-start left-end bottom-start bottom-end top-start top-end';

/**
 * Anchors a submenu to the parent menu's border box horizontally and to the
 * item vertically, so the gutter and the bottom/top fallbacks are measured from
 * the menu's edge rather than from an item inset by the menu's padding. Outside
 * a menu there is no padding to clear, and the item itself is the anchor.
 */
export function getSubmenuAnchorRect(
  anchor: HTMLElement | null,
  menu?: HTMLElement | null,
): { x: number; y: number; width: number; height: number } | null {
  if (!anchor || !menu) {
    return null;
  }
  const item = anchor.getBoundingClientRect();
  const edges = menu.getBoundingClientRect();
  return { x: edges.x, y: item.y, width: edges.width, height: item.height };
}
