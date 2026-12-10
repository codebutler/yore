// undo-history.ts — UndoHistory, a program's undo history as its window
// shows it: the steps and how many are applied (a value the program keeps
// up to date), and what the user asks of it (undo, redo, a jump), which the
// program's own handlers do.

/**
 * A program's undo history as its window shows it: the History panel lists
 * its steps, and Undo and Redo act on it.
 *
 * The program keeps the history itself (a model's own undo stack) and tells
 * this object what it holds now with `timeline` — the steps, oldest first,
 * and how many are applied. What the user asks for comes back as events:
 * `onUndo`, `onRedo` and `onJumpTo` (a step picked in the History panel).
 * Give it to a window with `Window.undoHistory`.
 *
 * @example
 * ```wren
 * import "gui/undo-history" for UndoHistory
 * var steps = [{"id": 1, "label": "Add Ada"}]
 * var history = UndoHistory.new().timeline({"steps": steps, "position": 1})
 * history.onUndo {|e| System.print("undo") }
 * System.print(history.canUndo()) //> true
 * history.undo() //> undo
 * ```
 *
 * @example
 * ```ts
 * import { UndoHistory } from "../../sdk/gui/undo-history.ts";
 * const history = new UndoHistory().timeline({ steps: [{ id: 1, label: "Add" }], position: 1 });
 * history.onUndo(() => console.log("undo"));
 * window.undoHistory(history);
 * ```
 *
 * @wren-service
 */

import { signal, untrack } from "../std/signal.ts";
import { Listeners } from "./internal/listeners.ts";

/** One step of a history: a stable id and what it did ("Add Ada"). */
export interface UndoHistoryStep {
  /** Stays the step's while it moves between the applied and undone ends. */
  readonly id: number;
  /** What the step did. */
  readonly label: string;
  /** A glyph for it (an icon name), if any. */
  readonly icon?: string;
}

/** What a history holds now, as its window shows it. */
export interface UndoHistoryTimeline {
  /** Every step, oldest first: the applied ones, then the undone ones (the
   *  nearest redo first). */
  readonly steps: readonly UndoHistoryStep[];
  /** How many steps are applied: 0 is the state the history starts from. */
  readonly position: number;
  /** False while the steps cannot be used (a live collaboration). Default true. */
  readonly enabled?: boolean;
  /** Why the history last started over (a reload), if it did. */
  readonly reset?: UndoHistoryStep | null;
  /** How many of the oldest steps were dropped. Default 0. */
  readonly dropped?: number;
}

/** The step the user picked in the History panel. */
export interface UndoHistoryJump {
  /** The history asked. */
  readonly history: UndoHistory;
  /** How many steps should be applied. */
  readonly position: number;
}

/** What `onUndo` and `onRedo` handlers are told. */
export interface UndoHistoryRequest {
  /** The history asked. */
  readonly history: UndoHistory;
}

/** A program's undo history as its window shows it. */
export class UndoHistory {
  readonly #timeline = signal<UndoHistoryTimeline>({ steps: [], position: 0 });
  readonly #undo = new Listeners<(e: UndoHistoryRequest) => void>();
  readonly #redo = new Listeners<(e: UndoHistoryRequest) => void>();
  readonly #jump = new Listeners<(e: UndoHistoryJump) => void>();

  /** Makes an empty history. */
  // The explicit documented constructor is part of the generated Wren factory surface.
  // oxlint-disable-next-line no-useless-constructor
  constructor() {}

  /** Says what the history holds now: its steps and how many are applied. */
  timeline(value: UndoHistoryTimeline): this {
    this.#timeline.set(value);
    return this;
  }

  /** What the history holds now (a reactive read). */
  getTimeline(): UndoHistoryTimeline {
    return this.#timeline.get();
  }

  /** Whether a step can be undone: one is applied, and the steps can be used. */
  canUndo(): boolean {
    const t = this.#timeline.get();
    return t.enabled !== false && t.position > 0;
  }

  /** Whether an undone step can be redone. */
  canRedo(): boolean {
    const t = this.#timeline.get();
    return t.enabled !== false && t.position < t.steps.length;
  }

  /** Asks the program to undo the last step: its onUndo handlers run. */
  undo(): void {
    if (!untrack(() => this.canUndo())) return;
    for (const fn of this.#undo.values()) fn({ history: this });
  }

  /** Asks the program to redo the last undone step: its onRedo handlers run. */
  redo(): void {
    if (!untrack(() => this.canRedo())) return;
    for (const fn of this.#redo.values()) fn({ history: this });
  }

  /** Asks the program to apply exactly `position` steps: its onJumpTo
   *  handlers run, when the steps can be used and `position` is one of them
   *  (0 to the number of steps) other than the current one. */
  jumpTo(position: number): void {
    const t = untrack(() => this.#timeline.get());
    if (t.enabled === false || !Number.isInteger(position)) return;
    if (position < 0 || position > t.steps.length || position === t.position) return;
    for (const fn of this.#jump.values()) fn({ history: this, position });
  }

  /** Undo was asked for (the Undo command, its key, the History panel). */
  onUndo(handler: (e: UndoHistoryRequest) => void): this {
    this.#undo.add(handler);
    return this;
  }

  /** Redo was asked for. */
  onRedo(handler: (e: UndoHistoryRequest) => void): this {
    this.#redo.add(handler);
    return this;
  }

  /** A step was picked in the History panel: apply `e.position` steps. */
  onJumpTo(handler: (e: UndoHistoryJump) => void): this {
    this.#jump.add(handler);
    return this;
  }
}
