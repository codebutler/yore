import { expect, test } from "bun:test";
import { CanvasBackingCommittedError } from "../canvas-surface-contract.ts";
import { DomCanvasSurface } from "./canvas-surface.ts";

test("DOM Canvas publishes accepted Skia backing before surfacing old cleanup failure", async () => {
  const oldSurface = {
    width: () => 4,
    height: () => 3,
    dispose: () => {
      throw new Error("old presentation cleanup failed");
    },
  };
  const nextSurface = {
    width: () => 8,
    height: () => 6,
    dispose: () => {},
  };
  const surfaces = [oldSurface, nextSurface];
  const backing = {
    width: 0,
    height: 0,
    getContext: () => ({}),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const document = {
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => backing,
  };
  const output = { clearRect: () => {}, drawImage: () => {} };
  const element = {
    width: 4,
    height: 3,
    style: {},
    ownerDocument: document,
    getContext: () => output,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const host = new DomCanvasSurface(
    element as never,
    { profile: "skia", width: 4, height: 3, fixed: true, pixelated: true },
    undefined,
    undefined,
    undefined,
    async () => ({ MakeSWCanvasSurface: () => surfaces.shift() }) as never,
  );
  await host.whenReady();

  expect(() => host.command({ type: "set-backing", width: 8, height: 6 })).toThrow(
    CanvasBackingCommittedError,
  );
  expect([element.width, element.height]).toEqual([8, 6]);
  const result = host.command({ type: "borrow-skia-surface" });
  expect(result.type).toBe("canvas-skia-surface");
  if (result.type !== "canvas-skia-surface") throw new Error("missing Skia receipt");
  expect(result.receipt.current()).toBe(true);
  expect(result.receipt.surface).toBe(nextSurface as never);
  host.dispose();
});
