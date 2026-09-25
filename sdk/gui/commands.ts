// Commands for a command palette — every command an app offers, gathered
// from where the app already declares it: its menus (the titlebar menu, with
// labels, icons and shortcut hints) and its labeled view actions
// (`cx.action(name, run, { label })`, for commands no menu carries). Pure and
// headless (commands.test.ts); `openQuickOpen`'s `>` mode shows the result
// (`commandItems`), and `sdk/system/command-palette.ts` gathers a window's set.

import type { MenuItem } from "./menu.ts";
import type { QuickOpenItem } from "./internal/widgets/quick-open.ts";

export interface Command {
  /** The row's text ("Step Into"). */
  readonly label: string;
  /** Where the menus keep it ("Debug", "View ▸ Panels"); empty at the top. */
  readonly path: string;
  readonly shortcut?: string;
  readonly icon?: string;
  run(): void;
}

/** A submenu's rows, however the menu declares them. */
async function rowsOf(item: MenuItem): Promise<readonly MenuItem[]> {
  const items = item.items;
  if (!items) return [];
  return typeof items === "function" ? await items() : items;
}

/** Every row of `items` that runs something, submenus walked (their rows
 *  carry the submenu's path). Separators, headers and disabled rows are left
 *  out: a palette lists what can run now — and so is a row marked
 *  `noPalette` (a submenu of recent files or saved versions). A trailing "…"
 *  stays in the label
 *  (the row still opens a dialog). */
export async function menuCommands(
  items: readonly MenuItem[],
  path: readonly string[] = [],
): Promise<Command[]> {
  const out: Command[] = [];
  for (const item of items) {
    if (item.separator || item.header !== undefined || item.disabled || !item.label) continue;
    if (item.noPalette) continue;
    if (item.items) {
      out.push(...(await menuCommands(await rowsOf(item), [...path, item.label])));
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
function commandKey(command: Command): string {
  return command.label
    .replace(/(…|\.\.\.)$/, "")
    .trim()
    .toLowerCase();
}

/** The lists as one, in order: a command already listed under the same
 *  label (the menu's row for an action) is not listed again. */
export function mergeCommands(...lists: readonly (readonly Command[])[]): Command[] {
  const seen = new Set<string>();
  const out: Command[] = [];
  for (const list of lists)
    for (const command of list) {
      const key = commandKey(command);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(command);
    }
  return out;
}

/** Commands as palette rows: the label matched, the menu path as detail,
 *  the key hint at the end. The id is what a pick runs, so a palette can mix
 *  them with other rows of the same shape (symbols that go somewhere). */
export function commandItems(commands: readonly Command[]): QuickOpenItem<() => void>[] {
  return commands.map((command) => ({
    id: () => command.run(),
    label: command.label,
    ...(command.path ? { detail: command.path } : {}),
    ...(command.shortcut ? { shortcut: command.shortcut } : {}),
    ...(command.icon ? { icon: command.icon } : {}),
  }));
}
