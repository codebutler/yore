import { expect, test } from "bun:test";
import { damageRects, type WlToPage } from "./wayland-protocol.ts";

test("packed damage survives transfer without retaining decoder memory", () => {
  const source = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8);
  const rects = damageRects(20, 10, Int32Array.of(2, 3, 1, 1, 8, 9, 1, 1), source);
  const frame: WlToPage = { w: "frame", id: "1-2", width: 20, height: 10, rects };
  const copy = structuredClone(frame, { transfer: rects.map((r) => r.data.buffer) });
  expect(copy.rects.map((r) => [r.x, r.y, ...r.data])).toEqual([
    [2, 3, 1, 2, 3, 4],
    [8, 9, 5, 6, 7, 8],
  ]);
  expect(rects[0]?.data.byteLength).toBe(0);
  expect(source.byteLength).toBe(8);
});
