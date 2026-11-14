import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { RichEditingSession } from "./session.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
const source = '<table><tr><td id="empty"></td><td>neighbor</td></tr></table>';
const cellPoint = { path: [0, 0, 0, 0], offset: 0 };
function open() {
  const owner = new RichEditingSession(source, { policy: wordProcessorPolicy(() => false) });
  const before = owner.snapshot();
  const selected = owner.apply({
    session: before.session,
    baseRevision: before.state.revision,
    command: { type: "select-tree", selection: { anchor: cellPoint, focus: cellPoint } },
  });
  expect(before.document.current.treeSelection).toEqual({ anchor: cellPoint, focus: cellPoint });
  expect(selected.selectionChanged).toBe(false);
  return owner;
}

test("typing and Enter target the structurally selected empty cell and undo retains that target", () => {
  const owner = open();
  const original = owner.snapshot().document.current;
  expect(owner.input({ type: "insert-text", text: "X" }).document.current.html).toBe(
    '<table><tbody><tr><td id="empty">X</td><td>neighbor</td></tr></tbody></table>',
  );
  expect(owner.input({ type: "undo" }).document.current).toBe(original);
  const enter = owner.input({ type: "break", kind: "paragraph" });
  expect(enter.document.current.html).toBe(
    '<table><tbody><tr><td id="empty"><br><br></td><td>neighbor</td></tr></tbody></table>',
  );
  expect(enter.state.selection.focus).toBe(1);
  expect(owner.input({ type: "undo" }).document.current.treeSelection).toEqual({
    anchor: cellPoint,
    focus: cellPoint,
  });
});

test("empty and nonempty IME candidates stay inside the selected cell and cancel restores it", () => {
  const owner = open();
  const original = owner.snapshot().document.current;
  const empty = owner.input({ type: "preedit", text: "", start: 0, length: 0 });
  expect(empty.presentation.treeSelection).toEqual({
    anchor: { path: [0, 0, 0, 0, 0], offset: 0 },
    focus: { path: [0, 0, 0, 0, 0], offset: 0 },
  });
  expect(
    empty.presentation.root.childNodes[0].childNodes[0].childNodes[0].childNodes[0].childNodes,
  ).toHaveLength(1);
  const candidate = owner.input({ type: "preedit", text: "日本", start: 0, length: 2 });
  expect(candidate.presentation.html).toBe(
    '<table><tbody><tr><td id="empty">日本</td><td>neighbor</td></tr></tbody></table>',
  );
  expect(candidate.document.current).toBe(original);
  expect(owner.input({ type: "cancel-composition" }).document.current).toBe(original);
  owner.input({ type: "preedit", text: "に", start: 1, length: 0 });
  expect(
    owner
      .input({ type: "commit-composition", text: "日本" })
      .document.undo.map((entry) => entry.label),
  ).toEqual(["Composition"]);
  expect(owner.input({ type: "undo" }).document.current).toBe(original);
});

test("deletion at empty-cell edges cannot consume neighboring cells", () => {
  const owner = open();
  const original = owner.snapshot().document;
  expect(owner.input({ type: "delete", direction: -1 }).document).toBe(original);
  expect(owner.input({ type: "delete", direction: 1 }).document).toBe(original);
  owner.input({ type: "insert-text", text: "X" });
  expect(owner.input({ type: "delete", direction: 1 }).document.current.html).toContain(
    'id="empty">X</td><td>neighbor',
  );
  expect(owner.input({ type: "delete", direction: -1 }).document.current.html).toContain(
    'id="empty"><br></td><td>neighbor',
  );
});

test("equal offsets in different empty cells still produce distinct selection observations", () => {
  const owner = new RichEditingSession("<table><tr><td></td><td></td></tr></table>", {
    policy: wordProcessorPolicy(() => false),
  });
  for (const index of [1, 0, 1]) {
    const before = owner.snapshot();
    const point = { path: [0, 0, 0, index], offset: 0 };
    const observed = owner.apply({
      session: before.session,
      baseRevision: before.state.revision,
      command: { type: "select-tree", selection: { anchor: point, focus: point } },
    });
    expect(observed.state.selection).toEqual({ anchor: 0, focus: 0 });
    expect(observed.selectionChanged).toBe(true);
    point.path[3] = 99;
    expect(
      requiredFixtureValue(
        observed.document.current.treeSelection,
        "equal offsets in different empty cells still produce distinct selection observations requires observed.document.current.treeSelection",
      ).focus.path[3],
    ).toBe(index);
  }
  expect(owner.input({ type: "insert-text", text: "second" }).document.current.html).toBe(
    "<table><tbody><tr><td></td><td>second</td></tr></tbody></table>",
  );
});

test("Backspace at a nonempty cell start preserves the previous cell", () => {
  const owner = new RichEditingSession("<table><tr><td>ab</td><td>cd</td></tr></table>", {
    policy: wordProcessorPolicy(() => false),
  });
  const before = owner.snapshot();
  const point = { path: [0, 0, 0, 1, 0], offset: 0 };
  const selected = owner.apply({
    session: before.session,
    baseRevision: before.state.revision,
    command: { type: "select-tree", selection: { anchor: point, focus: point } },
  });
  expect(owner.input({ type: "delete", direction: -1 }).document).toBe(selected.document);
  expect(owner.snapshot().document.undo).toHaveLength(0);
});
