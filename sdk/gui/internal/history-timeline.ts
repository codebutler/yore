// The value a document's undo history shows the History panel: its steps,
// oldest first, and how many of them are applied. Pure types — the history
// itself lives with the program (sdk/lib/history.ts builds one of these;
// Text derives one from its editor), and the `HistoryPanel` widget only ever
// receives this value, never the history object.

/** What a program attaches to a recorded step. A bare string is the label.
 *  `joins`: one that follows another of its name closely, with nothing between
 *  them, is the same step. */
export type HistoryLabel =
  | string
  | { readonly label: string; readonly icon?: string; readonly joins?: boolean };

/** The label of the state a history starts from. */
export const HISTORY_START_LABEL = "Open";

/** The label shown for a step recorded without one. */
export const UNLABELED_HISTORY_STEP = "Edit";

export interface HistoryTimelineStep {
  /** Stable for the step's lifetime, so a list row keeps its identity while
   *  the step moves between the undo and redo sides. */
  readonly id: number;
  readonly label: string;
  readonly icon?: string;
}

export interface HistoryTimeline {
  /** Every step, oldest first: the applied ones, then the undone ones (the
   *  nearest redo first). */
  readonly steps: readonly HistoryTimelineStep[];
  /** How many steps are applied — 0 is the state the history starts from. */
  readonly position: number;
  /** False while the program has history switched off (a live
   *  collaboration session): the steps stay visible but cannot be used. */
  readonly enabled: boolean;
  /** Why the history last started over, when it did — a reload, a canvas
   *  resize. Null while it still starts where the window opened. */
  readonly reset: HistoryTimelineStep | null;
  /** Oldest steps discarded by the history's length limit. */
  readonly dropped: number;
  /** When the steps start (the history opened or was cleared), epoch ms.
   *  Saved versions from before it are the document's older states. */
  readonly startedAt?: number;
}

export const EMPTY_HISTORY_TIMELINE: HistoryTimeline = {
  steps: [],
  position: 0,
  enabled: false,
  reset: null,
  dropped: 0,
};

/** Normalize a label argument to its parts (unlabeled → null). */
export function historyLabelParts(
  label: HistoryLabel | null | undefined,
): Exclude<HistoryLabel, string> | null {
  if (label == null) return null;
  if (typeof label === "string") return label ? { label } : null;
  return label.label ? label : null;
}
