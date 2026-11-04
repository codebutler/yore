import { expect, test } from "bun:test";
import { Window } from "../../../gui/internal/widgets/window.ts";
import { runEditOperation } from "../../../gui/internal/widgets/widget.ts";
import { UndoHistory } from "../../../gui/undo-history.ts";
import { bindProgramHistory } from "./program-history.ts";
import { getWindowHistory } from "./window-policy-state.ts";

test("a program's UndoHistory is its window's history: History, Undo and Redo follow it", () => {
  const win = new Window({ frame: { name: "store" } });
  const stop = bindProgramHistory(win);
  const asked: string[] = [];
  const steps = [
    { id: 1, label: "Add Ada" },
    { id: 2, label: "Add Grace" },
  ];
  const history = new UndoHistory()
    .timeline({ steps, position: 1 })
    .onUndo(() => void asked.push("undo"))
    .onRedo(() => void asked.push("redo"))
    .onJumpTo((e) => void asked.push(`jump ${e.position}`));
  expect(getWindowHistory(win)).toBeNull();
  win.history(history);
  const installed = getWindowHistory(win)!;
  expect(installed.timeline?.()).toMatchObject({ position: 1, enabled: true, dropped: 0 });
  expect(win.getEditOperations()).toEqual(["undo", "redo"]);
  // The window's Undo asks the program; the program says what it holds now.
  runEditOperation(win, "undo");
  expect(asked).toEqual(["undo"]);
  let heard = 0;
  const unsubscribe = installed.subscribe!(() => heard++);
  history.timeline({ steps, position: 0 });
  expect(heard).toBe(1);
  expect(win.getEditOperations()).toEqual(["redo"]);
  installed.jumpTo!(2);
  expect(asked).toEqual(["undo", "jump 2"]);
  unsubscribe();
  // Taken away, the window has none; unbound, the binding lets it go.
  win.history(null);
  expect(getWindowHistory(win)).toBeNull();
  expect(win.getEditOperations()).toEqual([]);
  win.history(history);
  stop();
  expect(getWindowHistory(win)).toBeNull();
});
