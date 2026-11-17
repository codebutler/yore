import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { CodeEditor } from "./widgets/code-editor.ts";
import { EditorLineMarkers } from "./editor-line-markers.ts";
import { EditingBuffer } from "./editing-buffer.ts";
import { TextEditingSession } from "./text-editing.ts";

test("breakpoint offsets survive document echoes and map through typing, undo and line deletion", () => {
  const editor = new CodeEditor().doc("one\ntwo\nthree").breakpoints([2]);
  const state = requiredFixtureValue(
    widgetKernel(editor).state.content.codeEditor,
    "breakpoint offsets survive document echoes and map through typing, undo and line deletion requires widgetKernel(editor).state.content.codeEditor",
  );
  const markers = new EditorLineMarkers();
  const buffer = new EditingBuffer(state.document);
  markers.update(buffer.document, state);
  buffer.onMap = (map) => {
    markers.map(map);
  };
  buffer.edit([{ from: 0, to: 0, text: "intro\n" }], "Edit");
  markers.update(buffer.document, { ...state, document: buffer.document });
  expect(markers.breakpointLines(buffer.document)).toEqual([3]);
  buffer.replay("undo");
  expect(markers.breakpointLines(buffer.document)).toEqual([2]);
  buffer.edit([{ from: 4, to: 8, text: "" }], "Delete line");
  expect(markers.breakpointLines(buffer.document)).toEqual([]);
});

test("gutter intents use mapped lines and require authored capabilities", () => {
  const codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().doc("one\ntwo\nthree").breakpoints([2]).codeActions([2])).state
      .content.codeEditor,
    'gutter intents use mapped lines and require authored capabilities requires widgetKernel(new CodeEditor().doc("one\\ntwo\\nthree").breakpoints([2]).codeActions([2])).state .conte',
  );
  const session = new TextEditingSession(codeState.document);
  const constraints = { code: true, codeState };
  const moved = session.apply({ input: { type: "text", text: "intro\n" } }, false, constraints);
  expect(moved.movedBreakpoints).toEqual([3]);
  const bounds = { left: 1, top: 2, right: 17, bottom: 22 };
  expect(
    session.apply(
      { input: { type: "gutter", kind: "breakpoint", offset: 10, bounds } },
      false,
      constraints,
    ).intent,
  ).toEqual({ type: "breakpoint", line: 3 });
  expect(
    session.apply(
      { input: { type: "gutter", kind: "action", offset: 10, bounds } },
      false,
      constraints,
    ).intent,
  ).toEqual({ type: "action", line: 3, bounds });
  expect(
    session.apply(
      { input: { type: "gutter", kind: "action", offset: 0, bounds } },
      false,
      constraints,
    ).intent,
  ).toBeNull();
  session.dispose();
});

function edit(
  doc: string,
  lines: number[],
  change: { from: number; to?: number; insert?: string },
) {
  const markers = new EditorLineMarkers();
  const state = requiredFixtureValue(
    widgetKernel(new CodeEditor().doc(doc).breakpoints(lines)).state.content.codeEditor,
    "sdk/gui/internal/editor-line-markers.test.ts requires widgetKernel(new CodeEditor().doc(doc).breakpoints(lines)).state.content.codeEditor",
  );
  const buffer = new EditingBuffer(doc);
  markers.update(doc, state);
  buffer.onMap = (map) => {
    markers.map(map);
  };
  buffer.edit(
    [{ from: change.from, to: change.to ?? change.from, text: change.insert ?? "" }],
    "Edit",
  );
  const next = markers.breakpointLines(buffer.document);
  return JSON.stringify(next) === JSON.stringify(lines) ? null : next;
}

test("breakpoints follow inserted and deleted lines", () => {
  const doc = "a\nb\nc\nd";
  // A line inserted above moves the mark down.
  expect(edit(doc, [3], { from: 0, insert: "new\n" })).toEqual([4]);
  // Enter at the start of the marked line moves it with its text.
  expect(edit(doc, [3], { from: 4, insert: "\n" })).toEqual([4]);
  // An edit below leaves it alone.
  expect(edit(doc, [2], { from: 6, insert: "x" })).toBeNull();
  // Deleting the line above moves it up.
  expect(edit(doc, [3], { from: 0, to: 2 })).toEqual([2]);
  // Deleting the marked line drops the mark.
  expect(edit(doc, [2, 4], { from: 2, to: 4 })).toEqual([3]);
});

test("a test-mark gutter press is an intent only on a marked line", () => {
  const codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().doc("one\ntwo\nthree").testMarks([{ line: 2, status: "fail" }]))
      .state.content.codeEditor,
    'a test-mark gutter press is an intent only on a marked line requires widgetKernel(new CodeEditor().doc("one\\ntwo\\nthree").testMarks([{ line: 2, status: "fail" }])) .stat',
  );
  const session = new TextEditingSession(codeState.document);
  const constraints = { code: true, codeState };
  const bounds = { left: 1, top: 2, right: 17, bottom: 22 };
  expect(
    session.apply(
      { input: { type: "gutter", kind: "test", offset: 5, bounds } },
      false,
      constraints,
    ).intent,
  ).toEqual({ type: "test", line: 2, bounds });
  expect(
    session.apply(
      { input: { type: "gutter", kind: "test", offset: 0, bounds } },
      false,
      constraints,
    ).intent,
  ).toBeNull();
  // No column: nothing is a test press.
  const plain = requiredFixtureValue(
    widgetKernel(new CodeEditor().doc("one\ntwo")).state.content.codeEditor,
    'a test-mark gutter press is an intent only on a marked line requires widgetKernel(new CodeEditor().doc("one\\ntwo")).state.content.codeEditor',
  );
  expect(
    session.apply({ input: { type: "gutter", kind: "test", offset: 5, bounds } }, false, {
      code: true,
      codeState: plain,
    }).intent,
  ).toBeNull();
  session.dispose();
});
