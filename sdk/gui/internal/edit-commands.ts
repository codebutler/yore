// edit-commands.ts — the standard editing commands every app window carries:
// Undo, Redo, Cut, Copy, Paste and Select All (`edit.undo` … `edit.select-all`,
// group "Edit", the platform's standard chords). An app declares none of
// them. Each goes to whatever has the focus: the focused widget, or the
// nearest widget around it, that declares the operation (`editOperations`;
// text fields and editors declare their own), else the window itself; with
// no taker it is greyed out.
//
// The focus is the window's last focus owner, not the live one: opening the
// Command Palette moves the focus into the palette's own field, and Copy
// must still name the field the user was in (the palette gives the focus
// back before it runs a command). A text field keeps its editing keys (⌘C,
// ⌘Z…) for itself, so a chord here runs only when nothing focused answers it.

import { effect, signal, untrack, type Dispose } from "../../std/signal.ts";
import { Command } from "../commands.ts";
import { standardChord } from "../shortcuts.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import { EDIT_OPERATIONS } from "./edit-operations.ts";
import { inputRoutingScopeFor } from "./input-routing-scope.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { Widget, runEditOperation, type EditOperation } from "./widgets/widget.ts";
import type { Window } from "./widgets/window.ts";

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
        if (owner && root && owner.root === root) {
          focused.set(findInWindow(win, owner.id));
          return;
        }
        // The focus left the window: keep its last owner while it lives.
        const last = focused.get();
        if (last && (last.lifecycle !== "mounted" || last._root !== root)) focused.set(null);
      });
    }),
  );

  /** Who performs `operation` now: the first widget from the focus out to
   *  the window that declares it, or null. A reactive read. */
  const takerOf = (operation: EditOperation): Widget | null => {
    let node = focused.get();
    if (node && node.lifecycle !== "mounted") node = null;
    for (let at = node; at && at !== win; at = at.parent)
      if (at instanceof Widget && at.getEditOperations().includes(operation)) return at;
    return win.getEditOperations().includes(operation) ? win : null;
  };

  const commands: Command[] = [];
  for (const operation of EDIT_OPERATIONS) {
    const { label, icon } = EDIT_COMMANDS[operation];
    const command = new Command(editCommandId(operation), label)
      .icon(icon)
      .group(EDIT_COMMAND_GROUP)
      .shortcut(standardChord(operation))
      .onRun(() => {
        const taker = untrack(() => takerOf(operation));
        if (taker) runEditOperation(taker, operation);
      });
    stops.push(effect(() => void command.enabled(takerOf(operation) !== null)));
    commands.push(command);
  }
  for (const command of commands) win.addCommand(command);
  return () => {
    for (const stop of stops.splice(0)) stop();
    for (const command of commands)
      if (win.command(command.id) === command) win.removeCommand(command.id);
  };
}
