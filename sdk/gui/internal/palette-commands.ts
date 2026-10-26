// Commands for a command palette — every command an app offers, gathered
// from where the app already declares it: its menus (the titlebar menu, with
// labels, icons and shortcut hints) and its labeled view actions
// (`cx.action(name, run, { label })`, for commands no menu carries). Pure and
// headless (palette-commands.test.ts); `openQuickOpen`'s `>` mode shows the
// result (`commandItems`), and `sdk/system/command-palette.ts` gathers a
// window's set. It goes when the palette reads `Command`s (commands.ts).

import type { MenuItem } from "./menu-engine.ts";
import { sourceRows, type Menu } from "./menu-tree.ts";
import type { QuickOpenItem, QuickOpenMode } from "./widgets/quick-open.ts";

export interface PaletteCommand {
  /** The row's text ("Step Into"). */
  readonly label: string;
  /** Where the menus keep it ("Debug", "View ▸ Panels"); empty at the top. */
  readonly path: string;
  readonly shortcut?: string;
  readonly icon?: string;
  run(): void;
}

/** Every item of `menu` that runs something, submenus walked (their items
 *  carry the submenu's path; a submenu that fills itself as it opens is
 *  filled). Separators, headers and disabled items are left out: a palette
 *  lists what can run now — and so is an item out of the palette
 *  (`inCommandPalette(false)`: a submenu of recent files or saved
 *  versions). A trailing "…" stays in the label (the item still opens a
 *  dialog). */
export async function menuCommands(
  menu: Menu,
  path: readonly string[] = [],
): Promise<PaletteCommand[]> {
  return rowCommands(await sourceRows(menu), path);
}

async function rowCommands(
  items: readonly MenuItem[],
  path: readonly string[],
): Promise<PaletteCommand[]> {
  const out: PaletteCommand[] = [];
  for (const item of items) {
    if (item.separator || item.header !== undefined || item.disabled || !item.label) continue;
    if (item.noPalette) continue;
    if (item.items) {
      out.push(...(await rowCommands(await sourceRows(item.items), [...path, item.label])));
      continue;
    }
    const run = item.action ?? item.run;
    if (!run) continue;
    out.push({
      label: item.label,
      path: path.join(" ▸ "),
      ...(item.shortcut ? { shortcut: item.shortcut } : {}),
      ...(item.iconName ? { icon: item.iconName } : {}),
      run,
    });
  }
  return out;
}

/** The key two sources' copies of one command share: its label without a
 *  trailing ellipsis, case-folded. */
function commandKey(command: PaletteCommand): string {
  return command.label
    .replace(/(…|\.\.\.)$/, "")
    .trim()
    .toLowerCase();
}

/** The lists as one, in order: a command already listed under the same
 *  label (the menu's row for an action) is not listed again. */
export function mergeCommands(...lists: readonly (readonly PaletteCommand[])[]): PaletteCommand[] {
  const seen = new Set<string>();
  const out: PaletteCommand[] = [];
  for (const list of lists)
    for (const command of list) {
      const key = commandKey(command);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(command);
    }
  return out;
}

/** A palette row that does something when picked. */
export interface QuickOpenAction extends QuickOpenItem {
  /** What a pick of the row runs. */
  readonly run: () => void;
}

/** A palette mode whose rows do something when picked. */
export interface QuickOpenActionMode extends QuickOpenMode {
  /** The mode's rows. */
  readonly items: readonly QuickOpenAction[];
}

/** Runs the action a palette pick names (by its row's id), if there is one. */
export function runQuickOpenPick(actions: readonly QuickOpenAction[], id: string): void {
  actions.find((action) => action.id === id)?.run();
}

/** Commands as palette rows: the label matched, the menu path as detail,
 *  the key hint at the end, and what a pick runs. Ids are `command:<n>`, so
 *  a palette can mix them with other rows (symbols that go somewhere). */
export function commandItems(commands: readonly PaletteCommand[]): QuickOpenAction[] {
  return commands.map((command, index) => ({
    id: `command:${index}`,
    run: () => command.run(),
    label: command.label,
    ...(command.path ? { detail: command.path } : {}),
    ...(command.shortcut ? { shortcut: command.shortcut } : {}),
    ...(command.icon ? { icon: command.icon } : {}),
  }));
}
