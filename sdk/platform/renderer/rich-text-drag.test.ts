import { expect, test } from "bun:test";
import {
  armsRichTextDrag,
  pastRichTextDragThreshold,
  richTextDropCommand,
  richTextDropCopies,
} from "./rich-text-drag.ts";

test("only a plain single press on an editable selection arms a drag", () => {
  const press = { clicks: 1, shift: false, overSelection: true, editable: true };
  expect(armsRichTextDrag(press)).toBe(true);
  expect(armsRichTextDrag({ ...press, clicks: 2 })).toBe(false);
  expect(armsRichTextDrag({ ...press, shift: true })).toBe(false);
  expect(armsRichTextDrag({ ...press, overSelection: false })).toBe(false);
  expect(armsRichTextDrag({ ...press, editable: false })).toBe(false);
});

test("the threshold, the copy modifier and the drop command", () => {
  expect(pastRichTextDragThreshold({ x: 0, y: 0 }, { x: 3, y: 0 })).toBe(false);
  expect(pastRichTextDragThreshold({ x: 0, y: 0 }, { x: 3, y: 3 })).toBe(true);
  expect(richTextDropCopies({})).toBe(false);
  expect(richTextDropCopies({ alt: true })).toBe(true);
  expect(richTextDropCopies({ ctrl: true })).toBe(true);
  const selection = { anchor: 8, focus: 4 };
  expect(richTextDropCommand(selection, 6, false)).toBeNull();
  expect(richTextDropCommand(selection, 8, false)).toBeNull();
  expect(richTextDropCommand(selection, 6, true)).toEqual({
    type: "move-selection",
    target: 6,
    copy: true,
  });
  expect(richTextDropCommand(selection, 12, false)).toEqual({
    type: "move-selection",
    target: 12,
    copy: false,
  });
  expect(richTextDropCommand({ anchor: 3, focus: 3 }, 0, false)).toBeNull();
});
