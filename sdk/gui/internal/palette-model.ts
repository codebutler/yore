// palette-model.ts — what the Command Palette lists, as values. Pure and
// headless (palette-model.test.ts): the widget (widgets/command-palette.ts)
// draws these lists and runs what is picked.
//
// One rule decides where a command lives: every command group is a page.
// With nothing typed the palette shows a window's curated list: the app's
// own picks first (its `titleCommands`, flat), then one row per group that
// opens that group's page — the app's groups in the order they first appear,
// then File (a document window's `doc.*` commands), Edit (every `edit.*`
// command, Undo/Redo/History first) and Window (every `window.*` command,
// then the `toolbar.*` ones). A group whose every command the picks already
// list has no page row. There are no section headers and no All Commands:
// every command is reached through its group. The Edit and Window commands
// are never rows beside the app's: a title list that names one leaves it in
// its page.
//
// A group's page, a command's submenu and a command's `Menu` submenu (its
// rows are `menu` rows) are lists pushed on top. Each opens with a back row
// — the list's title, which goes back — and a rule under it. Typing searches
// every command, a child as "Parent ▸ Child", disabled ones kept (they show
// dimmed); a `Menu` submenu is searched only once it is pushed.
//
// A window may hold a submenu's children as commands of their own too, so
// their keys run them (a Wren form's File ▸ Open): such a child is still
// listed only under its parent — once in search ("File ▸ Open"), never as a
// row of a group's page.

import { requiredValue } from "./invariant.ts";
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
  | { readonly kind: "group"; readonly group: PaletteGroup }
  | { readonly kind: "menu"; readonly row: MenuItem };

/** A command group's page: the row that opens it, and what it lists. */
export interface PaletteGroup {
  /** Its label: the group's name ("Speech", "File", "Edit"). */
  readonly title: string;
  /** Its glyph, for the groups the window system knows. */
  readonly icon?: string;
  /** Its rows: the group's commands, with rules between their runs. */
  readonly rows: readonly PaletteRow[];
}

/** A list the palette shows: the root (no title) or one pushed on it. */
export interface PaletteList {
  /** What the list is (a page's or a submenu's label); null for the root. */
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

/** The system About command: shown directly at the bottom of the palette root
 *  (never wrapped in an "Other" group page), and searchable from anywhere. */
export const APP_ABOUT_ID = "app.about";

/** The page of the commands that name no group. */
const OTHER_GROUP = "Other";
const PATH_JOIN = " ▸ ";

/** The groups the window system owns, after the app's own: which command
 *  ids each takes, its glyph, and the runs of ids its page lists first (each
 *  run ruled off from the next; the group's other commands follow). */
const SYSTEM_GROUPS: readonly {
  readonly title: string;
  readonly icon: string;
  readonly runs: readonly (readonly string[])[];
}[] = [
  { title: "File", icon: "file", runs: [["doc."]] },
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

/** The window system's group a command id is filed under, if any. */
function systemGroupOf(id: string) {
  return SYSTEM_GROUPS.find((group) =>
    group.runs.some((run) => run.some((prefix) => names(prefix, id))),
  );
}

/** Whether the command is a window-system command (Edit, Window, or About),
 *  which the palette places itself even when a title list names it. */
export function isSystemCommand(command: Command): boolean {
  if (command.id === APP_ABOUT_ID) return true;
  const group = systemGroupOf(command.id);
  return group !== undefined && group.title !== "File";
}

/** The commands a palette may list: labeled, shown, and not the palette
 *  itself. (The Toolbar commands are on a window only while it declares a
 *  toolbar.) */
function listed(window: PaletteWindow): Command[] {
  return window
    .commands()
    .filter((c) => c.id !== COMMAND_PALETTE_ID && c.getLabel() !== "" && c.isVisible());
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
    case "group":
      return true;
    default:
      return false;
  }
}

/** The rows with separators only between non-empty runs. */
function tidy(rows: readonly PaletteRow[]): PaletteRow[] {
  const out: PaletteRow[] = [];
  for (const row of rows) {
    if (
      row.kind === "separator" &&
      (out.length === 0 ||
        requiredValue(out.at(-1), "palette-model.ts: expected out.at(-1)").kind === "separator")
    )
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

/** A pushed list: a back row and the rule under it, then its rows. */
function pushed(title: string, rows: readonly PaletteRow[]): PaletteList {
  const body = tidy(rows);
  const rule: PaletteRow[] = body.length ? [{ kind: "separator" }] : [];
  return { title, rows: [{ kind: "back" }, ...rule, ...body] };
}

/** Every group of the window's top-level commands, in palette order: the
 *  app's groups as they first appear, then File, Edit and Window. */
export function paletteGroups(window: PaletteWindow): PaletteGroup[] {
  const app = new Map<string, Command[]>();
  const system = new Map<string, Command[]>();
  for (const command of topLevel(listed(window))) {
    // About sits directly at the foot of the palette root (not in a group page,
    // and not duplicated into a standalone menu bar where the OS app menu owns it).
    if (command.id === APP_ABOUT_ID) continue;
    // The window system's group by id; else the command's own group, which
    // joins a system page of that name (an app's Find in Edit).
    const title = systemGroupOf(command.id)?.title ?? (command.getGroup() || OTHER_GROUP);
    const into = SYSTEM_GROUPS.some((group) => group.title === title) ? system : app;
    const members = into.get(title);
    if (members) members.push(command);
    else into.set(title, [command]);
  }
  const groups: PaletteGroup[] = [];
  for (const [title, members] of app) groups.push({ title, rows: members.map(commandRow) });
  for (const spec of SYSTEM_GROUPS) {
    const members = system.get(spec.title);
    if (!members) continue;
    const rows: PaletteRow[] = [];
    const taken = new Set<Command>();
    // Each run, then the rest of the group.
    for (const run of [...spec.runs, null]) {
      rows.push({ kind: "separator" });
      for (const command of members) {
        if (taken.has(command)) continue;
        if (run && !run.some((prefix) => names(prefix, command.id))) continue;
        taken.add(command);
        rows.push(commandRow(command));
      }
    }
    groups.push({ title: spec.title, icon: spec.icon, rows: tidy(rows) });
  }
  return groups;
}

/**
 * A window's curated list: the app's title commands, then a row for each
 * group's page — less the groups whose every command those already list.
 */
export function curatedList(window: PaletteWindow): PaletteList {
  const commands = listed(window);
  const placed = new Set<Command>();
  // The app's own, first. A title list's Edit or Window command stays in
  // its page.
  const picks: PaletteRow[] = [];
  for (const entry of window.getTitleCommands()) {
    if (entry === "separator") {
      picks.push({ kind: "separator" });
      continue;
    }
    const command = commands.find((c) => c.id === entry);
    if (!command || isSystemCommand(command)) continue;
    picks.push(commandRow(command));
    placed.add(command);
    collect(command, placed);
  }
  const pages = paletteGroups(window)
    .filter((group) => group.rows.some((row) => row.kind === "command" && !placed.has(row.command)))
    .map((group): PaletteRow => ({ kind: "group", group }));
  const about = commands.find((c) => c.id === APP_ABOUT_ID);
  const footer: PaletteRow[] = about ? [{ kind: "separator" }, commandRow(about)] : [];
  return { title: null, rows: tidy([...picks, { kind: "separator" }, ...pages, ...footer]) };
}

/** A group's page: its commands, after a back row. */
export function groupList(group: PaletteGroup): PaletteList {
  return pushed(group.title, group.rows);
}

/** A command's child commands as a list, after a back row. */
export function submenuList(command: Command): PaletteList {
  return pushed(
    command.getLabel(),
    command
      .getChildren()
      .filter((c) => c.isVisible())
      .map(commandRow),
  );
}

/** A `Menu` submenu's rows (a command's, or one of its rows') as a list,
 *  after a back row. */
export function menuSubmenuList(title: string, rows: readonly MenuItem[]): PaletteList {
  return pushed(title, rows.map(menuRow));
}

interface Candidate {
  readonly row: PaletteHit["row"];
  readonly label: string;
}

/** A command, then its children as "Parent ▸ Child" (and theirs). */
function commandCandidates(command: Command, path: readonly string[], out: Candidate[]): void {
  if (command.id === COMMAND_PALETTE_ID || command.getLabel() === "" || !command.isVisible())
    return;
  const label = [...path, command.getLabel()].join(PATH_JOIN);
  out.push({ row: { kind: "command", command }, label });
  for (const child of command.getChildren())
    commandCandidates(child, [...path, command.getLabel()], out);
}

/**
 * The rows matching `query`, best first, with their marks. In "everything"
 * that is every command the window has (children as "Parent ▸ Child"); in a
 * list, only that list's rows (a page's commands, from the row that opens
 * it, and commands' children). Disabled commands are kept.
 */
export function searchRows(
  query: string,
  scope: PaletteList | "everything",
  window: PaletteWindow,
): PaletteHit[] {
  const candidates: Candidate[] = [];
  const add = (rows: readonly PaletteRow[]) => {
    for (const row of rows) {
      if (row.kind === "command") commandCandidates(row.command, [], candidates);
      else if (row.kind === "group") add(row.group.rows);
      else if (row.kind === "menu" && row.row.label) candidates.push({ row, label: row.row.label });
    }
  };
  if (scope === "everything") {
    for (const command of topLevel(listed(window))) commandCandidates(command, [], candidates);
  } else add(scope.rows);
  return fuzzyFilter(query, candidates, (c) => c.label).map(({ item, marks }) => ({
    row: item.row,
    label: item.label,
    marks,
  }));
}
