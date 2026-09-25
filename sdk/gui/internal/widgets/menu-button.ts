// Retained MenuButton widget (#950).

import { ToolButton } from "./tool-button.ts";

export type { MenuButtonItems } from "./tool-button.ts";

/** A labeled menubar item (File, Emulation, Help) that owns an anchored
 *  popup menu — `ToolButton.menu()` with a text label. Like a Win32 menubar
 *  item it draws no arrow: the label is the affordance, `hasPopup: "menu"`
 *  announces it, and the button stays held down while its menu is open. An
 *  icon-only menu button is a `ToolButton().icon(…).menu(…)`, whose caret the
 *  renderer draws because an icon alone does not say "menu". */
export class MenuButton extends ToolButton {}
