import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { createRichDocument, selectRichDocument, undoRichDocument } from "./document.ts";
import { moveRichSelection } from "./drag-move.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";

const options = { policy: wordProcessorPolicy(() => false) };
const selected = (html: string, anchor: number, focus: number) =>
  selectRichDocument(createRichDocument(html, options), 0, { anchor, focus }, options);

test("a word moves later in its paragraph, its marks with it, as one Drop step", () => {
  // "one <b>two</b> three": select "two", drop after "three".
  const state = selected("<p>one <b>two</b> three</p>", 4, 7);
  const moved = moveRichSelection(state, { target: 13, copy: false }, options);
  // The emptied <b> stays, as Cut leaves it (the shared delete path).
  expect(moved.current.html).toBe("<p>one <b></b> three<b>two</b></p>");
  expect(moved.current.selection).toEqual({ anchor: 10, focus: 13 });
  expect(
    requiredFixtureValue(
      moved.undo.at(-1),
      "a word moves later in its paragraph, its marks with it, as one Drop step requires moved.undo.at(-1)",
    ).label,
  ).toBe("Drop");
  expect(moved.undo.length).toBe(state.undo.length + 1);
  expect(undoRichDocument(moved, moved.revision).current.html).toBe(state.current.html);
});

test("a word moves earlier, and a copy leaves the original", () => {
  const state = selected("<p>alpha beta gamma</p>", 11, 16);
  const moved = moveRichSelection(state, { target: 0, copy: false }, options);
  expect(moved.current.html).toBe("<p>gammaalpha beta </p>");
  expect(moved.current.selection).toEqual({ anchor: 0, focus: 5 });
  const copied = moveRichSelection(state, { target: 0, copy: true }, options);
  expect(copied.current.html).toBe("<p>gammaalpha beta gamma</p>");
  expect(copied.current.selection).toEqual({ anchor: 0, focus: 5 });
});

test("text moves between paragraphs", () => {
  // "first" | "second": move "fir" to the end of the second paragraph.
  const state = selected("<p>first</p><p>second</p>", 0, 3);
  const moved = moveRichSelection(state, { target: 12, copy: false }, options);
  expect(moved.current.html).toBe("<p>st</p><p>secondfir</p>");
  expect(moved.current.selection).toEqual({ anchor: 9, focus: 12 });
});

test("dropping a selection on itself changes nothing; bad targets are refused", () => {
  const state = selected("<p>one two</p>", 0, 3);
  expect(moveRichSelection(state, { target: 2, copy: false }, options)).toBe(state);
  expect(() => moveRichSelection(state, { target: 99, copy: false }, options)).toThrow(
    "outside the document",
  );
  const caret = selected("<p>one</p>", 1, 1);
  expect(() => moveRichSelection(caret, { target: 0, copy: false }, options)).toThrow(
    "nonempty selection",
  );
});
