import { expect, test } from "bun:test";
import { EditingBuffer } from "./editing-buffer.ts";

test("bidi caret affinity survives selection history, text undo and remote mapping", () => {
  const buffer = new EditingBuffer("abc אבג xyz");
  const before = { anchor: 4, focus: 4, bidi: { level: 0, association: -1 as const } };
  const after = { anchor: 4, focus: 4, bidi: { level: 1, association: 1 as const } };
  buffer.select([before]);
  buffer.select([after]);
  expect(buffer.selection).toEqual(after);
  expect(buffer.replaySelection("undo")).toBe(true);
  expect(buffer.selection).toEqual(before);
  expect(buffer.replaySelection("redo")).toBe(true);
  expect(buffer.selection).toEqual(after);
  buffer.select([{ ...after, bidi: { level: 2, association: 1 } }]);
  expect(buffer.replaySelection("undo")).toBe(true);
  expect(buffer.selection).toEqual(after);
  buffer.replace("!", "Typing");
  buffer.replay("undo");
  expect(buffer.document).toBe("abc אבג xyz");
  expect(buffer.selection).toEqual(after);
  buffer.remote([{ from: 0, to: 0, text: "prefix " }]);
  expect(buffer.selection).toEqual({ ...after, anchor: 11, focus: 11 });
});

test("explicit edit selections preserve multiple bidi carets and reject lossy levels", () => {
  const buffer = new EditingBuffer("abc אבג xyz");
  const ranges = [
    { anchor: 4, focus: 4, bidi: { level: 1, association: 1 as const } },
    { anchor: 9, focus: 9, bidi: { level: 0, association: -1 as const } },
  ];
  buffer.edit([{ from: 11, to: 11, text: "!" }], "Edit", { ranges, primary: 1 });
  expect(buffer.selections).toEqual(ranges);
  expect(buffer.primarySelection).toBe(1);
  const source = buffer.document;
  expect(() => {
    buffer.select([{ anchor: 4, focus: 4, bidi: { level: 7, association: 0 } }]);
  }).toThrow("Invalid editing bidi affinity");
  expect(() => {
    buffer.edit([{ from: 0, to: 0, text: "bad" }], "Edit", {
      anchor: 4,
      focus: 4,
      bidi: { level: -1, association: 0 },
    });
  }).toThrow("Invalid editing bidi affinity");
  expect(buffer.document).toBe(source);
  expect(buffer.selections).toEqual(ranges);
  for (const [anchor, focus, association] of [
    [4, 7, -1],
    [7, 4, 1],
  ] as const) {
    buffer.select([{ anchor, focus, bidi: { level: 1, association: 0 } }]);
    expect(buffer.selection).toEqual({ anchor, focus, bidi: { level: 1, association } });
    buffer.replace("new", "Typing");
    buffer.replay("undo");
    expect(buffer.selection).toEqual({ anchor, focus, bidi: { level: 1, association } });
  }
});

test("mixed newline bytes survive insertion, undo and redo without a DOM", () => {
  const original = "a\r\nb\nc\rd\t";
  const buffer = new EditingBuffer(original);
  buffer.select([{ anchor: 1, focus: 1 }]);
  buffer.replace("x\r\ny", "Paste");
  expect(buffer.document).toBe("ax\r\ny\r\nb\nc\rd\t");
  buffer.replay("undo");
  expect(buffer.document).toBe(original);
  buffer.replay("redo");
  expect(buffer.document).toBe("ax\r\ny\r\nb\nc\rd\t");
});

test("multicursor replacement is atomic and restores directional selections", () => {
  const buffer = new EditingBuffer("one two three");
  const ranges = [
    { anchor: 3, focus: 0 },
    { anchor: 8, focus: 13 },
  ];
  buffer.select(ranges, 1);
  buffer.replace("X", "Typing", true);
  expect(buffer.document).toBe("X two X");
  expect(buffer.selections).toEqual([
    { anchor: 1, focus: 1 },
    { anchor: 7, focus: 7 },
  ]);
  expect(buffer.history.undo).toHaveLength(1);
  buffer.replay("undo");
  expect(buffer.document).toBe("one two three");
  expect(buffer.selections).toEqual(ranges);
  expect(buffer.primarySelection).toBe(1);
});

test("typing groups stop at selection movement and a new edit invalidates redo", () => {
  let time = 0;
  const buffer = new EditingBuffer("", () => time);
  buffer.replace("a", "Typing", true);
  time = 100;
  buffer.replace("b", "Typing", true);
  expect(buffer.history.undo).toHaveLength(1);
  buffer.select([{ anchor: 0, focus: 0 }]);
  buffer.replace("c", "Typing", true);
  buffer.replay("undo");
  expect(buffer.document).toBe("ab");
  buffer.replace("d", "Typing", true);
  expect(buffer.canRedo).toBe(false);
  buffer.replay("undo");
  buffer.replay("undo");
  expect(buffer.document).toBe("");
});

test("noncontiguous edits map every selection and reject overlap atomically", () => {
  const buffer = new EditingBuffer("abc def ghi");
  buffer.select(
    [
      { anchor: 5, focus: 5 },
      { anchor: 11, focus: 8 },
    ],
    1,
  );
  buffer.edit(
    [
      { from: 0, to: 3, text: "A" },
      { from: 8, to: 11, text: "G" },
    ],
    "Rename",
  );
  expect(buffer.document).toBe("A def G");
  expect(buffer.selection).toEqual({ anchor: 7, focus: 6 });
  buffer.replay("undo");
  expect(buffer.selections).toEqual([
    { anchor: 5, focus: 5 },
    { anchor: 11, focus: 8 },
  ]);
  expect(() => {
    buffer.edit(
      [
        { from: 0, to: 5, text: "" },
        { from: 3, to: 6, text: "" },
      ],
      "Invalid",
    );
  }).toThrow("overlapping");
  expect(buffer.document).toBe("abc def ghi");
});

test("history remains bounded across many edits to a large document", () => {
  const buffer = new EditingBuffer("x".repeat(200_000));
  for (let i = 0; i < 300; i++) buffer.replace("a", "Insert");
  expect(buffer.history.undo).toHaveLength(256);
  for (let i = 0; i < 256; i++) buffer.replay("undo");
  expect(buffer.document).toBe("a".repeat(44) + "x".repeat(200_000));
});

test("indexed positions preserve UTF-16 and mixed newline command boundaries", () => {
  const buffer = new EditingBuffer("a\r\n😀\nb\rc\n\r");
  expect(buffer.positionAt(2)).toEqual({ line: 1, col: 3 });
  expect(buffer.positionAt(5)).toEqual({ line: 2, col: 3 });
  expect(buffer.positionAt(9)).toEqual({ line: 3, col: 4 });
  expect(buffer.offsetAt(1, 99)).toBe(1);
  expect(buffer.offsetAt(2, 99)).toBe(5);
  expect(buffer.offsetAt(3, 99)).toBe(9);
  expect(buffer.offsetAt(99, 99)).toBe(11);
  expect(buffer.offsetAt(-1, -1)).toBe(0);
  expect(buffer.positionAt(999)).toEqual({ line: 4, col: 2 });
  expect(buffer.positionAt(-1)).toEqual({ line: 1, col: 1 });
  const empty = new EditingBuffer("");
  expect(empty.offsetAt(9, 9)).toBe(0);
  expect(empty.positionAt(0)).toEqual({ line: 1, col: 1 });
});

test("indexed line commands track local history and remote changes", () => {
  const buffer = new EditingBuffer("one\r\ntwo\n");
  const end = () => buffer.positionAt(buffer.document.length);
  buffer.select([{ anchor: buffer.offsetAt(2, 1), focus: buffer.offsetAt(2, 1) }]);
  buffer.replace("new\r\n", "Paste");
  expect(end()).toEqual({ line: 4, col: 1 });
  expect(buffer.offsetAt(3, 1)).toBe(10);
  buffer.replay("undo");
  expect(end()).toEqual({ line: 3, col: 1 });
  expect(buffer.offsetAt(2, 1)).toBe(5);
  buffer.replay("redo");
  expect(buffer.offsetAt(3, 1)).toBe(10);
  buffer.remote([{ from: 0, to: 5, text: "" }]);
  expect(buffer.document).toBe("new\r\ntwo\n");
  expect(buffer.offsetAt(2, 1)).toBe(5);
  expect(end()).toEqual({ line: 3, col: 1 });
});

test("selection history traverses caret changes around document undo and redo", () => {
  const buffer = new EditingBuffer("abc");
  buffer.replace("X", "Typing");
  buffer.select([{ anchor: 4, focus: 4 }]);
  expect(buffer.replaySelection("undo")).toBe(true);
  expect(buffer.selection).toEqual({ anchor: 1, focus: 1 });
  expect(buffer.document).toBe("Xabc");
  expect(buffer.replaySelection("undo")).toBe(false);
  buffer.replay("undo");
  expect(buffer.document).toBe("abc");
  expect(buffer.replaySelection("redo")).toBe(false);
  buffer.replay("redo");
  expect(buffer.document).toBe("Xabc");
  expect(buffer.selection).toEqual({ anchor: 1, focus: 1 });
  expect(buffer.replaySelection("redo")).toBe(true);
  expect(buffer.selection).toEqual({ anchor: 4, focus: 4 });
});

test("selection history preserves multiple directional ranges and primary identity", () => {
  const buffer = new EditingBuffer("one two three");
  const ranges = [
    { anchor: 3, focus: 0 },
    { anchor: 8, focus: 13 },
  ];
  buffer.select(ranges, 1);
  buffer.select([{ anchor: 5, focus: 5 }]);
  expect(buffer.replaySelection("undo")).toBe(true);
  expect(buffer.selections).toEqual(ranges);
  expect(buffer.primarySelection).toBe(1);
  expect(buffer.replaySelection("redo")).toBe(true);
  expect(buffer.selection).toEqual({ anchor: 5, focus: 5 });
  buffer.clearHistory();
  expect(buffer.replaySelection("undo")).toBe(false);
  expect(buffer.replaySelection("redo")).toBe(false);
});

test("collaborative changes map remembered selections without owning document undo", () => {
  const buffer = new EditingBuffer("abc def");
  buffer.collaborative = true;
  buffer.select([{ anchor: 7, focus: 4 }]);
  buffer.select([{ anchor: 3, focus: 3 }]);
  buffer.remote([{ from: 0, to: 0, text: "X" }]);
  expect(buffer.replaySelection("undo")).toBe(true);
  expect(buffer.selection).toEqual({ anchor: 8, focus: 5 });
  expect(buffer.document).toBe("Xabc def");
  buffer.replace("Y", "Typing");
  expect(buffer.canUndo).toBe(false);
  expect(buffer.replaySelection("redo")).toBe(true);
  expect(buffer.selection).toEqual({ anchor: 4, focus: 4 });
  expect(buffer.document).toBe("Xabc Y");
});

test("document history restores transaction carets when it skips selection steps", () => {
  const buffer = new EditingBuffer("abc");
  buffer.replace("X", "Typing");
  buffer.select([{ anchor: 4, focus: 4 }]);
  buffer.replay("undo");
  expect(buffer.document).toBe("abc");
  buffer.select([{ anchor: 2, focus: 2 }]);
  buffer.replay("redo");
  expect(buffer.document).toBe("Xabc");
  expect(buffer.selection).toEqual({ anchor: 1, focus: 1 });
  buffer.replay("undo");
  expect(buffer.selection).toEqual({ anchor: 0, focus: 0 });
  expect(buffer.replaySelection("undo")).toBe(true);
  expect(buffer.selection).toEqual({ anchor: 0, focus: 0 });
});

test("new document edits invalidate selection redo and skipped selection steps stay retired", () => {
  const buffer = new EditingBuffer("abc");
  buffer.select([{ anchor: 2, focus: 2 }]);
  buffer.replaySelection("undo");
  buffer.replace("X", "Insert");
  buffer.replay("undo");
  expect(buffer.replaySelection("redo")).toBe(false);
  buffer.replay("redo");
  buffer.replace("X", "Insert");
  buffer.select([{ anchor: 4, focus: 4 }]);
  buffer.replay("undo");
  buffer.select([{ anchor: 3, focus: 3 }]);
  buffer.select([{ anchor: 1, focus: 1 }]);
  buffer.replay("redo");
  expect(buffer.replaySelection("undo")).toBe(false);
  buffer.replay("undo");
  expect(buffer.document).toBe("Xabc");
  expect(buffer.selection).toEqual({ anchor: 1, focus: 1 });
});

test("movement history groups bounded bursts and separates selection shape and input source", () => {
  let now = 0;
  const buffer = new EditingBuffer("abcdefghij", () => now);
  const move = (anchor: number, focus = anchor, event: "keyboard" | "pointer" = "keyboard") => {
    buffer.select([{ anchor, focus }], 0, event);
  };
  move(1);
  now = 200;
  move(2);
  now = 499;
  move(3);
  now = 500;
  move(4);
  expect(buffer.replaySelection("undo")).toBe(true);
  expect(buffer.selection.focus).toBe(3);
  expect(buffer.replaySelection("undo")).toBe(true);
  expect(buffer.selection.focus).toBe(0);
  buffer.clearHistory();
  move(1, 2);
  move(1, 3);
  move(1, 4);
  buffer.replaySelection("undo");
  expect(buffer.selection).toEqual({ anchor: 1, focus: 2 });
  buffer.replaySelection("undo");
  expect(buffer.selection).toEqual({ anchor: 0, focus: 0 });
  buffer.clearHistory();
  move(1);
  move(4, 4, "pointer");
  move(5);
  buffer.replaySelection("undo");
  expect(buffer.selection.focus).toBe(4);
  buffer.replaySelection("undo");
  expect(buffer.selection.focus).toBe(1);
});

test("document replay maps the selection retained by a skipped selection-redo step", () => {
  const buffer = new EditingBuffer("abc");
  buffer.select([{ anchor: 2, focus: 2 }]);
  buffer.replace("X", "Insert");
  buffer.replay("undo");
  buffer.select([{ anchor: 1, focus: 1 }]);
  buffer.replaySelection("undo");
  expect(buffer.selection.focus).toBe(2);
  buffer.replay("redo");
  expect(buffer.document).toBe("abXc");
  expect(buffer.selection.focus).toBe(3);
  buffer.replay("undo");
  expect(buffer.selection.focus).toBe(1);
  buffer.replay("redo");
  expect(buffer.document).toBe("abXc");
  expect(buffer.selection.focus).toBe(1);
});

test("an unavailable document undo does not split a movement burst", () => {
  const buffer = new EditingBuffer("abc", () => 1000);
  buffer.select([{ anchor: 1, focus: 1 }], 0, "keyboard");
  buffer.replay("undo");
  buffer.select([{ anchor: 2, focus: 2 }], 0, "keyboard");
  buffer.replaySelection("undo");
  expect(buffer.selection.focus).toBe(0);
});
