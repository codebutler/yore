// The macOS menu bar of a many-window app, as a value: what each menu shows,
// item by item. The native side (`menu-bar.mm`, through `ys_app_set_menu`)
// builds NSApp's main menu from it: the app menu (About, Services, Hide,
// Hide Others, Show All, Quit) comes first and is AppKit's own, then these
// menus in order. The Window menu (role "window") becomes NSApp's windows
// menu and gains Cycle Through Windows (⌘`); the Help menu (role "help")
// becomes its help menu, with the system's search; AppKit adds Start
// Dictation and Emoji & Symbols to the menu titled "Edit". Choosing an item
// is app event 38 with the item's id. Chords are Yore's notation
// (`mod+shift+z`), translated into key equivalents natively; a key the menu
// bar takes is not also delivered to a window.

/** One menu item: a command (its id), a submenu (`children`) or a rule. */
export interface MenuBarItem {
  /** What choosing it runs (app event 38's text); null for a submenu or a rule. */
  readonly id: string | null;
  readonly label: string;
  /** Its key equivalent as a Yore chord, or null for none. */
  readonly shortcut: string | null;
  readonly enabled: boolean;
  /** Its check mark; null when it is no toggle. */
  readonly checked: boolean | null;
  readonly separator?: true;
  readonly children?: readonly MenuBarItem[];
}

/** What the system does with a menu beyond showing it. */
export type MenuBarRole = "file" | "edit" | "window" | "help";

/** One menu of the bar. */
export interface MenuBarMenu {
  readonly title: string;
  readonly role: MenuBarRole | null;
  readonly items: readonly MenuBarItem[];
}

/** The whole bar after the app menu. */
export interface MenuBarDescription {
  /** The app's name in the app menu (About, Hide and Quit say it). */
  readonly appLabel: string;
  readonly menus: readonly MenuBarMenu[];
}

/** The chords the native menu bar answers itself: Quit, Hide, Hide Others
 *  and Cycle Through Windows. No item of the description may have one. */
export const NATIVE_MENU_CHORDS: readonly string[] = ["mod+q", "mod+h", "mod+alt+h", "mod+`"];

/** What a menu bar is pushed to (`NativeSkiaApp.setMenu`). */
export interface NativeMenuBarHost {
  setMenu(description: string): void;
}

/** The description as the JSON the native side reads. Equal descriptions
 *  give equal text, so a caller can skip a push that changes nothing. */
export function menuBarJson(description: MenuBarDescription): string {
  return JSON.stringify(description);
}
