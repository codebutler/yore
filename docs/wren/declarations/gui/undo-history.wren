// import "gui/undo-history" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A program's undo history as its window shows it: the History panel lists
// its steps, and Undo and Redo act on it.
class UndoHistory {
  // Makes an empty history.
  construct new()

  // Says what the history holds now: its steps and how many are applied.
  timeline as UndoHistoryTimeline

  // Says what the history holds now: its steps and how many are applied.
  timeline=(value as UndoHistoryTimeline)

  // Says what the history holds now: its steps and how many are applied.
  timeline(value as UndoHistoryTimeline) as UndoHistory

  // What the history holds now (a reactive read).
  getTimeline() as UndoHistoryTimeline

  // Whether a step can be undone: one is applied, and the steps can be used.
  canUndo() as Bool

  // Whether an undone step can be redone.
  canRedo() as Bool

  // Asks the program to undo the last step: its onUndo handlers run.
  undo()

  // Asks the program to redo the last undone step: its onRedo handlers run.
  redo()

  // Asks the program to apply exactly `position` steps: its onJumpTo handlers
  // run, when the steps can be used and `position` is one of them (0 to the
  // number of steps) other than the current one.
  jumpTo(position as Num)

  // Undo was asked for (the Undo command, its key, the History panel).
  onUndo(fn as Fn(UndoHistoryRequest))

  // Redo was asked for.
  onRedo(fn as Fn(UndoHistoryRequest))

  // A step was picked in the History panel: apply `e.position` steps.
  onJumpTo(fn as Fn(UndoHistoryJump))
}

// What a history holds now, as its window shows it.
class UndoHistoryTimeline {
  // Every step, oldest first: the applied ones, then the undone ones (the
  // nearest redo first).
  steps as List(of UndoHistoryStep)

  // How many steps are applied: 0 is the state the history starts from.
  position as Num

  // False while the steps cannot be used (a live collaboration). Default
  // true.
  enabled as Bool or Null

  // Why the history last started over (a reload), if it did.
  reset as UndoHistoryStep or Null

  // How many of the oldest steps were dropped. Default 0.
  dropped as Num or Null
}

// What `onUndo` and `onRedo` handlers are told.
class UndoHistoryRequest(of T as UndoHistory) {
  // The history asked.
  history as UndoHistory

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// The step the user picked in the History panel.
class UndoHistoryJump(of T as UndoHistory) {
  // The history asked.
  history as UndoHistory

  // How many steps should be applied.
  position as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// One step of a history: a stable id and what it did ("Add Ada").
class UndoHistoryStep {
  // Stays the step's while it moves between the applied and undone ends.
  id as Num

  // What the step did.
  label as String

  // A glyph for it (an icon name), if any.
  icon as String or Null
}
