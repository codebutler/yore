import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { EditorBidiLine } from "./editor-bidi.ts";
import type { EditingSelection } from "./editing-session-contract.ts";

test("mixed-direction movement matches the known-good browser at every caret offset", () => {
  const line = new EditorBidiLine("abc אבג xyz");
  // Measured from EditorView.moveByChar on reference e4fe5a3bb; these are
  // independent starting carets with no retained affinity.
  const expected = [1, 2, 3, 4, 6, 7, 5, 8, 9, 10, 11, null];
  for (let offset = 0; offset < expected.length; offset++)
    expect(line.move({ anchor: offset, focus: offset }, true)?.focus ?? null).toBe(
      expected[offset],
    );
});

test("retained affinity traverses the Hebrew run visually in both directions", () => {
  const line = new EditorBidiLine("abc אבג xyz");
  let cursor: EditingSelection = { anchor: 0, focus: 0 };
  const offsets = [cursor.focus];
  for (;;) {
    const next = line.move(cursor, true);
    if (!next) break;
    cursor = next;
    offsets.push(cursor.focus);
    if (offsets.length > 20) throw new Error("Visual navigation did not terminate");
  }
  expect(offsets).toEqual([0, 1, 2, 3, 4, 6, 5, 7, 8, 9, 10, 11]);
  const reverse = [cursor.focus];
  const boundaries: EditingSelection[] = [];
  for (;;) {
    const next = line.move(cursor, false);
    if (!next) break;
    cursor = next;
    reverse.push(cursor.focus);
    if (cursor.focus === 7) boundaries.push(cursor);
    if (reverse.length > 20) throw new Error("Visual navigation did not terminate");
  }
  // The reference visits offset 7 twice, on opposite sides of the RTL run.
  expect(reverse).toEqual([11, 10, 9, 8, 7, 5, 6, 7, 3, 2, 1, 0]);
  expect(boundaries.map((range) => range.bidi)).toEqual([
    { level: 0, association: 1 },
    { level: 1, association: -1 },
  ]);
});

test("visual movement retains combining clusters and emoji sequences", () => {
  const line = new EditorBidiLine("e\u0301👨‍👩‍👧‍👦");
  const first = requiredFixtureValue(
    line.move({ anchor: 0, focus: 0 }, true),
    "visual movement retains combining clusters and emoji sequences requires line.move({ anchor: 0, focus: 0 }, true)",
  );
  expect(first.focus).toBe(2);
  const second = requiredFixtureValue(
    line.move(first, true),
    "visual movement retains combining clusters and emoji sequences requires line.move(first, true)",
  );
  expect(second.focus).toBe(line.text.length);
  expect(line.move(second, false)?.focus).toBe(2);
  expect(line.move(first, false)?.focus).toBe(0);
  expect(new EditorBidiLine("").move({ anchor: 0, focus: 0 }, true)).toBeNull();
  expect(() => line.move({ anchor: 0, focus: 100 }, true)).toThrow("Invalid bidi");
});
