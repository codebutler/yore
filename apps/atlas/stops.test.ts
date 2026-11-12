import { describe, expect, test } from "bun:test";
import { optimizeOrder } from "./stops.ts";

/** Distance matrix of points on a line. */
function lineDist(xs: number[]): Float64Array {
  const n = xs.length;
  const d = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) d[i * n + j] = Math.abs(xs[i]! - xs[j]!);
  return d;
}

describe("optimizeOrder", () => {
  test("optimize keeps ends and beats input order on a zig-zag", () => {
    const xs = [0, 50, 10, 40, 20, 30, 60];
    const order = optimizeOrder(lineDist(xs), xs.length);
    expect(order[0]).toBe(0);
    expect(order[order.length - 1]).toBe(xs.length - 1);
    expect([...order].sort((a, b) => a - b)).toEqual(xs.map((_, i) => i));
    const len = (o: number[]) =>
      o.reduce((t, v, i) => (i ? t + Math.abs(xs[v]! - xs[o[i - 1]!]!) : 0), 0);
    expect(len(order)).toBeLessThan(len(xs.map((_, i) => i)));
    expect(len(order)).toBe(60);
  });

  test("optimize is a no-op for ≤ 3 stops", () => {
    for (const n of [0, 1, 2, 3]) {
      const xs = Array.from({ length: n }, (_, i) => (i * 7) % 5);
      expect(optimizeOrder(lineDist(xs), n)).toEqual(xs.map((_, i) => i));
    }
  });
});
