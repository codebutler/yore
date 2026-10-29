// palette-model.ts — what the Command Palette lists, as values. Pure and
// headless (palette-model.test.ts): the widget (widgets/command-palette.ts)
// draws these lists and runs what is picked.
//
// With nothing typed the palette shows a window's curated list: what the app
// itself offers. That is a document window's Undo and Redo (`edit.undo`,
// `edit.redo`) and the document system's `doc.*` commands, then the app's
// own `titleCommands` — then All Commands, which holds everything else (the
// `window.*` and `toolbar.*` commands among it), when there is anything else
// besides the `edit.*` commands (always a search away) and the children of a
// placed command (reached through it). A window with nothing of its own to
// offer opens straight on what All Commands lists. A command's submenu, All
// Commands and a command's `Menu` submenu (its rows are `menu` rows) are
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
  | { readonly kind: "menu"; readonly row: MenuItem };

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
 * A window's curated list: Document (a document window's Undo, Redo and
 * `doc.*` commands) and the app's title commands, then All Commands when
 * those leave out a command other than an `edit.*` one (typing reaches
 * those) — the Window and Toolbar commands are there. With neither section,
 * it is All Commands' own rows.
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
  const document = top.filter((c) => c.id.startsWith("doc.")).map(commandRow);
  const undoRedo = document.length
    ? commands.filter((c) => c.id === "edit.undo" || c.id === "edit.redo").map(commandRow)
    : [];
  const rows = [...section([...undoRedo, ...document]), ...section(app)];
  // Nothing of the app's own: open on everything, grouped.
  if (!tidy(rows).length) return { title: null, rows: allCommandsList(window).rows.slice(1) };
  // The Edit commands alone do not earn the row: typing always reaches them.
  // Neither does a child of a placed command: its parent's submenu has it.
  if (top.some((c) => !placed.has(c) && !c.id.startsWith("edit.")))
    rows.push({ kind: "all-commands" });
  return { title: null, rows: tidy(rows) };
}

/** Every command the window has, under a header per group (in the order the
 *  groups first appear; no group is "Other"), after a back row. A submenu is
 *  one row that opens its children, never its children flattened beside it. */
export function allCommandsList(window: PaletteWindow): PaletteList {
  const groups = new Map<string, Command[]>();
  for (const command of topLevel(listed(window))) {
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
      else if (row.kind === "menu" && row.row.label) candidates.push({ row, label: row.row.label });
    }
  }
  return fuzzyFilter(query, candidates, (c) => c.label).map(({ item, marks }) => ({
    row: item.row,
    label: item.label,
    marks,
  }));
}
