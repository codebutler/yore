// menu.ts — how a program opens a menu: a `Menu` tree (toolkit.ts) popped
// up at a point (a right-click) or under an anchor (a dropdown). The engine
// that draws it — submenus, the safe-zone triangle, keyboard navigation and
// typeahead, viewport clamping — is private (internal/menu-engine.ts); its
// rows are an internal format no program builds.
//
// A Menu is live: bind its items' state, or fill it from `onOpen`, and an
// open menu shows the change.

import { Menu } from "./internal/menu-tree.ts";
import type { Widget } from "./internal/widgets/widget.ts";
import type { Bounds, Placement, ZBand } from "./internal/floating-layer.ts";
import type { UiEnvironment } from "../platform/ui-environment.ts";
import {
  closeAllMenus as closeAll,
  openMenu as openRows,
  type MenuHandle,
} from "./internal/menu-engine.ts";

/** A row label shown as written: its `&`s are not access keys (a file's
 *  name in a Recents menu). */
export { literalCaption } from "./internal/mnemonic.ts";
export type { MenuHandle };
export { onMenuItemHover } from "./internal/menu-engine.ts";

/** Where a menu opens and what happens when it closes. */
export interface MenuOpenOpts {
  /** The menu to show (its items; the menu itself is not a row). */
  readonly menu: Menu;
  /** A context menu's anchor — a viewport point. */
  readonly x?: number;
  readonly y?: number;
  /** A dropdown's anchor — a rect (the button it hangs from). */
  readonly anchor?: Bounds;
  readonly placement?: Placement;
  /** Be at least as wide as the anchor. */
  readonly matchWidth?: boolean;
  readonly band?: ZBand;
  /** Extra px between the menu's near edge and the point (the taskbar's
   *  flip-up menu keeps clear of the cursor). */
  readonly cursorGap?: number;
  /** The widget it opens from. A menu opened inside a system question needs it
   *  to show over that question. */
  readonly opener?: Widget;
  readonly onClose?: () => void;
}

/** A menu whose items `build` makes afresh each time it opens, so their
 *  state (checks, enabled, the rows themselves) is current: a submenu of
 *  commands for whatever is in front, a menu button's menu. */
export function liveMenu(label: string, build: () => readonly Menu[]): Menu {
  const menu = new Menu(label);
  return menu.onOpen(() => menu.replaceItems(build()));
}

/** Opens `menu` at a point or under an anchor. */
export function openMenu(opts: MenuOpenOpts, environment: UiEnvironment): MenuHandle {
  const { menu, ...where } = opts;
  return openRows({ ...where, items: menu }, environment);
}

/** Opens `menu` as a context menu at a viewport point (a right-click's), from
 *  `opener` when it is given (`MenuOpenOpts.opener`). */
export function openContextMenu(
  x: number,
  y: number,
  menu: Menu,
  environment: UiEnvironment,
  opener?: Widget,
): MenuHandle {
  return openRows({ x, y, items: menu, ...(opener ? { opener } : {}) }, environment);
}

/** Closes every open menu of the environment. */
export function closeAllMenus(environment: UiEnvironment): void {
  closeAll(environment);
}
