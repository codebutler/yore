// Find…, Find Next and Find Previous as window commands, acting on the
// editor that last had the focus.

import { required as requiredFixtureValue } from "../std/testing/required.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "./widget-kernel.ts";
import { CodeEditor, Window } from "./toolkit.ts";
import { findMenuItems, registerFindCommands } from "./code-editor-commands.ts";

/** An editor whose find calls are recorded instead of searched. */
function recordedEditor(name: string, calls: string[]): CodeEditor {
  const editor = new CodeEditor();
  editor.openSearch = () => (calls.push(`${name}:open`), editor);
  editor.findNext = () => (calls.push(`${name}:next`), editor);
  editor.findPrevious = () => (calls.push(`${name}:previous`), editor);
  return editor;
}

test("find commands act on their editor", () => {
  const calls: string[] = [];
  const win = new Window();
  const editor = recordedEditor("a", calls);
  win.child(editor);
  registerFindCommands(win, editor);
  const find = requiredFixtureValue(
    win.command("find.find"),
    'find commands act on their editor requires win.command("find.find")',
  );
  const next = requiredFixtureValue(
    win.command("find.next"),
    'find commands act on their editor requires win.command("find.next")',
  );
  const previous = requiredFixtureValue(
    win.command("find.previous"),
    'find commands act on their editor requires win.command("find.previous")',
  );
  expect([find.getLabel(), next.getLabel(), previous.getLabel()]).toEqual([
    "Find…",
    "Find Next",
    "Find Previous",
  ]);
  expect([find.getShortcut(), next.getShortcut(), previous.getShortcut()]).toEqual([
    "mod+f",
    "F3",
    "shift+F3",
  ]);
  for (const command of [find, next, previous]) expect(command.getGroup()).toBe("Edit");
  next.run();
  find.run();
  previous.run();
  expect(calls).toEqual(["a:next", "a:open", "a:previous"]);
  // The menu rows are the commands'.
  expect(findMenuItems(win).map((item) => item.getText())).toEqual([
    "Find…",
    "Find Next",
    "Find Previous",
  ]);
  findMenuItems(win)[1].click();
  expect(calls.at(-1)).toBe("a:next");
  win.dispose();
});

test("with several editors, find acts on the one that last had the focus", () => {
  const calls: string[] = [];
  const win = new Window();
  const a = recordedEditor("a", calls);
  const b = recordedEditor("b", calls);
  win.child(a).child(b);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(win).mount(renderer, "find");
  registerFindCommands(win, a);
  registerFindCommands(win, b);
  // One set of commands for the window.
  expect(win.commands().filter((c) => c.id === "find.next")).toHaveLength(1);
  const next = requiredFixtureValue(
    win.command("find.next"),
    'with several editors, find acts on the one that last had the focus requires win.command("find.next")',
  );
  next.run();
  renderer.emit({ type: "focus", id: b.id, focused: true });
  next.run();
  renderer.emit({ type: "focus", id: a.id, focused: true });
  next.run();
  // An editor that goes leaves the next one in line.
  a.dispose();
  next.run();
  expect(calls).toEqual(["a:next", "b:next", "a:next", "b:next"]);
  b.dispose();
  expect(next.isEnabled()).toBe(false);
  mounted.unmount();
  win.dispose();
});

test("a window with no find commands has no find rows", () => {
  expect(findMenuItems(new Window())).toEqual([]);
});
