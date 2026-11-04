// A program's UndoHistory (`Window.history`) as its window's history: the
// window system installs it as the window's labeled history, so the History
// command and panel show its steps, and — on a window that shows no document
// (a document's Undo and Redo are its chrome's) — Undo and Redo act on it.
// The program keeps the history; nothing is mirrored here.

import { computed, effect, root, signal, untrack } from "../../../std/signal.ts";
import type { EditOperation, Window } from "../../../gui/toolkit.ts";
import type { UndoHistory } from "../../../gui/undo-history.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
import type { HistoryTimeline } from "../../../gui/internal/history-timeline.ts";
import { getWindowHistory, setWindowHistory, type WindowHistory } from "./window-policy-state.ts";

/** The window history an UndoHistory is: its reads and asks are the
 *  object's own. */
export function windowHistoryOf(history: UndoHistory): WindowHistory {
  const timeline = (): HistoryTimeline => {
    const t = history.getTimeline();
    return {
      steps: t.steps,
      position: t.position,
      enabled: t.enabled !== false,
      reset: t.reset ?? null,
      dropped: t.dropped ?? 0,
    };
  };
  return {
    canUndo: () => untrack(() => history.canUndo()),
    canRedo: () => untrack(() => history.canRedo()),
    undo: () => history.undo(),
    redo: () => history.redo(),
    timeline: () => untrack(timeline),
    jumpTo: (position) => history.jumpTo(position),
    subscribe: (listener) =>
      root((dispose) => {
        let first = true;
        effect(() => {
          history.getTimeline();
          if (first) first = false;
          else untrack(listener);
        });
        return dispose;
      }),
  };
}

/** Follow `win`'s UndoHistory: install it as the window's history while it
 *  has one, and give a window that shows no document Undo and Redo on it
 *  (bound the first time it has one). */
export function bindProgramHistory(win: Window): () => void {
  let installed: WindowHistory | null = null;
  let edits = false;
  let unbindEdits: () => void = () => {};
  // In a root of its own: the effect that installs a history re-runs, and
  // must not take the edit operations' binding with it.
  const bindEdits = () => {
    if (edits || frameSystem(win).isDocument()) return;
    edits = true;
    unbindEdits = root((dispose) => {
      bindEditsNow();
      return dispose;
    });
  };
  const bindEditsNow = () => {
    const operations = computed((): readonly EditOperation[] => {
      const h = win.getHistory();
      const out: EditOperation[] = [];
      if (h?.canUndo()) out.push("undo");
      if (h?.canRedo()) out.push("redo");
      return out;
    });
    win.bindEditOperations(operations);
    win.onEditCommand((operation) => {
      const h = untrack(() => win.getHistory());
      if (operation === "undo") h?.undo();
      else if (operation === "redo") h?.redo();
    });
  };
  return root((dispose) => {
    const current = signal<UndoHistory | null>(null);
    effect(() => {
      const h = win.getHistory();
      if (h === untrack(() => current.get())) return;
      current.set(h);
      untrack(() => {
        // Only the history this binding installed is replaced or removed.
        if (installed && getWindowHistory(win) === installed) setWindowHistory(win, null);
        installed = h ? windowHistoryOf(h) : null;
        if (installed) {
          setWindowHistory(win, installed);
          bindEdits();
        }
      });
    });
    return () => {
      dispose();
      unbindEdits();
      if (installed && getWindowHistory(win) === installed) setWindowHistory(win, null);
      installed = null;
    };
  });
}
