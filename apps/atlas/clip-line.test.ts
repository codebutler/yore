import { expect, test } from "bun:test";
import { clipPolyline } from "./clip-line.ts";

const cut = (xy: number[], box: [number, number, number, number]) => {
  const out: number[][] = [];
  clipPolyline(xy, 0, xy.length / 2, box, (p) => out.push(p));
  return out;
};

test("a polyline inside the box is handed over whole", () => {
  expect(cut([1, 1, 5, 5, 9, 2], [0, 0, 10, 10])).toEqual([[1, 1, 5, 5, 9, 2]]);
});

test("a long segment is cut where it crosses the box", () => {
  expect(cut([-100, 5, 100, 5], [0, 0, 10, 10])).toEqual([[0, 5, 10, 5]]);
});

test("leaving and coming back makes two stretches; a segment outside makes none", () => {
  expect(cut([2, 2, 20, 2, 20, 8, 2, 8], [0, 0, 10, 10])).toEqual([
    [2, 2, 10, 2],
    [10, 8, 2, 8],
  ]);
  expect(cut([20, 20, 30, 30], [0, 0, 10, 10])).toEqual([]);
});

test("points a..b−1 of a longer list", () => {
  const out: number[][] = [];
  clipPolyline([0, 0, 1, 1, 2, 2, 50, 2], 1, 4, [0, 0, 10, 10], (p) => out.push(p));
  expect(out).toEqual([[1, 1, 2, 2, 10, 2]]);
});

test("splitOnGrid cuts a long stroke at grid lines into runs, each with its square", async () => {
  const { splitOnGrid } = await import("./clip-line.ts");
  const out: [number[], number, number][] = [];
  splitOnGrid([10, 5, 250, 5, 250, 20], 100, 0, 0, (r, c, w) => out.push([r, c, w]));
  expect(out).toEqual([
    [[10, 5, 100, 5], 0, 0],
    [[100, 5, 200, 5], 1, 0],
    [[200, 5, 250, 5, 250, 20], 2, 0],
  ]);
});
