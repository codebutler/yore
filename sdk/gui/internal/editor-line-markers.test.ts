import { expect, test } from "bun:test";
import { CodeEditor } from "./widgets/code-editor.ts";
import { EditorLineMarkers } from "./editor-line-markers.ts";
import { EditingBuffer } from "./editing-buffer.ts";
import { TextEditingSession } from "./text-editing.ts";

test("breakpoint offsets survive document echoes and map through typing, undo and line deletion", () => {
  const editor = new CodeEditor().doc("one\ntwo\nthree").breakpoints([2]);
  const state = editor.state.content.codeEditor!;
  const markers = new EditorLineMarkers();
  const buffer = new EditingBuffer(state.document);
  markers.update(buffer.document, state);
  buffer.onMap = (map) => markers.map(map);
  buffer.edit([{ from: 0, to: 0, text: "intro\n" }], "Edit");
  markers.update(buffer.document, { ...state, document: buffer.document });
  expect(markers.breakpointLines(buffer.document)).toEqual([3]);
  buffer.replay("undo");
  expect(markers.breakpointLines(buffer.document)).toEqual([2]);
  buffer.edit([{ from: 4, to: 8, text: "" }], "Delete line");
  expect(markers.breakpointLines(buffer.document)).toEqual([]);
});

test("gutter intents use mapped lines and require authored capabilities", () => {
  const codeState = new CodeEditor().doc("one\ntwo\nthree").breakpoints([2]).codeActions([2]).state
    .content.codeEditor!;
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
