import { expect, test } from "bun:test";
import { prepareBidiNavigation } from "./editor-bidi-navigation.ts";
import { EditorBidiTask } from "./editor-bidi-task.ts";
import { EditorBidiLine } from "./editor-bidi.ts";
import type { EditingSelection } from "./editing-session-contract.ts";

test("physical line edges retain run affinity in either paragraph direction", () => {
  for (const direction of ["ltr", "rtl"] as const) {
    const line = new EditorBidiLine("abc אבג", direction);
    for (const right of [false, true]) {
      const edge = line.edge(right);
      expect(line.move(edge, right)).toBeNull();
      expect(line.move(edge, !right)).not.toBeNull();
    }
  }
  expect(new EditorBidiLine("").edge(false).focus).toBe(0);
  expect(new EditorBidiLine("אבג").edge(false).focus).toBe(3);
  expect(new EditorBidiLine("אבג").edge(true).focus).toBe(0);
});

test("document navigation crosses CRLF and empty lines without entering separators", async () => {
  const task = new EditorBidiTask();
  const document = "abc\r\nאבג\r\n\r\nx";
  const move = async (ranges: readonly EditingSelection[], right: boolean, extend = false) => {
    const plan = prepareBidiNavigation(document, ranges, right, extend);
    return plan.resolve(await task.run(plan.request));
  };
  try {
    let ranges: EditingSelection[] = [{ anchor: 3, focus: 3 }];
    ranges = await move(ranges, true);
    expect(ranges[0].focus).toBe(8); // physical left edge of Hebrew, after CRLF
    ranges = await move(ranges, true);
    expect(ranges[0].focus).toBe(7);
    ranges = await move(ranges, true);
    ranges = await move(ranges, true);
    expect(ranges[0].focus).toBe(5);
    ranges = await move(ranges, true);
    expect(ranges[0].focus).toBe(10); // empty line
    ranges = await move(ranges, true);
    expect(ranges[0].focus).toBe(12);
    ranges = await move(ranges, false);
    expect(ranges[0].focus).toBe(10);
    ranges = await move(ranges, false);
    expect(ranges[0].focus).toBe(5); // physical right edge of Hebrew
    const extended = await move([{ anchor: 1, focus: 3 }], true, true);
    expect(extended[0]).toMatchObject({ anchor: 1, focus: 8 });
    expect(document).toBe("abc\r\nאבג\r\n\r\nx");
  } finally {
    await task.dispose();
  }
});

test("navigation batches shared lines, collapses ranges and keeps independent anchors", async () => {
  const task = new EditorBidiTask();
  try {
    const plan = prepareBidiNavigation(
      "abc אבג xyz",
      [
        { anchor: 4, focus: 4 },
        { anchor: 6, focus: 6 },
        { anchor: 9, focus: 2 },
      ],
      true,
      false,
    );
    expect(plan.request.lines).toHaveLength(1);
    expect(plan.request.carets).toHaveLength(2);
    expect(plan.resolve(await task.run(plan.request)).map((range) => range.focus)).toEqual([
      6, 5, 9,
    ]);
    const extended = prepareBidiNavigation(
      "abc אבג xyz",
      [
        { anchor: 1, focus: 4 },
        { anchor: 9, focus: 6 },
      ],
      true,
      true,
    );
    expect(extended.resolve(await task.run(extended.request))).toMatchObject([
      { anchor: 1, focus: 6 },
      { anchor: 9, focus: 5 },
    ]);
  } finally {
    await task.dispose();
  }
});

test("document edges preserve selections and invalid offsets fail before dispatch", async () => {
  const task = new EditorBidiTask();
  try {
    for (const [focus, right] of [
      [0, false],
      [3, true],
    ] as const) {
      const selection = { anchor: 1, focus };
      const plan = prepareBidiNavigation("abc", [selection], right, true);
      expect(plan.resolve(await task.run(plan.request))).toEqual([selection]);
    }
    expect(() => prepareBidiNavigation("abc", [{ anchor: 0, focus: 4 }], true, false)).toThrow(
      "Invalid bidi document selection",
    );
  } finally {
    await task.dispose();
  }
});
