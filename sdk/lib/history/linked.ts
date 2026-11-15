// Linked history steps — one user action that lands in SEVERAL histories
// (a rename across a project's files) undone and redone as one. Pure logic,
// no DOM, bun-tested (linked-history.test.ts).
//
// Each touched file keeps its own undo history (a code editor's, a form's
// model history), and the rename records ONE labeled step in each of them, so
// every history's own timeline shows "Rename a → b" where it happened. A
// LinkedSteps registry remembers which steps belong together, and moves ALL
// of them when one moves: undo in any file restores every file. Two doors
// lead there. `wrap(h)` returns a history whose undo/redo/jumpTo move the
// group directly (the window's Undo, the History panel). And every member
// history is subscribed, so a step undone behind the registry's back — a code
// editor's own ⌘Z keymap, which runs before the window sees the key — brings
// the others along on the next microtask (after the editor's update ends).
//
// A file with no history of its own (a module whose code tab is closed) joins
// as a VALUE member: it is restored by writing its text back — but only while
// it still holds exactly what the step left, so nothing typed since is lost.
// A history member moves only while its step is the one it would undo (or
// redo) next; if the user has edited that file since, it is left as it is and
// the step reports what it could not move (`lastSkipped`, and `onSkipped` —
// the app shows it: a silent partial undo reads as a bug).
//
// Members move in `order` (ascending) both ways: Wrench moves the code before
// the form's model, because the model's own restore renames handler
// declarations after the name it lands on (store.ts followNames), which is a
// no-op only once the code is back.
//
// `localStorage["yore.history.linkDebug"]="1"` traces every group move as
// `[linked-history]` lines.

import type { HistoryTimeline } from "../../gui/internal/history-timeline.ts";
import { readLocalStorage } from "../../platform/storage.ts";

function dbg(...args: unknown[]): void {
  if (readLocalStorage("yore.history.linkDebug") === "1")
    console.debug("[linked-history]", ...args);
}

/** What a linked step needs of a history (undo-history.ts, y-history.ts and
 *  editorHistory all have it). */
export interface LinkableHistory {
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): unknown;
  redo(): unknown;
  timeline(): HistoryTimeline;
  jumpTo?(position: number): unknown;
  /** Told of every change (all the histories here have it). */
  subscribe?(fn: () => void): () => void;
}

export type LinkedMember =
  /** A history holding the step as `stepId`. `fallback` restores by value
   *  when the step is gone (its editor was closed, its history trimmed). */
  | {
      readonly history: LinkableHistory;
      readonly stepId: number;
      readonly order?: number;
      readonly fallback?: ValueFallback;
    }
  /** A value with no history: restore `before` while it still reads `after`. */
  | {
      readonly value: { get(): string; set(text: string): void };
      readonly before: string;
      readonly after: string;
      /** Where it is, for `lastSkipped` ("Contacts"). */
      readonly label: string;
      readonly order?: number;
    };

interface ValueFallback {
  readonly value: { get(): string; set(text: string): void };
  readonly before: string;
  readonly after: string;
  readonly label: string;
}

/** Restore by value, only while it still reads what the other side left. */
function moveValue(m: ValueFallback, undo: boolean, skipped: string[]): void {
  const from = undo ? m.after : m.before;
  if (m.value.get() === from) m.value.set(undo ? m.before : m.after);
  else if (m.value.get() !== (undo ? m.before : m.after)) skipped.push(m.label);
}

interface Group {
  readonly label: string;
  readonly members: readonly LinkedMember[];
  applied: boolean;
  readonly unsubscribe: readonly (() => void)[];
}

export interface LinkedSteps {
  /** Register a step that landed in every member. */
  link(label: string, members: readonly LinkedMember[]): void;
  /** `history` with its linked steps moving together. The same wrapper is
   *  returned for the same history. */
  wrap<H extends LinkableHistory>(history: H): H;
  /** The members the last group move could not move (edited since). */
  lastSkipped(): readonly string[];
}

const topApplied = (h: LinkableHistory) => {
  const t = h.timeline();
  return t.position > 0 ? (t.steps[t.position - 1]?.id ?? null) : null;
};
const nextRedo = (h: LinkableHistory) => {
  const t = h.timeline();
  return t.steps[t.position]?.id ?? null;
};
/** Where a step is: applied, undone (on the redo side), or gone. */
const sideOf = (h: LinkableHistory, stepId: number): "applied" | "undone" | "gone" => {
  const t = h.timeline();
  const at = t.steps.findIndex((s) => s.id === stepId);
  return at < 0 ? "gone" : at < t.position ? "applied" : "undone";
};

export interface LinkedStepsOptions {
  readonly max?: number;
  /** A group move left members as they were (edited since): their labels,
   *  the step's label, and which way it moved. */
  readonly onSkipped?: (skipped: readonly string[], label: string, undo: boolean) => void;
}

export function createLinkedSteps(opts: LinkedStepsOptions = {}): LinkedSteps {
  const max = opts.max ?? 50;
  const groups: Group[] = [];
  const wrappers = new WeakMap<LinkableHistory, LinkableHistory>();
  let skipped: string[] = [];
  let moving = false;

  /** Whether any linked step lives in `history` — a history in none is
   *  passed straight through, without reading its timeline. */
  function linkedIn(history: LinkableHistory): boolean {
    return groups.some((g) => g.members.some((m) => "history" in m && m.history === history));
  }

  function groupAt(history: LinkableHistory, stepId: number | null): Group | null {
    if (stepId === null) return null;
    for (const g of groups)
      if (g.members.some((m) => "history" in m && m.history === history && m.stepId === stepId))
        return g;
    return null;
  }

  function move(g: Group, undo: boolean): void {
    moving = true;
    skipped = [];
    try {
      const members = [...g.members].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      for (const m of members) {
        if ("history" in m) {
          const at = undo ? topApplied(m.history) : nextRedo(m.history);
          const side = sideOf(m.history, m.stepId);
          if (at === m.stepId) {
            if (undo) m.history.undo();
            else m.history.redo();
          } else if (side === "gone" && m.fallback) {
            moveValue(m.fallback, undo, skipped);
          } else if (side !== (undo ? "undone" : "applied")) {
            // Already moved (the editor's own undo started this) is fine;
            // edited since is not.
            skipped.push(m.fallback?.label ?? `step ${String(m.stepId)}`);
          }
        } else moveValue(m, undo, skipped);
      }
      g.applied = !undo;
      dbg(undo ? "undo" : "redo", g.label, { members: g.members.length, skipped });
    } finally {
      moving = false;
    }
    if (skipped.length) opts.onSkipped?.(skipped, g.label, undo);
  }

  function wrap<H extends LinkableHistory>(history: H): H {
    const known = wrappers.get(history);
    if (known) return known as H;
    const undo = () => {
      if (moving || !linkedIn(history)) return history.undo();
      const g = groupAt(history, topApplied(history));
      if (g?.applied) {
        move(g, true);
        return;
      }
      return history.undo();
    };
    const redo = () => {
      if (moving || !linkedIn(history)) return history.redo();
      const g = groupAt(history, nextRedo(history));
      if (g && !g.applied) {
        move(g, false);
        return;
      }
      return history.redo();
    };
    const wrapped = {
      ...history,
      undo,
      redo,
      jumpTo(position: number) {
        if (!linkedIn(history)) return history.jumpTo?.(position);
        const t = history.timeline();
        const lo = Math.min(position, t.position);
        const hi = Math.max(position, t.position);
        const crosses = t.steps.slice(lo, hi).some((s) => groupAt(history, s.id));
        if (!crosses && history.jumpTo) return history.jumpTo(position);
        // Step by step, so a linked step moves its group.
        for (let guard = 0; guard < 1000; guard++) {
          const now = history.timeline().position;
          if (now === position) break;
          if (now > position) undo();
          else redo();
          if (history.timeline().position === now) break;
        }
        return undefined;
      },
    };
    wrappers.set(history, wrapped);
    return wrapped as H;
  }

  /** A member moved on its own: bring the group along (after the change
   *  that told us has finished). */
  function followed(g: Group): void {
    if (moving || !groups.includes(g)) return;
    for (const m of g.members) {
      if (!("history" in m)) continue;
      const side = sideOf(m.history, m.stepId);
      if (g.applied && side === "undone") {
        queueMicrotask(() => {
          if (g.applied && groups.includes(g)) move(g, true);
        });
        return;
      }
      if (!g.applied && side === "applied") {
        queueMicrotask(() => {
          if (!g.applied && groups.includes(g)) move(g, false);
        });
        return;
      }
    }
  }

  return {
    link(label, members) {
      if (members.length === 0) return;
      const unsubscribe: (() => void)[] = [];
      const group: Group = { label, members, applied: true, unsubscribe };
      for (const m of members)
        if ("history" in m && m.history.subscribe)
          unsubscribe.push(
            m.history.subscribe(() => {
              followed(group);
            }),
          );
      groups.push(group);
      if (groups.length > max) {
        const oldest = groups.shift();
        if (oldest) for (const off of oldest.unsubscribe) off();
      }
      dbg(
        "link",
        label,
        members.map((m) => ("history" in m ? m.stepId : m.label)),
      );
    },
    wrap,
    lastSkipped: () => skipped,
  };
}

/** The id of the step a history would undo next, or null. */
export function lastStepId(history: LinkableHistory): number | null {
  return topApplied(history);
}
