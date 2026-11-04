// Wrench run-time commands — pure, no DOM. A form's Commands-panel commands,
// toolbar slot, title list and popups are Wren over the generated toolkit
// (the prelude's commands_(), R4); what is here is what the run's host adds
// to the window after them: a tray
// Store's Undo / Redo (the window's edit operations; its History is the
// window system's `edit.history`). A tray Share's Share… (`form.share`) is
// emitted Wren (prelude.ts): a Command that shows the session's invite.

import { computed, signal, untrack, type ReadSignal } from "../../std/signal.ts";
import type { Command, EditOperation, Window } from "../../gui/toolkit.ts";
import type { ChordSample } from "../../gui/shortcuts.ts";
import type { HistoryTimeline } from "../../gui/internal/history-timeline.ts";
import type { WindowHistory } from "../../system/windows/internal/window-policy-state.ts";
import { matchesLiveCommandKey } from "../../gui/internal/key-hold-policy.ts";
import { WINDOW_HISTORY_COMMAND } from "../../system/windows/internal/history-command.ts";

/** A shared document's YoreLink… / Stop YoreLink command's id. Not the
 *  `<app>.share` the desktop's apps use: a made app's id is no command
 *  namespace of its own (its form's commands are bare names), and `doc.*`
 *  is the document system's, so the run window names it for what it shares. */
export const DOCUMENT_SHARE_COMMAND = "document.share";

/** Puts system commands at the end of the window's title list, after a
 *  rule when the form listed its own. */
export function appendTitleCommands(window: Window, ids: readonly string[]): void {
  if (!ids.length) return;
  const own = window.getTitleCommands();
  window.titleCommands([...own, ...(own.length ? ["separator"] : []), ...ids]);
}

/** What a tray Store's commands act on: its history, once it has posted. */
export interface StoreHistoryCommands {
  /** The Store's history arrived (or was replaced): Undo and Redo act on it
   *  from now on. */
  attach(history: StoreHistory): void;
}

/** The part of a window history the tray Store's commands read. */
export interface StoreHistory {
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): void;
  redo(): void;
  subscribe?(listener: () => void): () => void;
}

/**
 * A tray Store's Undo and Redo on its form's window: the window performs
 * them on the Store's history (its edit operations, so `edit.undo` /
 * `edit.redo` and their keys reach it, and a focused text field keeps its
 * own). The window's History (`edit.history`) shows the history once the
 * runtime gives it to the window. Disabled until the Store posts.
 */
export function addStoreHistoryCommands(window: Window): StoreHistoryCommands {
  const history = signal<StoreHistory | null>(null);
  const changes = signal(0);
  const bump = () => changes.set(untrack(() => changes.get()) + 1);
  const operations: ReadSignal<readonly EditOperation[]> = computed(() => {
    changes.get();
    const h = history.get();
    const out: EditOperation[] = [];
    if (h?.canUndo()) out.push("undo");
    if (h?.canRedo()) out.push("redo");
    return out;
  });
  window.bindEditOperations(operations);
  window.onEditCommand((operation) => {
    const h = untrack(() => history.get());
    if (!h) return;
    if (operation === "undo" && h.canUndo()) h.undo();
    else if (operation === "redo" && h.canRedo()) h.redo();
  });
  let unsubscribe: () => void = () => {};
  return {
    attach(next) {
      unsubscribe();
      unsubscribe = next.subscribe?.(bump) ?? (() => {});
      history.set(next);
      bump();
    },
  };
}

/** How a desktop visual's form (a wallpaper) takes a key from the desktop:
 *  "all" — its KeyDown/KeyUp handlers, its Default/Cancel buttons and its
 *  commands' keys, while no window is active (the desktop has the focus);
 *  "form" — while a window is active, only what its own KeyDown/KeyUp
 *  handlers opted it into (its buttons too, as before), never its
 *  commands; "none" — nothing: a window is active and the form only has
 *  command keys, which are never taken from inside a window. */
export type DesktopKeyRoute = "all" | "form" | "none";

/** The route a key takes to a desktop visual's form now. */
export function desktopKeyRoute(handlesKeys: boolean, windowActive: boolean): DesktopKeyRoute {
  if (!windowActive) return "all";
  return handlesKeys ? "form" : "none";
}

/** A wallpaper leaves desktop icons' Enter and Escape alone unless its form
 *  handles keys or a live command claims this exact chord. */
export function desktopVisualTakesKey(
  handlesKeys: boolean,
  windowActive: boolean,
  commands: readonly Command[],
  sample: ChordSample,
): boolean {
  return (
    desktopKeyRoute(handlesKeys, windowActive) !== "none" &&
    (handlesKeys || matchesLiveCommandKey(commands, sample))
  );
}

/** A tray Store's step, sent back to the program (the History panel's and
 *  Undo / Redo's). */
export type StoreStep = "undo" | "redo" | "jumpTo";

/** What a form's tray commands need from the run that hosts them. */
export interface FormTrayHooks {
  /** Run a Store's undo, redo or jumpTo in the program, which posts the
   *  next timeline. */
  step(trayId: string, op: StoreStep, arg: number | null): void;
}

/** A form's tray commands, across its loads. The Store's history mirror is
 *  the form's; the commands are made on each load's window and go with it. */
export interface FormTray {
  /** The form loaded on `window`: the Store's commands (not on a document
   *  window, whose history is the document's). Returns the ids, for the
   *  title list: the window's Undo, Redo and History (which the window
   *  system gives every program window, sheets included). */
  install(window: Window, opts?: { readonly document?: boolean }): string[];
  /** A Store posted its history (the form's first Store: one History panel
   *  per window, a second Store's posts are not shown). */
  postHistory(trayId: string, timeline: HistoryTimeline): void;
  /** The first Store's history, as the window's (the History panel), or
   *  null until it posts. */
  history(): WindowHistory | null;
  /** The form unloaded: the history starts over when it loads again. */
  unload(): void;
}

/** A tray Store's history as the page holds it (F16 § 10.5): the program
 *  posts the timeline after every change; undo, redo and jumpTo go back to
 *  it, and it answers with the next timeline. */
interface StoreMirror {
  readonly trayId: string;
  timeline: HistoryTimeline;
  readonly history: WindowHistory;
}

/** A form's tray commands for a form whose tray has a Store (`store`) —
 *  what runtime.ts and the test program host share. */
export function formTray(tray: { readonly store: boolean }, hooks: FormTrayHooks): FormTray {
  let mirror: StoreMirror | null = null;
  const listeners = new Set<() => void>();
  let commands: StoreHistoryCommands | null = null;
  return {
    install(window, opts = {}) {
      const ids: string[] = [];
      commands = null;
      if (tray.store && !opts.document) {
        commands = addStoreHistoryCommands(window);
        if (mirror) commands.attach(mirror.history);
        ids.push("edit.undo", "edit.redo", WINDOW_HISTORY_COMMAND);
      }
      return ids;
    },
    postHistory(trayId, timeline) {
      if (mirror && mirror.trayId !== trayId) return;
      if (mirror) mirror.timeline = timeline;
      else {
        const step = (op: StoreStep, arg: number | null = null) => hooks.step(trayId, op, arg);
        const made: StoreMirror = {
          trayId,
          timeline,
          history: {
            canUndo: () => made.timeline.position > 0,
            canRedo: () => made.timeline.position < made.timeline.steps.length,
            undo: () => step("undo"),
            redo: () => step("redo"),
            timeline: () => made.timeline,
            jumpTo: (position) => step("jumpTo", position),
            subscribe: (listener) => {
              listeners.add(listener);
              return () => void listeners.delete(listener);
            },
          },
        };
        mirror = made;
        commands?.attach(made.history);
      }
      for (const listener of Array.from(listeners)) listener();
    },
    history: () => mirror?.history ?? null,
    unload() {
      mirror = null;
      commands = null;
      listeners.clear();
    },
  };
}
