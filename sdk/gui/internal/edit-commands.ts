// edit-commands.ts — the standard editing commands every app window carries:
// Undo, Redo, Cut, Copy, Paste and Select All (`edit.undo` … `edit.select-all`,
// group "Edit", the platform's standard chords). An app declares none of
// them. Each goes to whatever has the focus: the focused widget, or the
// nearest widget around it, that declares the operation (`editOperations`;
// text fields and editors declare their own), else the window itself, else
// — Undo and Redo — the window's UndoHistory (`Window.undoHistory`); with
// no taker it is greyed out.
//
// The focus is the window's last focus owner, not the live one: opening the
// Command Palette moves the focus into the palette's own field, and Copy
// must still name the field the user was in (the palette gives the focus
// back before it runs a command). A text field keeps its editing keys (⌘C,
// ⌘Z…) for itself, so a chord here runs only when nothing focused answers it.

import { computed, effect, root, signal, untrack, type Dispose } from "../../std/signal.ts";
import { Command } from "../commands.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import { EDIT_OPERATIONS, claimsEditingKeys, editChords } from "./edit-operations.ts";
import { inputRoutingScopeFor } from "./input-routing-scope.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { Widget, runEditOperation, type EditOperation } from "./widgets/widget.ts";
import { windowSystem, type Window } from "./widgets/window.ts";

/** The group the standard editing commands are filed under. */
export const EDIT_COMMAND_GROUP = "Edit";

/** Each operation's command: its label and glyph. */
const EDIT_COMMANDS: Readonly<Record<EditOperation, { label: string; icon: string }>> = {
  undo: { label: "Undo", icon: "undo" },
  redo: { label: "Redo", icon: "redo" },
  cut: { label: "Cut", icon: "cut" },
  copy: { label: "Copy", icon: "copy" },
  paste: { label: "Paste", icon: "clipboard" },
  "select-all": { label: "Select All", icon: "square-dashed-cursor" },
};

/** The operations a text field's own history answers. */
const HISTORY: readonly EditOperation[] = ["undo", "redo"];

/** The command id of an editing operation (`edit.copy`). */
export function editCommandId(operation: EditOperation): string {
  return `edit.${operation}`;
}

/** The widget inside `win` with this id, or null. */
function findInWindow(win: Window, id: WidgetNode["id"]): WidgetNode | null {
  const visit = (node: WidgetNode): WidgetNode | null => {
    if (node.id === id) return node;
    for (const child of node.childNodes) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };
  return visit(win);
}

/**
 * Adds the standard editing commands to a mounted window, in palette order.
 * Their enabled state follows the focus and what its taker declares; the
 * returned disposer stops following and removes them. The window system
 * calls it for every app window (never a dialog, sheet or alert).
 */
export function addEditCommands(win: Window): Dispose {
  const environment = widgetKernel(win).environment;
  if (!environment) throw new Error("addEditCommands needs a mounted window");
  const scope = inputRoutingScopeFor(environment);
  const stops: Dispose[] = [];

  // The window's last focus owner (null: the focus was on its frame, or
  // nothing inside it has had the focus yet).
  const focused = signal<WidgetNode | null>(null);
  stops.push(
    effect(() => {
      const owner = scope.focus.watchCurrent();
      untrack(() => {
        const root = win._root;
        if (owner && root && Object.is(owner.root, root)) {
          focused.set(findInWindow(win, owner.id));
          return;
        }
        // The focus left the window: keep its last owner while it lives.
        const last = focused.get();
        if (last && (last.lifecycle !== "mounted" || last._root !== root)) focused.set(null);
      });
    }),
  );

  /** Who performs each operation now: for each, the first widget from the
   *  focus out to the window that declares it, or null. Undo and Redo stop
   *  at a text field or editor (`claimsEditingKeys`): its history is the
   *  one ⌘Z undoes, so a field without one (a DOM input) leaves them
   *  disabled rather than undoing the document around it. One walk per
   *  change, read by every command. */
  const takersNow = (): ReadonlyMap<EditOperation, Widget | "history"> => {
    const takers = new Map<EditOperation, Widget | "history">();
    // Operations no widget further out may take.
    const closed = new Set<EditOperation>();
    const visit = (widget: Widget) => {
      const declared = widget.getEditOperations();
      for (const operation of EDIT_OPERATIONS)
        if (!takers.has(operation) && !closed.has(operation) && declared.includes(operation))
          takers.set(operation, widget);
      // A field's own history ends the walk for Undo and Redo.
      if (claimsEditingKeys(widget)) for (const operation of HISTORY) closed.add(operation);
    };
    let node = focused.get();
    if (node && node.lifecycle !== "mounted") node = null;
    for (let at = node; at && at !== win; at = at.parent) if (at instanceof Widget) visit(at);
    visit(win);
    // Nothing focused, nor the window, takes Undo or Redo: the window's
    // UndoHistory does (a program's own model history), if it can.
    const history = win.getUndoHistory();
    if (history) {
      if (!takers.has("undo") && !closed.has("undo") && history.canUndo())
        takers.set("undo", "history");
      if (!takers.has("redo") && !closed.has("redo") && history.canRedo())
        takers.set("redo", "history");
    }
    return takers;
  };

  const commands: Command[] = [];
  root((dispose) => {
    stops.push(dispose);
    const takers = computed(takersNow);
    for (const operation of EDIT_OPERATIONS) {
      const { label, icon } = EDIT_COMMANDS[operation];
      const chords = editChords(operation);
      const command = new Command(editCommandId(operation), label)
        .icon(icon)
        .group(EDIT_COMMAND_GROUP)
        .shortcut(chords[0] ?? null, ...chords.slice(1))
        .onRun(() => {
          const taker = untrack(() => takers.get().get(operation));
          if (taker === "history") {
            const history = untrack(() => win.getUndoHistory());
            if (operation === "undo") history?.undo();
            else if (operation === "redo") history?.redo();
          } else if (taker) runEditOperation(taker, operation);
        });
      effect(() => void command.enabled(takers.get().has(operation)));
      commands.push(command);
    }
  });
  for (const command of commands) windowSystem(win).addCommand(command);
  return () => {
    for (const stop of stops.splice(0)) stop();
    for (const command of commands)
      if (win.command(command.id) === command) win.removeCommand(command.id);
  };
}
