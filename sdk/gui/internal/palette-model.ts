// palette-model.ts — what the Command Palette lists, as values. Pure and
// headless (palette-model.test.ts): the widget (widgets/command-palette.ts)
// draws these lists and runs what is picked.
//
// With nothing typed the palette shows a window's curated list, the app's
// own commands first: its `titleCommands`, then a document window's `doc.*`
// commands, then one row per system submenu — Edit ▸ (every `edit.*`
// command) and Window ▸ (every `window.*` and `toolbar.*` command) — and
// All Commands ▸, which holds everything else, when there is anything else.
// The Edit and Window commands are never rows of a list beside the app's:
// they are always behind their submenu, in All Commands too, and a title
// list that names one leaves it there. A window whose title list and
// document commands are empty opens on what All Commands lists (the app's
// groups, then the system submenus). A command's submenu, a system submenu,
// All Commands and a command's `Menu` submenu (its rows are `menu` rows) are
// lists pushed on top, each with a back row. Typing searches every command,
// a child as "Parent ▸ Child", disabled ones kept (they show dimmed); a
// `Menu` submenu is searched only once it is pushed.
//
// A window may hold a submenu's children as commands of their own too, so
// their keys run them (a Wren form's File ▸ Open): such a child is still
// listed only under its parent — once in search ("File ▸ Open"), never as a
// top-level row of All Commands.

import { fuzzyFilter } from "../../std/fuzzy.ts";
import type { Command } from "../commands.ts";
import type { MenuItem } from "./menu-engine.ts";
import type { Window } from "./widgets/window.ts";

/** What the palette reads of a window: its commands and its title list. */
export type PaletteWindow = Pick<Window, "commands" | "getTitleCommands">;

/** One row of a palette list. */
export type PaletteRow =
  | { readonly kind: "command"; readonly command: Command }
  | { readonly kind: "header"; readonly text: string }
  | { readonly kind: "separator" }
  | { readonly kind: "back" }
  | { readonly kind: "all-commands" }
  | { readonly kind: "system"; readonly submenu: SystemSubmenu }
  | { readonly kind: "menu"; readonly row: MenuItem };

/** A system submenu row: the window system's Edit or Window commands,
 *  which the palette keeps behind one row. */
export interface SystemSubmenu {
  /** Its label ("Edit", "Window"). */
  readonly title: string;
  /** Its glyph. */
  readonly icon: string;
  /** Its rows: the commands, with rules between their runs. */
  readonly rows: readonly PaletteRow[];
}

/** A list the palette shows: the root (no title) or one pushed on it. */
export interface PaletteList {
  /** What the list is (a submenu's label); null for the curated root. */
  readonly title: string | null;
  /** Its rows, in order. */
  readonly rows: readonly PaletteRow[];
}

/** A row a search found, with the label it is shown under and its marks. */
export interface PaletteHit {
  /** The row: a command, or a `Menu` submenu's row. */
  readonly row: PaletteRow & { readonly kind: "command" | "menu" };
  /** Its label as shown: a child's is "Parent ▸ Child". */
  readonly label: string;
  /** The label's matched characters. */
  readonly marks: readonly number[];
}

/** The command that opens the palette: it is never one of its rows. */
export const COMMAND_PALETTE_ID = "window.command-palette";

/** What the All Commands row and list are labeled. */
export const ALL_COMMANDS = "All Commands";
const OTHER_GROUP = "Other";
const PATH_JOIN = " ▸ ";

/** The system submenus, in palette order: which command ids each takes
 *  (`runs`, each run of prefixes ruled off from the next). */
const SYSTEM_SUBMENUS: readonly {
  readonly title: string;
  readonly icon: string;
  readonly runs: readonly (readonly string[])[];
}[] = [
  {
    title: "Edit",
    icon: "edit-box",
    runs: [["edit.undo", "edit.redo", "edit.history"], ["edit."]],
  },
  { title: "Window", icon: "window-frame", runs: [["window."], ["toolbar."]] },
];

/** Whether `id` names `prefix`: an exact id, or every id under a prefix
 *  that ends in a dot. */
const names = (prefix: string, id: string): boolean =>
  prefix.endsWith(".") ? id.startsWith(prefix) : id === prefix;

/** Whether the command is the window system's own, kept behind a system
 *  submenu (an Edit or Window command). */
export function isSystemCommand(command: Command): boolean {
  return SYSTEM_SUBMENUS.some((menu) =>
    menu.runs.some((run) => run.some((prefix) => names(prefix, command.id))),
  );
}

/** The system submenu rows for these top-level commands: one per submenu
 *  that has any. A command goes to the first run that names it. */
function systemRows(top: readonly Command[]): PaletteRow[] {
  const rows: PaletteRow[] = [];
  const taken = new Set<Command>();
  for (const menu of SYSTEM_SUBMENUS) {
    const body: PaletteRow[] = [];
    for (const run of menu.runs) {
      body.push({ kind: "separator" });
      for (const command of top)
        if (!taken.has(command) && run.some((prefix) => names(prefix, command.id))) {
          taken.add(command);
          body.push(commandRow(command));
        }
    }
    const kept = tidy(body);
    if (kept.length)
      rows.push({ kind: "system", submenu: { title: menu.title, icon: menu.icon, rows: kept } });
  }
  return rows;
}

/** The commands a palette may list: labeled, and not the palette itself.
 *  (The Toolbar commands are on a window only while it declares a toolbar.) */
function listed(window: PaletteWindow): Command[] {
  return window.commands().filter((c) => c.id !== COMMAND_PALETTE_ID && c.getLabel() !== "");
}

/** Every command under `command`, into `out`. */
function collect(command: Command, out: Set<Command>): void {
  for (const child of command.getChildren()) {
    if (out.has(child)) continue;
    out.add(child);
    collect(child, out);
  }
}

/** The listed commands that are no other listed command's child: the ones
 *  the palette shows at the top of a list (the rest are under them). */
function topLevel(commands: readonly Command[]): Command[] {
  const below = new Set<Command>();
  for (const command of commands) collect(command, below);
  return commands.filter((c) => !below.has(c));
}

const commandRow = (command: Command): PaletteRow => ({ kind: "command", command });

/** Whether picking the row opens a list rather than running something. */
export function rowOpens(row: PaletteRow): boolean {
  switch (row.kind) {
    case "command":
      return row.command.getChildren().length > 0 || row.command.getSubmenu() !== null;
    case "menu":
      return row.row.items !== undefined;
    case "all-commands":
    case "system":
      return true;
    default:
      return false;
  }
}

/** The rows with separators only between non-empty runs. */
function tidy(rows: readonly PaletteRow[]): PaletteRow[] {
  const out: PaletteRow[] = [];
  for (const row of rows) {
    if (row.kind === "separator" && (out.length === 0 || out.at(-1)!.kind === "separator"))
      continue;
    out.push(row);
  }
  while (out.at(-1)?.kind === "separator") out.pop();
  return out;
}

function menuRow(item: MenuItem): PaletteRow {
  if (item.separator) return { kind: "separator" };
  if (item.header !== undefined) return { kind: "header", text: item.header };
  return { kind: "menu", row: item };
}

/**
 * A window's curated list: the app's title commands, then a document
 * window's `doc.*` commands, then the system submenus (Edit ▸, Window ▸) and
 * All Commands when those leave out a command of the app's own. With no
 * title commands and no document commands, it is All Commands' own rows.
 */
export function curatedList(window: PaletteWindow): PaletteList {
  const commands = listed(window);
  const placed = new Set<Command>();
  const section = (rows: PaletteRow[]): PaletteRow[] => {
    for (const row of rows)
      if (row.kind === "command") {
        placed.add(row.command);
        collect(row.command, placed);
      }
    const kept = tidy(rows);
    return kept.length ? [...kept, { kind: "separator" }] : [];
  };
  const top = topLevel(commands);

  // The app's own, first. A title list's Edit or Window command stays in
  // its submenu.
  const app: PaletteRow[] = [];
  for (const entry of window.getTitleCommands()) {
    if (entry === "separator") app.push({ kind: "separator" });
    else {
      const command = commands.find((c) => c.id === entry);
      if (command && !isSystemCommand(command)) app.push(commandRow(command));
    }
  }
  const document = top.filter((c) => c.id.startsWith("doc.")).map(commandRow);
  const own = [...section(app), ...section(document)];
  // Nothing of the app's own placed: open on everything, the app's first.
  if (!tidy(own).length) return { title: null, rows: allCommandsList(window).rows.slice(1) };
  const system = systemRows(top);
  // A child of a placed command is reached through it; the system commands
  // through their submenus.
  const unplaced = top.some((c) => !placed.has(c) && !isSystemCommand(c));
  return {
    title: null,
    rows: tidy([...own, ...system, ...(unplaced ? [{ kind: "all-commands" } as const] : [])]),
  };
}

/** Every command the window has, after a back row: the app's under a
 * header per group (in the order the groups first appear; no group is
 * "Other"), its `doc.*` commands' groups after them, then the system
 * submenus. A submenu is one row that opens its children, never its
 * children flattened beside it. */
export function allCommandsList(window: PaletteWindow): PaletteList {
  const top = topLevel(listed(window));
  const groups = new Map<string, Command[]>();
  const own = top.filter((c) => !isSystemCommand(c));
  // The app's own groups first, the document's after them.
  const ordered = [
    ...own.filter((c) => !c.id.startsWith("doc.")),
    ...own.filter((c) => c.id.startsWith("doc.")),
  ];
  for (const command of ordered) {
    const group = command.getGroup();
    const members = groups.get(group);
    if (members) members.push(command);
    else groups.set(group, [command]);
  }
  const rows: PaletteRow[] = [{ kind: "back" }];
  for (const [group, members] of groups) {
    rows.push({ kind: "header", text: group || OTHER_GROUP }, ...members.map(commandRow));
  }
  // The system submenus last, ruled off from the app's groups.
  if (groups.size) rows.push({ kind: "separator" });
  rows.push(...systemRows(top));
  return { title: ALL_COMMANDS, rows: tidy(rows) };
}

/** A system submenu's commands as a list, after a back row. */
export function systemSubmenuList(submenu: SystemSubmenu): PaletteList {
  return { title: submenu.title, rows: [{ kind: "back" }, ...submenu.rows] };
}

/** A command's child commands as a list, after a back row. */
export function submenuList(command: Command): PaletteList {
  return {
    title: command.getLabel(),
    rows: [{ kind: "back" }, ...command.getChildren().map(commandRow)],
  };
}

/** A `Menu` submenu's rows (a command's, or one of its rows') as a list,
 *  after a back row. */
export function menuSubmenuList(title: string, rows: readonly MenuItem[]): PaletteList {
  return { title, rows: [{ kind: "back" }, ...tidy(rows.map(menuRow))] };
}

interface Candidate {
  readonly row: PaletteHit["row"];
  readonly label: string;
}

/** A command, then its children as "Parent ▸ Child" (and theirs). */
function commandCandidates(command: Command, path: readonly string[], out: Candidate[]): void {
  if (command.id === COMMAND_PALETTE_ID || command.getLabel() === "") return;
  const label = [...path, command.getLabel()].join(PATH_JOIN);
  out.push({ row: { kind: "command", command }, label });
  for (const child of command.getChildren())
    commandCandidates(child, [...path, command.getLabel()], out);
}

/**
 * The rows matching `query`, best first, with their marks. In "everything"
 * that is every command the window has (children as "Parent ▸ Child"); in a
 * list, only that list's rows (and its commands' children). Disabled
 * commands are kept.
 */
export function searchRows(
  query: string,
  scope: PaletteList | "everything",
  window: PaletteWindow,
): PaletteHit[] {
  const candidates: Candidate[] = [];
  if (scope === "everything") {
    for (const command of topLevel(listed(window))) commandCandidates(command, [], candidates);
  } else {
    for (const row of scope.rows) {
      if (row.kind === "command") commandCandidates(row.command, [], candidates);
      else if (row.kind === "system") {
        // A system submenu's commands are found from the list that holds it.
        for (const inner of row.submenu.rows)
          if (inner.kind === "command") commandCandidates(inner.command, [], candidates);
      } else if (row.kind === "menu" && row.row.label)
        candidates.push({ row, label: row.row.label });
    }
  }
  return fuzzyFilter(query, candidates, (c) => c.label).map(({ item, marks }) => ({
    row: item.row,
    label: item.label,
    marks,
  }));
}
