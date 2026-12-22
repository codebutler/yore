// The Commands panel (F6) — widgets only. The active form's commands, its
// title list, toolbar and popup menus as ONE Tree, over a PropertyGrid for
// the selected row, with a toolbar for what a tree cannot express by
// dragging. Every change goes through the form store, which records it as
// one named History step; the designer's frame preview and the running
// form read the same model.
//
// The Tree has four sections: the commands (under their group, a submenu
// nested under its command), the Title List, the Toolbar and the Popup
// Menus. Title List, Toolbar and a popup hold REFERENCES to commands by name,
// so a command dragged into one of them stays where it is and gains a row
// there (one Tree is what lets a drag cross sections). A reference dragged
// back onto the commands is removed from its list.
//
// It replaces VB6's Menu Editor dialog (a flat caption list indented with
// "…" and arrow buttons): a tree shows the structure it edits, and the grid
// is the same Properties control the rest of Wrench uses.

import {
  Command,
  Menu,
  Box,
  PropertyGrid,
  SplitView,
  Toolbar,
  ToolbarSeparator,
  Tree,
  computed,
  effect,
  signal,
  untrack,
  type PropertyBinding,
  type PropertyFormulaRequest,
  type PropertySection,
  type PropertyValues,
  type TreeNode,
} from "../../sdk/gui/toolkit.ts";
import { COMMAND_BIND_KEYS } from "../../sdk/wren/runtime/form-model.ts";
import { ICON_NAMES } from "../../sdk/gui/icon-catalog.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import {
  commandChildren,
  commandTree,
  commandWithDescendants,
  checkShortcut,
  type CommandNode,
  type CommandPropKey,
} from "../../sdk/wren/runtime/command-model.ts";
import type { CommandSpec, FormToolbarSpec } from "../../sdk/wren/runtime/form-model.ts";
import { formatShortcut } from "../../sdk/gui/shortcuts.ts";
import type { WrenchStore } from "./store.ts";

/** The environment a context menu opens in (the window's). */
type ContextMenuEnvironment = Parameters<typeof openContextMenu>[3];

export interface CommandsEditorOptions {
  /** Open the command's Run handler in the Code tab (created when missing). */
  readonly viewCode: (id: string) => void;
  /** A refused edit's reason. */
  readonly onRejected: (message: string) => void;
  readonly environment: () => ContextMenuEnvironment;
  /** Read-only (a Run, a peer with no host). */
  readonly locked: { get(): boolean };
  /** Edit the formula of a command's bound row (Enabled, Checked, Text,
   *  Icon): the popover the Properties window uses. */
  readonly editFormula?: (id: string, request: PropertyFormulaRequest) => void;
}

/** The panel's own commands (its toolbar buttons). They are not registered on
 *  the window, so the window's palette never lists them. */
export type CommandsEditorAction =
  | "add-command"
  | "add-submenu"
  | "delete"
  | "move-up"
  | "move-down"
  | "outdent"
  | "indent"
  | "view-code"
  | "add-separator"
  | "add-popup"
  | "delete-popup";

/** Where a tree drop landed: under `parent` (null = the top level) at
 *  `index` among its children, the rows that move already taken out. */
export interface CommandsDrop {
  /** The row dragged. */
  readonly id: string;
  readonly parent: string | null;
  readonly index: number;
}

export interface CommandsEditor {
  readonly root: Box;
  /** The tree, for a test or a caller that reveals a row. */
  readonly tree: Tree;
  /** One of the panel's own commands. */
  command(id: CommandsEditorAction): Command;
  /** Select a row by its tree id (a command's id, `*title`, `*toolbar`…). */
  select(id: string | null): void;
  /** What a grid edit of the selected row does (the grid's commit). */
  edit(key: string, value: string | boolean): void;
  /** What a tree drop does (the tree's reorder report). */
  drop(drop: CommandsDrop): void;
  /** The tree's right-click menu over the row `id` (it selects the row), or
   *  null when the row has none. */
  contextMenu(id: string): Menu | null;
}

// ── Tree ids ──────────────────────────────────────────────────────────────

/** The Title List section's row. Command ids are `cm_…`, so none of these
 *  can be one. */
export const TREE_TITLE = "*title";
export const TREE_TOOLBAR = "*toolbar";
export const TREE_POPUPS = "*popups";
const groupId = (group: string) => `g:${group}`;
const popupRowId = (id: string) => `p:${id}`;

/** A list of command names a section holds: the title list, the toolbar or
 *  one popup menu. */
type ListRef =
  | { readonly kind: "title" }
  | { readonly kind: "toolbar" }
  | { readonly kind: "popup"; readonly id: string };

const listId = (list: ListRef) =>
  list.kind === "title" ? TREE_TITLE : list.kind === "toolbar" ? TREE_TOOLBAR : popupRowId(list.id);
const refId = (list: ListRef, index: number) =>
  list.kind === "title"
    ? `title:${String(index)}`
    : list.kind === "toolbar"
      ? `toolbar:${String(index)}`
      : `p:${list.id}:${String(index)}`;

/** The list and place a reference row names, or null for any other row. */
function parseRef(id: string): { list: ListRef; index: number } | null {
  const plain = /^(title|toolbar):(\d+)$/.exec(id);
  if (plain) {
    const kind = plain[1];
    const index = plain[2];
    if ((kind !== "title" && kind !== "toolbar") || index === undefined) return null;
    return { list: { kind }, index: Number(index) };
  }
  const popup = /^p:([^:]+):(\d+)$/.exec(id);
  if (!popup) return null;
  const popupId = popup[1];
  const index = popup[2];
  return popupId === undefined || index === undefined
    ? null
    : { list: { kind: "popup", id: popupId }, index: Number(index) };
}

/** The list a section row (or a popup's row) is, or null. */
function parseList(id: string): ListRef | null {
  if (id === TREE_TITLE) return { kind: "title" };
  if (id === TREE_TOOLBAR) return { kind: "toolbar" };
  const popup = /^p:([^:]+)$/.exec(id);
  const popupId = popup?.[1];
  return popupId === undefined ? null : { kind: "popup", id: popupId };
}

const LIST_NAMES = {
  title: "the Title List",
  toolbar: "the Toolbar",
  popup: "that popup",
} as const;

// ── Shortcut warnings ─────────────────────────────────────────────────────

/** The chords the desktop's standard commands and the title palette answer
 *  before a form's own shortcut would. */
const SYSTEM_CHORDS: ReadonlyMap<string, string> = new Map([
  ["mod+z", "Undo"],
  ["mod+y", "Redo"],
  ["mod+shift+z", "Redo"],
  ["mod+x", "Cut"],
  ["mod+c", "Copy"],
  ["mod+v", "Paste"],
  ["mod+a", "Select All"],
  ["mod+shift+p", "the command palette"],
]);

/** What is wrong with a shortcut a command carries, or null: one that is
 *  no shortcut a form binds (`checkShortcut`: a shared document's edit the
 *  loader never saw), a chord the window already uses (Edit commands, the
 *  palette), or one another command of the form has (the first one wins
 *  when the form runs). `shortcut` is the stored chord; the warning shows
 *  it the way the platform's hints do. */
export function shortcutWarning(
  shortcut: string | null,
  commands: readonly CommandSpec[],
  self: string,
): string | null {
  if (!shortcut) return null;
  let chord: string;
  try {
    chord = checkShortcut(shortcut);
  } catch (error) {
    return (error as Error).message;
  }
  const canonical = (c: string | null) => {
    try {
      return c ? checkShortcut(c) : null;
    } catch {
      return null;
    }
  };
  const shown = formatShortcut(chord);
  const system = SYSTEM_CHORDS.get(chord);
  if (system)
    return `${shown} is ${system}'s key in every window: it would shadow it while the form is focused.`;
  const other = commands.find((c) => c.id !== self && canonical(c.shortcut) === chord);
  return other ? `${shown} is also ${other.text || other.name}'s shortcut.` : null;
}

const WARNED = "Warning: ";

const COMMAND_SPECS = (shortcutNote: string | null): PropertySection[] => [
  {
    id: "command",
    specs: [
      {
        key: "text",
        label: "Text",
        kind: "text",
        description: "What menus, the toolbar and the palette show.",
      },
      {
        key: "name",
        label: "(Name)",
        kind: "text",
        description:
          "The command's name in code: fileOpen.checked = true. It follows the text until you rename it.",
      },
      {
        key: "icon",
        label: "Icon",
        kind: "icon",
        icons: ICON_NAMES,
        description: "The glyph the toolbar and the palette show. Empty: the text.",
      },
      {
        key: "group",
        label: "Group",
        kind: "text",
        description:
          "Where the palette files it (Edit, Share…). The Commands panel lists commands under their group.",
      },
      {
        key: "shortcut",
        label: "Shortcut",
        kind: "text",
        description:
          "A key that runs the command while its form is focused: type Ctrl+S, Ctrl+Shift+Z, Alt+Up, F5 (or ⌘S, ⇧⌘Z). Ctrl means ⌘ on a Mac, and ⌃ is the Control key itself; Alt without Ctrl goes only with a key that types nothing (Up, Delete, F4). It is kept as a chord (mod+s), what Command.shortcut takes in code." +
          (shortcutNote ? `\n${WARNED}${shortcutNote}` : ""),
      },
      {
        key: "toggle",
        label: "Toggle",
        kind: "boolean",
        description: "A toggle command shows a check mark while Checked. Your code sets Checked.",
      },
      {
        key: "checked",
        label: "Checked",
        kind: "boolean",
        description: "Shows a check mark beside the command (a toggle).",
      },
      {
        key: "enabled",
        label: "Enabled",
        kind: "boolean",
        description: "A disabled command is greyed and its shortcut does nothing.",
      },
      {
        key: "visible",
        label: "Visible",
        kind: "boolean",
        description:
          "A hidden command is left out of the palette, the toolbar and every menu, and its shortcut does nothing. Bind it to show a command only where it applies.",
      },
      {
        key: "handler",
        label: "Handler",
        kind: "text",
        description:
          "The method on the form its Run runs (empty: nothing runs). Give several commands the same one: e.command is the one that ran. View Code writes one when there is none.",
      },
      { key: "tag", label: "Tag", kind: "text", description: "Free text for your code." },
    ],
  },
];

const POPUP_SECTIONS: readonly PropertySection[] = [
  {
    id: "popup",
    specs: [
      {
        key: "name",
        label: "(Name)",
        kind: "text",
        description:
          "The popup's name in code: context.open(x, y). Its rows are the commands you drag into it.",
      },
    ],
  },
];

const TOOLBAR_SECTIONS: readonly PropertySection[] = [
  {
    id: "toolbar",
    specs: [
      {
        key: "labels",
        label: "Labels",
        kind: "enum",
        options: [
          { value: "icons", label: "Icons" },
          { value: "icons-and-text", label: "Icons and text" },
        ],
        description:
          "How the form's toolbar draws a command: its glyph alone, or glyph over text. The user can still customize it.",
      },
    ],
  },
];

// ── Rows ──────────────────────────────────────────────────────────────────

/** What a tree row stands for. */
type Row =
  | { readonly kind: "group"; readonly group: string }
  | { readonly kind: "command"; readonly item: CommandSpec }
  | { readonly kind: "list"; readonly list: ListRef }
  | { readonly kind: "ref"; readonly list: ListRef; readonly index: number }
  | { readonly kind: "popups" };

export function buildCommandsEditor(
  store: WrenchStore,
  opts: CommandsEditorOptions,
): CommandsEditor {
  const selected = signal<string | null>(null);
  const commands = store.commands;
  const byId = (id: string) => commands.get().find((c) => c.id === id);
  const byName = (name: string) => commands.get().find((c) => c.name === name);

  const listNames = (list: ListRef): readonly string[] =>
    list.kind === "title"
      ? store.titleCommands.get()
      : list.kind === "toolbar"
        ? store.toolbar.get().entries
        : (store.popups.get().find((p) => p.id === list.id)?.items ?? []);

  /** Run a store edit that refuses by throwing, showing the reason. */
  function attempt<T>(run: () => T): T | undefined {
    try {
      return run();
    } catch (err) {
      opts.onRejected((err as Error).message);
      return undefined;
    }
  }
  function setList(list: ListRef, names: readonly string[]): boolean {
    return (
      attempt(() =>
        list.kind === "title"
          ? store.setTitleCommands(names)
          : list.kind === "toolbar"
            ? store.setToolbar({ ...store.toolbar.get(), entries: names })
            : store.setPopupItems(list.id, names),
      ) ?? false
    );
  }

  /** What the selected row is. */
  const current = computed((): Row | null => {
    const id = selected.get();
    if (id === null) return null;
    if (id === TREE_POPUPS) return { kind: "popups" };
    const list = parseList(id);
    if (list) {
      // A popup the model no longer has is no row.
      if (list.kind === "popup" && !store.popups.get().some((p) => p.id === list.id)) return null;
      return { kind: "list", list };
    }
    const ref = parseRef(id);
    if (ref) return ref.index < listNames(ref.list).length ? { kind: "ref", ...ref } : null;
    if (id.startsWith("g:")) return { kind: "group", group: id.slice(2) };
    const item = byId(id);
    return item ? { kind: "command", item } : null;
  });
  const currentCommand = computed(() => {
    const row = current.get();
    return row?.kind === "command" ? row.item : null;
  });
  const currentPopup = computed(() => {
    const row = current.get();
    return row?.kind === "list" && row.list.kind === "popup" ? row.list.id : null;
  });

  // ── Nodes ───────────────────────────────────────────────────────────────

  const commandNode = ({ item, children }: CommandNode): TreeNode => ({
    id: item.id,
    label: item.text || item.name,
    ...(item.icon ? { icon: item.icon } : {}),
    ...(children.length ? { children: children.map(commandNode) } : {}),
  });
  const refNode = (list: ListRef, index: number, name: string): TreeNode => {
    const command = byName(name);
    const rule = name === "separator" || name === "space" || name === "flexible-space";
    return {
      id: refId(list, index),
      label: command
        ? command.text || command.name
        : name === "separator"
          ? "Separator"
          : name === "space"
            ? "Space"
            : name === "flexible-space"
              ? "Flexible space"
              : `${name} (missing)`,
      ...(command?.icon ? { icon: command.icon } : {}),
      muted: rule || !command,
      renamable: false,
      holds: false,
    };
  };
  const listNode = (id: string, label: string, icon: string, list: ListRef): TreeNode => ({
    id,
    label,
    icon,
    renamable: list.kind === "popup",
    fixed: true,
    children: listNames(list).map((name, i) => refNode(list, i, name)),
  });
  const nodes = computed((): TreeNode[] => {
    const all = commands.get();
    const top = commandTree(all);
    // Groups in the order their first command appears.
    const groups = [...new Set(top.map((n) => n.item.group))];
    return [
      ...groups.map(
        (group): TreeNode => ({
          id: groupId(group),
          label: group || "(No group)",
          icon: "folder",
          renamable: false,
          fixed: true,
          children: top.filter((n) => n.item.group === group).map(commandNode),
        }),
      ),
      listNode(TREE_TITLE, "Title List", "window-frame", { kind: "title" }),
      listNode(TREE_TOOLBAR, "Toolbar", "toolcase", { kind: "toolbar" }),
      {
        id: TREE_POPUPS,
        label: "Popup Menus",
        icon: "list-box",
        renamable: false,
        fixed: true,
        holds: false,
        children: store.popups
          .get()
          .map((p) => listNode(popupRowId(p.id), p.name, "list-box", { kind: "popup", id: p.id })),
      },
    ];
  });

  // ── Edits ───────────────────────────────────────────────────────────────

  function pick(id: string | null): void {
    selected.set(id);
  }
  /** A new command at `index` among `parent`'s, filed under `group`. */
  function addCommand(parent: string | null, index: number, group: string): void {
    const id = store.addCommand(parent, index, parent === null && group ? group : undefined);
    if (id) pick(id);
  }
  function add(): void {
    const row = current.get();
    if (row?.kind === "command") {
      const place = commandChildren(commands.get(), row.item.parent ?? null);
      addCommand(row.item.parent ?? null, place.indexOf(row.item) + 1, row.item.group);
    } else {
      addCommand(
        null,
        commandChildren(commands.get(), null).length,
        row?.kind === "group" ? row.group : "",
      );
    }
  }
  function addSubmenu(): void {
    const at = currentCommand.get();
    if (at) addCommand(at.id, commandChildren(commands.get(), at.id).length, "");
  }
  function removeRef(list: ListRef, index: number): void {
    const names = listNames(list);
    setList(list, [...names.slice(0, index), ...names.slice(index + 1)]);
  }
  function remove(): void {
    const row = current.get();
    if (row?.kind === "command") {
      store.deleteCommands([row.item.id]);
      pick(null);
    } else if (row?.kind === "ref") {
      removeRef(row.list, row.index);
      pick(null);
    }
  }
  function addSeparator(): void {
    const row = current.get();
    const list = row?.kind === "list" ? row.list : row?.kind === "ref" ? row.list : null;
    if (!list) return;
    const names = listNames(list);
    const at = row?.kind === "ref" ? row.index + 1 : names.length;
    setList(list, [...names.slice(0, at), "separator", ...names.slice(at)]);
  }
  function addPopup(): void {
    const id = store.addPopup();
    if (id) pick(popupRowId(id));
  }
  function deletePopup(): void {
    const id = currentPopup.get();
    if (id && store.deletePopup(id)) pick(null);
  }
  /** Move the selected reference within its list, or the selected command
   *  one step. */
  function step(s: "up" | "down" | "indent" | "outdent"): void {
    const row = current.get();
    if (row?.kind === "command") {
      store.stepCommand(row.item.id, s);
    } else if (row?.kind === "ref" && (s === "up" || s === "down")) {
      const names = [...listNames(row.list)];
      const to = row.index + (s === "up" ? -1 : 1);
      if (to < 0 || to >= names.length) return;
      const [moved] = names.splice(row.index, 1);
      if (moved === undefined) return;
      names.splice(to, 0, moved);
      if (setList(row.list, names)) pick(refId(row.list, to));
    }
  }
  function canStep(s: "up" | "down" | "indent" | "outdent"): boolean {
    const row = current.get();
    commands.get();
    if (row?.kind === "command") return store.canStepCommand(row.item.id, s);
    if (row?.kind === "ref" && (s === "up" || s === "down"))
      return s === "up" ? row.index > 0 : row.index < listNames(row.list).length - 1;
    return false;
  }
  /** Put a reference to the command `name` into `list` at `index`. */
  function addRef(list: ListRef, index: number, name: string): void {
    const names = listNames(list);
    if (name !== "separator" && names.includes(name)) {
      const command = byName(name);
      opts.onRejected(
        `${command?.text || name} is already in ${LIST_NAMES[list.kind]}. Drag it within the list to reorder.`,
      );
      return;
    }
    const at = Math.max(0, Math.min(names.length, index));
    setList(list, [...names.slice(0, at), name, ...names.slice(at)]);
  }
  /** The index among the top-level commands a drop at `index` among the
   *  commands of `group` means (the moving command already out). */
  function topIndexInGroup(group: string, index: number, moving: string): number {
    const gone = commandWithDescendants(commands.get(), [moving]);
    const rest = commands.get().filter((c) => !gone.has(c.id));
    const top = commandChildren(rest, null);
    const inGroup = top.filter((c) => c.group === group);
    if (index < inGroup.length) {
      const command = inGroup[index];
      if (command === undefined) throw new RangeError(`Missing command in group ${group}`);
      return top.indexOf(command);
    }
    const last = inGroup.at(-1);
    return last ? top.indexOf(last) + 1 : top.length;
  }

  function drop({ id, parent, index }: CommandsDrop): void {
    if (parent === null) return;
    const item = byId(id);
    const ref = parseRef(id);
    const intoList = parseList(parent);
    if (item) {
      if (intoList) {
        addRef(intoList, index, item.name);
        return;
      }
      if (parent.startsWith("g:")) {
        const group = parent.slice(2);
        // Filing under a group changes the command's own Group as it is placed:
        // one step, so one Undo puts back both.
        store.moveCommand(
          id,
          null,
          topIndexInGroup(group, index, id),
          item.group !== group ? group : undefined,
        );
        return;
      }
      if (byId(parent)) store.moveCommand(id, parent, index);
      return;
    }
    if (!ref) return;
    const names = listNames(ref.list);
    if (intoList) {
      const same = listId(intoList) === listId(ref.list);
      if (!same) {
        const name = names[ref.index];
        if (name === undefined) return;
        addRef(intoList, index, name);
        return;
      }
      // Within its list: the index counts the moving row already out.
      const moving = names[ref.index];
      if (moving === undefined) return;
      const rest = names.filter((_, i) => i !== ref.index);
      const at = Math.max(0, Math.min(rest.length, index));
      if (setList(ref.list, [...rest.slice(0, at), moving, ...rest.slice(at)]))
        pick(refId(ref.list, at));
      return;
    }
    // Dropped back on the commands: the reference is taken out of its list.
    if (parent.startsWith("g:") || byId(parent)) removeRef(ref.list, ref.index);
  }

  /** What the grid's commit does to the selected row. */
  function edit(key: string, value: string | boolean): void {
    const row = current.get();
    if (row?.kind === "command") {
      const message = store.setCommandProp(row.item.id, key as CommandPropKey, value);
      if (message) opts.onRejected(message);
    } else if (row?.kind === "list" && row.list.kind === "popup" && key === "name") {
      const message = store.renamePopup(row.list.id, String(value));
      if (message) opts.onRejected(message);
    } else if (row?.kind === "list" && row.list.kind === "toolbar" && key === "labels") {
      const labels = String(value) as FormToolbarSpec["labels"];
      attempt(() => store.setToolbar({ ...store.toolbar.get(), labels }));
    }
  }

  // ── Panel commands (not on the window) ──────────────────────────────────

  const isCommand = computed(() => currentCommand.get() !== null);
  const inList = computed(() => {
    const row = current.get();
    return row?.kind === "list" || row?.kind === "ref";
  });
  const actions: Record<CommandsEditorAction, Command> = {
    "add-command": new Command("commands.add-command", "Add Command")
      .icon("plus")
      .tooltip("Add Command")
      .onRun(add),
    "add-submenu": new Command("commands.add-submenu", "Add Submenu Command")
      .icon("section-plus")
      .tooltip("Add Submenu Command (inside the selected command)")
      .bindEnabled(isCommand)
      .onRun(addSubmenu),
    delete: new Command("commands.delete", "Delete")
      .icon("trash")
      .tooltip("Delete (a command, or a reference in a list)")
      .bindEnabled(
        computed(() => {
          const kind = current.get()?.kind;
          return kind === "command" || kind === "ref";
        }),
      )
      .onRun(remove),
    "move-up": new Command("commands.move-up", "Move Up")
      .icon("arrow-up")
      .tooltip("Move Up")
      .bindEnabled(computed(() => canStep("up")))
      .onRun(() => {
        step("up");
      }),
    "move-down": new Command("commands.move-down", "Move Down")
      .icon("arrow-down")
      .tooltip("Move Down")
      .bindEnabled(computed(() => canStep("down")))
      .onRun(() => {
        step("down");
      }),
    outdent: new Command("commands.outdent", "Outdent")
      .icon("arrow-left")
      .tooltip("Outdent (out of its submenu)")
      .bindEnabled(computed(() => canStep("outdent")))
      .onRun(() => {
        step("outdent");
      }),
    indent: new Command("commands.indent", "Indent")
      .icon("arrow-right")
      .tooltip("Indent (into the submenu above)")
      .bindEnabled(computed(() => canStep("indent")))
      .onRun(() => {
        step("indent");
      }),
    "view-code": new Command("commands.view-code", "View Code")
      .icon("script")
      .tooltip("View Code (the command's Run handler)")
      .bindEnabled(isCommand)
      .onRun(() => {
        const at = currentCommand.get();
        if (at) opts.viewCode(at.id);
      }),
    "add-separator": new Command("commands.add-separator", "Add Separator")
      .icon("minus")
      .tooltip("Add Separator (to the selected list)")
      .bindEnabled(inList)
      .onRun(addSeparator),
    "add-popup": new Command("commands.add-popup", "Add Popup")
      .icon("plus-box")
      .tooltip("Add Popup Menu")
      .onRun(addPopup),
    "delete-popup": new Command("commands.delete-popup", "Delete Popup")
      .icon("minus-box")
      .tooltip("Delete Popup Menu")
      .bindEnabled(computed(() => currentPopup.get() !== null))
      .onRun(deletePopup),
  };

  // ── Tree ────────────────────────────────────────────────────────────────

  // Containers start open; a branch the user closes stays closed.
  const collapsed = new Set<string>();
  const tree = new Tree()
    .grow()
    .minH(0)
    .ariaLabel("Commands")
    .onSelect((id) => {
      selected.set(id);
    })
    .onToggle((id, open) => {
      if (open) collapsed.delete(id);
      else collapsed.add(id);
    })
    .onRename((id, text) => {
      const popup = parseList(id);
      const message = byId(id)
        ? store.setCommandProp(id, "text", text)
        : popup?.kind === "popup"
          ? store.renamePopup(popup.id, text)
          : null;
      if (message) opts.onRejected(message);
    })
    .sortable({ topLevel: false })
    .onReorder((move) => {
      drop({ id: move.id, parent: move.parent, index: move.index });
    })
    .onKeys(({ key, preventDefault }) => {
      if (key === "Delete" || key === "Backspace") {
        const kind = current.get()?.kind;
        if (kind === "command" || kind === "ref") {
          preventDefault();
          remove();
        }
      }
    })
    .onContext((detail) => {
      if (detail.kind === "root") return;
      const menu = contextMenu(detail.id);
      if (menu) openContextMenu(detail.x, detail.y, menu, opts.environment());
    });

  /** The tree's right-click menu over the row `id` (selected first), or
   *  null when the row has none. */
  function contextMenu(id: string): Menu | null {
    selected.set(id);
    const row = current.get();
    const rows: Menu[] = [];
    if (row?.kind === "command") {
      const item = row.item;
      // A list already holding the command offers no second copy.
      const addTo = (label: string, list: ListRef) => {
        const names = listNames(list);
        return new Menu(label).enabled(!names.includes(item.name)).onClick(() => {
          addRef(list, names.length, item.name);
        });
      };
      rows.push(
        actions["view-code"].menuItem(),
        actions["add-submenu"].menuItem(),
        new Menu().separator(),
        addTo("Add to Title List", { kind: "title" }),
        addTo("Add to Toolbar", { kind: "toolbar" }),
        ...(store.popups.get().length
          ? [
              new Menu("Add to Popup").replaceItems(
                store.popups.get().map((p) => addTo(p.name, { kind: "popup", id: p.id })),
              ),
            ]
          : []),
        new Menu().separator(),
        actions.delete.menuItem(),
      );
    } else if (row?.kind === "ref") {
      rows.push(new Menu("Remove").icon("trash").onClick(remove));
    } else if (row?.kind === "list" && row.list.kind === "popup") {
      rows.push(actions["delete-popup"].menuItem());
    } else if (row?.kind === "list") {
      rows.push(actions["add-separator"].menuItem());
    } else if (row?.kind === "popups") {
      rows.push(actions["add-popup"].menuItem());
    } else return null;
    return new Menu().replaceItems(rows);
  }
  tree.own(
    effect(() => {
      const list = nodes.get();
      // Every branch open unless the user closed it.
      const open: string[] = [];
      const visit = (rows: readonly TreeNode[]) => {
        for (const row of rows)
          if (row.children) {
            if (!collapsed.has(row.id)) open.push(row.id);
            visit(row.children);
          }
      };
      visit(list);
      untrack(() => tree.nodes(list).expanded(open));
    }),
  );
  // The highlight follows the selection (and drops with a row that is gone).
  tree.own(
    effect(() => {
      const value = current.get() ? selected.get() : null;
      untrack(() => tree.value(value));
    }),
  );

  // ── Grid ────────────────────────────────────────────────────────────────

  const shortcutNote = computed(() => {
    const at = currentCommand.get();
    return at ? shortcutWarning(at.shortcut, commands.get(), at.id) : null;
  });
  const sections = computed((): readonly PropertySection[] => {
    const row = current.get();
    if (row?.kind === "command") return COMMAND_SPECS(shortcutNote.get());
    if (row?.kind === "list" && row.list.kind === "popup") return POPUP_SECTIONS;
    if (row?.kind === "list" && row.list.kind === "toolbar") return TOOLBAR_SECTIONS;
    return [];
  });
  const values = computed((): PropertyValues => {
    const row = current.get();
    if (row?.kind === "command") {
      const c = row.item;
      return {
        text: c.text,
        name: c.name,
        icon: c.icon ?? "",
        group: c.group,
        shortcut: c.shortcut ? formatShortcut(c.shortcut) : "",
        toggle: c.toggle,
        checked: c.checked,
        enabled: c.enabled,
        visible: c.visible,
        handler: c.handler ?? "",
        tag: c.tag,
      };
    }
    if (row?.kind === "list" && row.list.kind === "popup") {
      const id = row.list.id;
      return { name: store.popups.get().find((p) => p.id === id)?.name ?? "" };
    }
    if (row?.kind === "list" && row.list.kind === "toolbar")
      return { labels: store.toolbar.get().labels };
    return {};
  });
  // A command's Enabled, Checked, Text and Icon may follow a formula (F16 § 5):
  // a bound row shows its formula, and `=` or a click on it edits it.
  const bound = computed((): readonly PropertyBinding[] => {
    const c = currentCommand.get();
    return Object.entries(c?.binds ?? {}).map(([key, b]) => ({ key, formula: b.formula }));
  });
  const grid = new PropertyGrid({ persistKey: "wrench.commands-editor" })
    .bindSections(sections)
    .bindValues(values)
    .bindBound(bound)
    .onEditFormula((request) => {
      const c = untrack(() => currentCommand.get());
      if (c && COMMAND_BIND_KEYS.includes(request.key)) opts.editFormula?.(c.id, request);
    })
    .onEdit((change) => {
      // Text fields preview every keystroke; the model changes on commit.
      if (change.phase !== "commit") return;
      edit(change.key, typeof change.value === "boolean" ? change.value : String(change.value));
    });

  // ── Frame ───────────────────────────────────────────────────────────────

  const button = (id: CommandsEditorAction) => actions[id].toolButton();
  const toolbar = new Toolbar()
    .flexNone()
    .ariaLabel("Commands")
    .children([
      button("add-command"),
      button("add-submenu"),
      button("delete"),
      new ToolbarSeparator(),
      button("move-up"),
      button("move-down"),
      button("outdent"),
      button("indent"),
      new ToolbarSeparator(),
      button("add-separator"),
      button("add-popup"),
      button("delete-popup"),
      new ToolbarSeparator(),
      button("view-code"),
    ]);

  const split = new SplitView(tree, grid, {
    axis: "y",
    mode: "px",
    fixedPane: "b",
    defaultPx: 220,
    min: 120,
    max: 480,
    persistKey: "wrench.commands-editor.split",
  });
  const root = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .ariaLabel("Commands")
    .children([toolbar, split])
    .bindInert(computed(() => opts.locked.get()));
  return {
    root,
    tree,
    command: (id) => actions[id],
    select: pick,
    edit,
    drop,
    contextMenu,
  };
}
