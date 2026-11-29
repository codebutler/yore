import { required } from "../../sdk/std/testing/required.ts";
// Text drag and drop in Page on the native Skia desktop, from SDL mouse
// events: a press on the selection that moves drags it, the release drops it
// where a caret would go, as one undo step; Option copies instead. The rules
// are shared with the browser (rich-text-drag.ts, drag-move.ts).
import { expect, test } from "bun:test";
import { ALT, GUI, startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const shots = process.env.YORE_NATIVE_PAGE_SCREENSHOTS;

gpu(
  "Page drags selected text to a new place on the Skia renderer",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-drag-gpu.test.ts:15"),
      "page-drag-gpu",
    );
    const { mouse, key, command, read, settle, capture, pointAt } = j;
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await Bun.sleep(600); // past the double-click interval
      mouse(0x400, from.x, from.y);
      mouse(0x401, from.x, from.y);
      for (let step = 1; step <= 8; step++)
        mouse(0x400, from.x + ((to.x - from.x) * step) / 8, from.y + ((to.y - from.y) * step) / 8);
      await settle();
    };
    try {
      await j.openPage("/Home/Documents/Drag.page", "<p>one <b>two</b> three</p><p>last</p>");
      const flat = read("read-offset-text");
      // Select "two", then drag it after "last".
      const two = flat.indexOf("two");
      const inside = await pointAt(two + 1);
      const end = await pointAt(flat.indexOf("last") + 4);
      command({ type: "set-selection", selection: { from: two, to: two + 3 } });
      await settle();
      await drag(inside, end);
      await capture(shots, "page-drag-moving");
      mouse(0x402, end.x, end.y);
      await settle();
      expect(read("read-html")).toBe("<p>one <b></b> three</p><p>last<b>two</b></p>");
      expect(read("read-selected-text")).toBe("two");
      await capture(shots, "page-drag-dropped");

      // One undo puts it back.
      key("z", GUI);
      await settle();
      expect(read("read-html")).toBe("<p>one <b>two</b> three</p><p>last</p>");

      // A press on the selection that does not move is a click: the caret
      // goes there and nothing moves.
      command({ type: "set-selection", selection: { from: two, to: two + 3 } });
      await settle();
      await Bun.sleep(600);
      for (const type of [0x401, 0x402] as const) mouse(type, inside.x, inside.y);
      await settle();
      expect(read("read-html")).toBe("<p>one <b>two</b> three</p><p>last</p>");
      expect(read("read-selected-text")).toBe("");

      // Option copies: the word stays and a copy lands at the drop point.
      const start = await pointAt(0);
      command({ type: "set-selection", selection: { from: two, to: two + 3 } });
      await settle();
      await drag(inside, start);
      j.holdModifiers(ALT);
      mouse(0x402, start.x, start.y);
      await settle();
      j.holdModifiers(0);
      expect(read("read-html")).toBe("<p><b>two</b>one <b>two</b> three</p><p>last</p>");

      // Escape ends a drag where it began: the release drops nothing.
      const before = read("read-html");
      const twice = read("read-offset-text").indexOf("two");
      command({ type: "set-selection", selection: { from: twice, to: twice + 3 } });
      await settle();
      const grab = await pointAt(twice + 1);
      command({ type: "set-selection", selection: { from: twice, to: twice + 3 } });
      await settle();
      await drag(grab, end);
      key("Escape");
      await settle();
      mouse(0x402, end.x, end.y);
      await settle();
      expect(read("read-html")).toBe(before);
    } finally {
      await j.dispose();
    }
  },
  120_000,
);
