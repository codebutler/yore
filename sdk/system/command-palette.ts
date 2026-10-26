// A window's command palette — every command the window offers, for
// `openQuickOpen`'s `>` mode: its titlebar menu's rows (document menu or
// auxiliary title menu, submenus walked) and the window's own `Command`s
// (`window.commands()`), one row per label. Any app with a titlebar menu and a
// `cx` gets a palette from this; Wrench's toolbar search field and
// ⌘/Ctrl+Shift+P are the first caller.

import {
  commandItems,
  mergeCommands,
  menuCommands,
  type PaletteCommand,
} from "../gui/internal/palette-commands.ts";
import type { Window } from "../gui/toolkit.ts";
import { titleMenu } from "./documents.ts";

// The palette's rows for a list of commands, for callers that open the palette.
export { commandItems };

/** The palette's commands for `win`: the menu's first (their rows name the
 *  menu they live in), then the window's enabled commands no menu row carries. */
export async function windowCommands(win: Window): Promise<PaletteCommand[]> {
  const title = await titleMenu(win);
  const menu = title ? await menuCommands(title) : [];
  const own = win
    .commands()
    .filter((command) => command.isEnabled() && command.getLabel())
    .map((command): PaletteCommand => {
      const hint = command.shortcutHint();
      const icon = command.getIcon();
      return {
        label: command.getLabel(),
        path: command.getGroup(),
        ...(hint ? { shortcut: hint } : {}),
        ...(icon ? { icon } : {}),
        run: () => void command.run(),
      };
    });
  return mergeCommands(menu, own);
}
