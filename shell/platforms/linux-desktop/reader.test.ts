// What a screen reader is told before, while and after the screen is locked.
import { beforeEach, expect, spyOn, test } from "bun:test";
import type { AccessibleNode } from "../../../sdk/platform/renderer/accessible-tree.ts";
import type { SkiaAccessibleRoot } from "../../../sdk/platform/renderer/skia-desktop-queries.ts";
import type { WidgetId } from "../../../sdk/platform/renderer/types.ts";
import type { NativeTextAccessibility } from "../../../sdk/platform/native/skia/objects.ts";
import { createReader, type Readable } from "./reader.ts";

const LETTER = 5;
const LOCK = 900;
const PRESS = 20;
const FOCUS = 21;

const root = (rootId: number, name: string): SkiaAccessibleRoot => {
  const node: AccessibleNode = { id: rootId as WidgetId, role: "group", name, children: [] };
  return { rootId, role: "window", nodes: [node] };
};
const shown = [root(LOCK, "Yore Is Locked"), root(LETTER, "Dear Ada")];

let readable: Readable;
let trees: string[];
let refuses: boolean;
let texts: (NativeTextAccessibility | null)[];
let frames: ((root: number, widget: number) => unknown) | null;
let done: string[];
let reader: ReturnType<typeof createReader>;

beforeEach(() => {
  readable = "all";
  trees = [];
  refuses = false;
  texts = [];
  frames = null;
  done = [];
  const pick = (only?: number | null) =>
    shown.filter(({ rootId }) => only === undefined || rootId === only);
  const bounds = { left: 0, top: 0, width: 10, height: 10, right: 10, bottom: 10 };
  reader = createReader({
    desktop: {
      roots: ({ only }) => pick(only),
      revision: ({ only }) =>
        pick(only)
          .map(({ rootId }) => rootId)
          .join(),
      frame: () => bounds,
      action: (rootId, widget, action) => {
        done.push(`${action} ${String(widget)} of ${String(rootId)}`);
      },
    },
    editor: {
      editingAccessibility: () => ({
        session: 1,
        revision: 1,
        field: "document",
        label: "",
        text: "Dear Ada",
        selection: { anchor: 0, focus: 0 },
        selections: [{ anchor: 0, focus: 0 }],
        primarySelection: 0,
        selectedText: "",
        readOnly: false,
        protected: false,
        composing: false,
        multiline: false,
        bounds,
        caret: bounds,
        lines: null,
      }),
      editingAccessibilityAction: (_, { type }) => {
        done.push(type);
        return true;
      },
      editingAccessibilityFrame: () => bounds,
      editingAccessibilityRangeAt: () => null,
    },
    window: {
      accessibilityWanted: () => 1,
      accessibilityTree(json) {
        if (refuses && json) throw new Error("no tree");
        trees.push(json);
      },
      accessibilityTreeFrames: (next) => (frames = next),
      textAccessibility: (text) => void texts.push(text),
      textAccessibilityGeometry() {},
    },
    readable: () => readable,
  });
  reader.begin();
  reader.update(true);
});

/** As the window's loop does with an event. */
function ask(kind: number, ...more: number[]) {
  const values = new Float64Array(16);
  values.set([kind, ...more]);
  const event = { values, text: "x" };
  if (!reader.isLate(event)) reader.take(event);
}
const last = () => trees.at(-1) ?? "";

test("a locked screen takes back what was told of the windows, and tells of itself", () => {
  expect(last()).toContain("Dear Ada");
  expect(texts.at(-1)?.text).toBe("Dear Ada");
  readable = LOCK;
  reader.update(true);
  expect(last()).toContain("Yore Is Locked");
  expect(last()).not.toContain("Dear Ada");
  expect(texts.at(-1)).toBeNull();
  expect(frames?.(LETTER, LETTER)).toBeNull();
  expect(frames?.(LOCK, LOCK)).not.toBeNull();
  // Locked, with nothing on the screens to tell of.
  readable = null;
  reader.update(true);
  expect(last()).toBe("[]");
  readable = "all";
  reader.update(true);
  expect(last()).toContain("Dear Ada");
});

test("a tree that is refused ends nothing, and leaves none of the last one", () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  refuses = true;
  readable = LOCK;
  reader.update(true);
  expect(log).toHaveBeenCalledTimes(1);
  log.mockRestore();
  expect(trees.at(-1)).toBe("");
  refuses = false;
  readable = "all";
  reader.update(true);
  expect(trees.at(-1)).toContain("Dear Ada");
});

test("what is asked behind the lock is not done, though nobody took it before", () => {
  readable = LOCK;
  reader.begin();
  reader.begin();
  ask(PRESS, LETTER, LETTER);
  ask(FOCUS, LETTER, LETTER);
  for (const kind of [17, 18, 19]) ask(kind, 1, 1, 0, 0);
  expect(done).toEqual([]);
  ask(PRESS, LOCK, LOCK);
  expect(done).toEqual([`press ${String(LOCK)} of ${String(LOCK)}`]);
});

test("what was asked while it was locked is not done after, however late it comes", () => {
  readable = LOCK;
  reader.begin();
  // It opens before the events are read.
  readable = "all";
  reader.begin();
  ask(PRESS, LETTER, LETTER);
  ask(18, 1, 1);
  expect(done).toEqual([]);
  reader.begin();
  ask(PRESS, LETTER, LETTER);
  ask(18, 1, 1);
  expect(done).toEqual([`press ${String(LETTER)} of ${String(LETTER)}`, "replace-selected-text"]);
});

test("nor is what was asked before it was locked done to the lock screen", () => {
  readable = LOCK;
  reader.begin();
  ask(PRESS, LOCK, LOCK);
  expect(done).toEqual([]);
});
