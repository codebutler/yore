// palette-model.ts — what the Command Palette lists, as values. Pure and
// headless (palette-model.test.ts): the widget (widgets/command-palette.ts)
// draws these lists and runs what is picked.
//
// With nothing typed the palette shows a window's curated list, in sections
// told apart by command id: a document window's Undo and Redo (`edit.undo`,
// `edit.redo`) and the document system's `doc.*` commands, the
// app's own `titleCommands`, the rows of a legacy titlebar menu (the bridge
// below), the `toolbar.*` commands, and the `window.*` commands — then All
// Commands when the sections leave any command out (`edit.*`, and anything
// the app did not place). A submenu, All Commands and a legacy submenu are
// lists pushed on top, each with a back row. Typing searches every command,
// a child as "Parent ▸ Child", disabled ones kept (they show dimmed).
//
// Bridge: until the titlebar Menu hooks are deleted, a window may still have
// one (a document window's `extraMenuItems`, `Window.menu()`, an auxiliary
// title menu). Its rows are shown as `legacy` rows after the app's section.

import { fuzzyFilter } from "../../std/fuzzy.ts";
import type { Command } from "../commands.ts";
import type { MenuItem } from "./menu-engine.ts";
import { sourceRows, type Menu } from "./menu-tree.ts";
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
  | { readonly kind: "legacy"; readonly row: MenuItem };

/** A list the palette shows: the root (no title) or one pushed on it. */
export interface PaletteList {
  /** What the list is (a submenu's label); null for the curated root. */
  readonly title: string | null;
  /** Its rows, in order. */
  readonly rows: readonly PaletteRow[];
}

/** A row a search found, with the label it is shown under and its marks. */
export interface PaletteHit {
  /** The row: a command, or a legacy menu row. */
  readonly row: PaletteRow & { readonly kind: "command" | "legacy" };
  /** Its label as shown: a child's is "Parent ▸ Child". */
  readonly label: string;
  /** The label's matched characters. */
  readonly marks: readonly number[];
}

/** A legacy menu's row reached through its submenus, for search. */
export interface LegacyLeaf {
  /** The row. */
  readonly item: MenuItem;
  /** The labels of the submenus it sits in, outermost first. */
  readonly path: readonly string[];
}

/** A legacy titlebar menu read once: its top rows, and every row search reaches. */
export interface LegacyMenu {
  /** The menu's own rows. */
  readonly rows: readonly MenuItem[];
  /** Every runnable row, submenus walked (not those out of a palette). */
  readonly leaves: readonly LegacyLeaf[];
}

/** The command that opens the palette: it is never one of its rows. */
export const COMMAND_PALETTE_ID = "window.command-palette";

/** A window with no legacy titlebar menu. */
export const NO_LEGACY: LegacyMenu = { rows: [], leaves: [] };

/** What the All Commands row and list are labeled. */
export const ALL_COMMANDS = "All Commands";
const OTHER_GROUP = "Other";
const PATH_JOIN = " ▸ ";

/** Whether the window has commands of its own: not only the system's Window,
 *  Toolbar and Edit commands and a document window's `doc.*` ones. */
function hasOwnCommands(commands: readonly Command[]): boolean {
  return commands.some(
    (c) =>
      !c.id.startsWith("window.") &&
      !c.id.startsWith("toolbar.") &&
      !c.id.startsWith("edit.") &&
      !c.id.startsWith("doc."),
  );
}

/** The commands a palette may list: labeled, and not the palette itself.
 *  The Toolbar commands mean nothing on a window with no commands of its own
 *  (no toolbar to show), so they are listed only beside such commands. */
function listed(window: PaletteWindow): Command[] {
  const commands = window
    .commands()
    .filter((c) => c.id !== COMMAND_PALETTE_ID && c.getLabel() !== "");
  return hasOwnCommands(commands) ? commands : commands.filter((c) => !c.id.startsWith("toolbar."));
}

const commandRow = (command: Command): PaletteRow => ({ kind: "command", command });

/** Whether picking the row opens a list rather than running something. */
export function rowOpens(row: PaletteRow): boolean {
  switch (row.kind) {
    case "command":
      return row.command.getChildren().length > 0 || row.command.getSubmenu() !== null;
    case "legacy":
      return row.row.items !== undefined;
    case "all-commands":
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

function legacyRow(item: MenuItem): PaletteRow {
  if (item.separator) return { kind: "separator" };
  if (item.header !== undefined) return { kind: "header", text: item.header };
  return { kind: "legacy", row: item };
}

/**
 * A window's curated list: Document (a document window's Undo, Redo and `doc.*` commands), the app's title commands, the legacy
 * menu's rows, Toolbar (only when the window has commands of its own),
 * Window, then All Commands when those sections leave a command out.
 */
export function curatedList(window: PaletteWindow, legacy: readonly MenuItem[] = []): PaletteList {
  const commands = listed(window);
  const placed = new Set<Command>();
  const section = (rows: PaletteRow[]): PaletteRow[] => {
    for (const row of rows) if (row.kind === "command") placed.add(row.command);
    const kept = tidy(rows);
    return kept.length ? [...kept, { kind: "separator" }] : [];
  };
  const byPrefix = (prefix: string) =>
    commands.filter((c) => c.id.startsWith(prefix)).map(commandRow);

  const app: PaletteRow[] = [];
  for (const entry of window.getTitleCommands()) {
    if (entry === "separator") app.push({ kind: "separator" });
    else {
      const command = commands.find((c) => c.id === entry);
      if (command) app.push(commandRow(command));
    }
  }
  // A document window's Document section opens with Undo and Redo, as the
  // document menu did, then its `doc.*` commands.
  const document = byPrefix("doc.");
  const undoRedo = document.length
    ? commands.filter((c) => c.id === "edit.undo" || c.id === "edit.redo").map(commandRow)
    : [];
  const rows = [
    ...section([...undoRedo, ...document]),
    ...section(app),
    ...section(legacy.map(legacyRow)),
    ...section(byPrefix("toolbar.")),
    ...section(byPrefix("window.")),
  ];
  if (commands.some((c) => !placed.has(c))) rows.push({ kind: "all-commands" });
  return { title: null, rows: tidy(rows) };
}

/** Every command the window has, under a header per group (in the order the
 *  groups first appear; no group is "Other"), after a back row. */
export function allCommandsList(window: PaletteWindow): PaletteList {
  const groups = new Map<string, Command[]>();
  for (const command of listed(window)) {
    const group = command.getGroup();
    const members = groups.get(group);
    if (members) members.push(command);
    else groups.set(group, [command]);
  }
  const rows: PaletteRow[] = [{ kind: "back" }];
  for (const [group, members] of groups) {
    rows.push({ kind: "header", text: group || OTHER_GROUP }, ...members.map(commandRow));
  }
  return { title: ALL_COMMANDS, rows };
}

/** A command's child commands as a list, after a back row. */
export function submenuList(command: Command): PaletteList {
  return {
    title: command.getLabel(),
    rows: [{ kind: "back" }, ...command.getChildren().map(commandRow)],
  };
}

/** A legacy submenu's rows as a list, after a back row. */
export function legacySubmenuList(title: string, rows: readonly MenuItem[]): PaletteList {
  return { title, rows: [{ kind: "back" }, ...tidy(rows.map(legacyRow))] };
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
 * that is every command the window has (children as "Parent ▸ Child") and
 * every legacy row search reaches; in a list, only that list's rows (and its
 * commands' children). Disabled commands are kept.
 */
export function searchRows(
  query: string,
  scope: PaletteList | "everything",
  window: PaletteWindow,
  legacy: readonly LegacyLeaf[] = [],
): PaletteHit[] {
  const candidates: Candidate[] = [];
  if (scope === "everything") {
    for (const command of listed(window)) commandCandidates(command, [], candidates);
    for (const leaf of legacy) {
      const label = [...leaf.path, leaf.item.label ?? ""].join(PATH_JOIN);
      candidates.push({ row: { kind: "legacy", row: leaf.item }, label });
    }
  } else {
    for (const row of scope.rows) {
      if (row.kind === "command") commandCandidates(row.command, [], candidates);
      else if (row.kind === "legacy" && row.row.label)
        candidates.push({ row, label: row.row.label });
    }
  }
  return fuzzyFilter(query, candidates, (c) => c.label).map(({ item, marks }) => ({
    row: item.row,
    label: item.label,
    marks,
  }));
}

/** Reads a legacy titlebar menu: its rows, and every runnable row under it
 *  (submenus opened and walked, those out of a palette left out). */
export async function readLegacyMenu(menu: Menu): Promise<LegacyMenu> {
  const rows = await sourceRows(menu);
  const leaves: LegacyLeaf[] = [];
  const walk = async (items: readonly MenuItem[], path: readonly string[]) => {
    for (const item of items) {
      if (item.separator || item.header !== undefined || !item.label || item.noPalette) continue;
      if (item.items) await walk(await sourceRows(item.items), [...path, item.label]);
      else if (item.action ?? item.run) leaves.push({ item, path });
    }
  };
  await walk(rows, []);
  return { rows, leaves };
}
