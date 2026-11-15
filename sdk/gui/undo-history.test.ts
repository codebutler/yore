import { expect, test } from "bun:test";
import { UndoHistory } from "./undo-history.ts";

test("undo, redo and jumps are asked only when the steps allow them", () => {
  const asked: string[] = [];
  const steps = [
    { id: 1, label: "One" },
    { id: 2, label: "Two" },
  ];
  const history = new UndoHistory()
    .timeline({ steps, position: 1 })
    .onUndo((e) => void asked.push(`undo ${String(e.history === history)}`))
    .onRedo(() => void asked.push("redo"))
    .onJumpTo(
      (e) => void asked.push(`jump ${String(e.position)} ${String(e.history === history)}`),
    );
  history.jumpTo(2);
  history.jumpTo(1); // the current position
  history.jumpTo(3); // past the steps
  history.jumpTo(-1);
  history.jumpTo(0.5);
  history.undo();
  history.redo();
  expect(asked).toEqual(["jump 2 true", "undo true", "redo"]);
  // Steps that cannot be used (a live collaboration) take nothing.
  history.timeline({ steps, position: 1, enabled: false });
  history.undo();
  history.redo();
  history.jumpTo(0);
  expect(asked).toHaveLength(3);
  expect([history.canUndo(), history.canRedo()]).toEqual([false, false]);
});
