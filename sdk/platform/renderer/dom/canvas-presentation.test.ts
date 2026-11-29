import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import type { CanvasKit } from "../../../../vendor/canvaskit/canvaskit.cjs";
import { FULL_DAMAGE, type OutputDamage } from "../output-damage.ts";
import type { Rect } from "../types.ts";
import { createCanvasPresentation } from "./canvas-presentation.ts";

/** A visible canvas whose 2D context records every call, and the backing
 *  canvases the presentation makes through its document. */
function fixture(width = 200, height = 100) {
  const calls: unknown[][] = [];
  const listeners = new Map<string, Set<() => void>>();
  const backings: { width: number; height: number }[] = [];
  const context = {
    clearRect: (...args: number[]) => void calls.push(["clearRect", ...args]),
    drawImage: (...args: unknown[]) => void calls.push(["drawImage", ...args]),
  };
  const document = {
    createElement() {
      const backing = {
        width: 0,
        height: 0,
        addEventListener() {},
        removeEventListener() {},
        getContext: () => null,
      };
      backings.push(backing);
      return backing;
    },
  };
  const canvas = {
    width,
    height,
    ownerDocument: document,
    getContext: (kind: string) => (kind === "2d" ? context : null),
    addEventListener(type: string, listener: () => void) {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(listener);
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener);
    },
  };
  let flushes = 0;
  const surface = {
    flush: () => void flushes++,
    dispose() {},
  };
  const kit = { MakeSWCanvasSurface: () => surface } as unknown as CanvasKit;
  const make = () =>
    createCanvasPresentation(canvas as unknown as HTMLCanvasElement, kit, "software", {
      lost() {},
      restored() {},
    });
  return {
    canvas,
    calls,
    backings,
    make,
    flushes: () => flushes,
    fire(type: string) {
      for (const listener of Array.from(listeners.get(type) ?? [])) listener();
    },
  };
}

const rect = (left: number, top: number, width: number, height: number): Rect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});
const rects = (...list: Rect[]): OutputDamage => ({ kind: "rects", rects: list });

test("full present copies the whole backing", () => {
  const current = fixture();
  const presentation = current.make();
  const backing = current.backings.at(-1);
  presentation.present();
  presentation.present(FULL_DAMAGE);
  const whole = [
    ["clearRect", 0, 0, 200, 100],
    ["drawImage", backing, 0, 0, 200, 100],
  ];
  expect(current.calls).toEqual([...whole, ...whole]);
  // The renderer flushed the surface already (with the damage's bounds).
  expect(current.flushes()).toBe(0);
});

test("rect present clears and copies only those rects", () => {
  const current = fixture();
  const presentation = current.make();
  const backing = current.backings.at(-1);
  // The first present is full whatever it is given: the visible canvas was
  // just sized, so it holds nothing to keep.
  presentation.present(rects(rect(10, 20, 30, 40)));
  expect(current.calls).toEqual([
    ["clearRect", 0, 0, 200, 100],
    ["drawImage", backing, 0, 0, 200, 100],
  ]);
  current.calls.length = 0;
  presentation.present(rects(rect(10, 20, 30, 40), rect(150, 0, 50, 10)));
  expect(current.calls).toEqual([
    ["clearRect", 10, 20, 30, 40],
    ["drawImage", backing, 10, 20, 30, 40, 10, 20, 30, 40],
    ["clearRect", 150, 0, 50, 10],
    ["drawImage", backing, 150, 0, 50, 10, 150, 0, 50, 10],
  ]);
  // Empty damage copies nothing.
  current.calls.length = 0;
  presentation.present(rects());
  expect(current.calls).toEqual([]);
  expect(current.flushes()).toBe(0);
});

test("a backing whose size differs from the visible canvas presents in full", () => {
  const current = fixture();
  const presentation = current.make();
  const backing = requireFixture(
    current.backings.at(-1),
    "canvas-presentation.test.ts:121: expected current.backings.at(-1)",
  );
  presentation.present();
  current.calls.length = 0;
  current.canvas.width = 300;
  presentation.present(rects(rect(10, 20, 30, 40)));
  expect(current.calls).toEqual([
    ["clearRect", 0, 0, 300, 100],
    ["drawImage", backing, 0, 0, 300, 100],
  ]);
});

test("age is 0 until first present and 0 again for a new presentation", () => {
  const current = fixture();
  const first = current.make();
  expect(first.bufferAge()).toBe(0);
  first.present(FULL_DAMAGE);
  expect(first.bufferAge()).toBe(1);
  first.present(rects(rect(0, 0, 4, 4)));
  expect(first.bufferAge()).toBe(1);
  // Resize and WebGL context restore make a new presentation.
  first.dispose();
  const second = current.make();
  expect(second.bufferAge()).toBe(0);
  second.present();
  expect(second.bufferAge()).toBe(1);
  // A disposed presentation presents nothing and keeps no age.
  second.dispose();
  current.calls.length = 0;
  second.present();
  expect(current.calls).toEqual([]);
  expect(second.bufferAge()).toBe(0);
});

test("a restored 2D context on the visible canvas makes the age 0", () => {
  const current = fixture();
  const presentation = current.make();
  presentation.present();
  expect(presentation.bufferAge()).toBe(1);
  // The browser dropped the visible canvas's pixels (2D context loss).
  current.fire("contextlost");
  expect(presentation.bufferAge()).toBe(0);
  current.fire("contextrestored");
  expect(presentation.bufferAge()).toBe(0);
  current.calls.length = 0;
  presentation.present(rects(rect(10, 20, 30, 40)));
  expect(current.calls[0]).toEqual(["clearRect", 0, 0, 200, 100]);
  expect(presentation.bufferAge()).toBe(1);
  presentation.dispose();
});
