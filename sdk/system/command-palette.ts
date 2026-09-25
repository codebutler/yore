// A window's command palette — every command the window offers, for
// `openQuickOpen`'s `>` mode: its titlebar menu's rows (document menu or
// auxiliary title menu, submenus walked) and its view's labeled actions
// (`cx.commands()`), one row per label. Any app with a titlebar menu and a
// `cx` gets a palette from this; Wrench's toolbar search field and
// ⌘/Ctrl+Shift+P are the first caller.

import { mergeCommands, menuCommands, type Command } from "../gui/commands.ts";
import type { ViewCx } from "../gui/view.ts";
import type { Window } from "../gui/toolkit.ts";
import { titleMenuItems } from "./documents.ts";

/** The palette's commands for `win`: the menu's first (their rows name the
 *  menu they live in), then the view's labeled actions no menu row carries. */
export async function windowCommands(win: Window, cx?: ViewCx): Promise<Command[]> {
  const menu = await menuCommands(await titleMenuItems(win));
  return mergeCommands(menu, cx?.commands() ?? []);
}
