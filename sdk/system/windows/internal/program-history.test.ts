import { requiredProperty as requiredFixtureProperty } from "../../../std/testing/required.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Window } from "../../../gui/internal/widgets/window.ts";
import { UndoHistory } from "../../../gui/undo-history.ts";
import { bindProgramHistory } from "./program-history.ts";
import { getWindowHistory, setWindowHistory } from "./window-policy-state.ts";

test("a program's UndoHistory is its window's history while it has one", () => {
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
    .onJumpTo((e) => void asked.push(`jump ${String(e.position)}`));
  expect(getWindowHistory(win)).toBeNull();
  win.undoHistory(history);
  const installed = requireFixture(
    getWindowHistory(win),
    "program-history.test.ts:22: expected getWindowHistory(win)",
  );
  expect(installed.timeline?.()).toMatchObject({ position: 1, enabled: true, dropped: 0 });
  expect([installed.canUndo(), installed.canRedo()]).toEqual([true, true]);
  installed.undo();
  expect(asked).toEqual(["undo"]);
  let heard = 0;
  const unsubscribe = requiredFixtureProperty(
    installed,
    "subscribe",
    "Missing test capability: subscribe",
  ).subscribe(() => heard++);
  history.timeline({ steps, position: 0 });
  expect(heard).toBe(1);
  requiredFixtureProperty(installed, "jumpTo", "Missing test capability: jumpTo").jumpTo(2);
  expect(asked).toEqual(["undo", "jump 2"]);
  unsubscribe();
  // Taken away, the window has none; unbound, the binding lets it go.
  win.undoHistory(null);
  expect(getWindowHistory(win)).toBeNull();
  win.undoHistory(history);
  stop();
  expect(getWindowHistory(win)).toBeNull();
});

test("a history the window got elsewhere (a document's) is left alone", () => {
  const win = new Window({ frame: { name: "doc" } });
  const stop = bindProgramHistory(win);
  const own = { canUndo: () => false, canRedo: () => false, undo() {}, redo() {} };
  setWindowHistory(win, own);
  win.undoHistory(null);
  expect(getWindowHistory(win)).toBe(own);
  stop();
  expect(getWindowHistory(win)).toBe(own);
});
