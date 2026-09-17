import { expect, test } from "bun:test";
import { nearestSurfaceRoot, shouldRouteAtRoot } from "./event-routing.ts";

test("routes a shadow event at its nearest Surface root exactly once", () => {
  const outer = {};
  const inner = {};
  const leaf = {};
  const roots = new Set([outer, inner]);
  const path = [leaf, inner, outer, {}];

  expect(nearestSurfaceRoot(path, roots)).toBe(inner);
  expect(shouldRouteAtRoot(path, inner, roots)).toBe(true);
  expect(shouldRouteAtRoot(path, outer, roots)).toBe(false);
});

test("routes non-composed Surface events at the local root", () => {
  const surfaceRoot = {};
  const leaf = {};
  const roots = new Set([surfaceRoot]);
  const path = [leaf, surfaceRoot];

  expect(shouldRouteAtRoot(path, surfaceRoot, roots)).toBe(true);
  expect(shouldRouteAtRoot(path, {}, roots)).toBe(false);
});

test("does not redirect ordinary document events", () => {
  const root = {};
  const path = [{}, root];
  expect(nearestSurfaceRoot(path, new Set())).toBeNull();
  expect(shouldRouteAtRoot(path, root, new Set())).toBe(true);
});
