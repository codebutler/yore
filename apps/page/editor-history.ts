import type { HistoryTimeline } from "../../sdk/lib/history.ts";

interface Source {
  history(): {
    readonly undo: readonly { readonly id: number; readonly label: string }[];
    readonly redo: readonly { readonly id: number; readonly label: string }[];
  } | null;
  historyAction(action: "undo" | "redo"): Promise<string>;
}

/** Window history over the shared editor, without a second snapshot stack. */
export function pageEditorHistory(
  source: Source,
  enabled: () => boolean,
  failed: (error: unknown) => void,
) {
  const listeners = new Set<() => void>();
  const startedAt = Date.now();
  const read = () => {
    const history = source.history();
    if (!history) throw new Error("Page shared history owner is unavailable");
    return history;
  };
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const run = (action: "undo" | "redo") => {
    if (!enabled()) return;
    void source.historyAction(action).then(changed, failed);
  };
  return {
    changed,
    isEnabled: enabled,
    canUndo: () => enabled() && read().undo.length > 0,
    canRedo: () => enabled() && read().redo.length > 0,
    undo: () => {
      run("undo");
    },
    redo: () => {
      run("redo");
    },
    timeline(): HistoryTimeline {
      const { undo, redo } = read();
      return {
        steps: [...undo, ...redo],
        position: undo.length,
        enabled: enabled(),
        reset: null,
        dropped: 0,
        startedAt,
      };
    },
    jumpTo(position: number) {
      if (!enabled()) return;
      const { undo, redo } = read();
      if (!Number.isInteger(position) || position < 0 || position > undo.length + redo.length)
        throw new Error("Invalid Page history position");
      for (let index = undo.length; index > position; index--) run("undo");
      for (let index = undo.length; index < position; index++) run("redo");
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
