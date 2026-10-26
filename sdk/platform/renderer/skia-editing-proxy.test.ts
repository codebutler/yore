import { expect, test } from "bun:test";
import {
  editingProxy,
  EditingGeometryPending,
  awaitEditingGeometry,
} from "./skia-editing-proxy.ts";

test("pending exact geometry coalesces, caches affinity, and releases its owner once", async () => {
  const calls: unknown[] = [];
  let disposed = 0;
  const shape = editingProxy(
    { width: 100000, height: 20 },
    async (method, args) => {
      calls.push([method, args]);
      return { left: args[0] + args[1], top: 0, width: 1, height: 20 };
    },
    () => {},
    () => {
      disposed++;
    },
  );
  expect(() => shape.caret(50000, -1)).toThrow(EditingGeometryPending);
  expect(() => shape.caret(50000, -1)).toThrow(EditingGeometryPending);
  expect(await awaitEditingGeometry(() => shape.caret(50000, -1))).toMatchObject({ left: 49999 });
  expect(shape.caret(50000, -1).left).toBe(49999);
  expect(await awaitEditingGeometry(() => shape.caret(50000, 1))).toMatchObject({ left: 50001 });
  expect(calls).toHaveLength(2);
  shape.dispose();
  shape.dispose();
  expect(disposed).toBe(1);
  expect(() => shape.caret(0)).toThrow("disposed");
});

test("geometry failures preserve identity, including undefined, without synchronous fallback", async () => {
  for (const failure of [new Error("worker died"), undefined]) {
    const shape = editingProxy(
      { width: 1, height: 20 },
      () => Promise.reject(failure),
      () => {},
      () => {},
    );
    let caught = false;
    try {
      await awaitEditingGeometry(() => shape.hit(1, 1));
    } catch (error) {
      caught = true;
      expect(error).toBe(failure);
    }
    expect(caught).toBe(true);
    shape.dispose();
  }
});

test("geometry LRU bounds retained answers during sustained pointer movement", async () => {
  let queries = 0;
  const shape = editingProxy(
    { width: 1000, height: 20 },
    async () => ++queries,
    () => {},
    () => {},
  );
  for (let x = 0; x < 600; x++) await awaitEditingGeometry(() => shape.hit(x, 0));
  expect(shape.hit(599, 0)).toBe(600);
  expect(await awaitEditingGeometry(() => shape.hit(0, 0))).toBe(601);
  shape.dispose();
});
