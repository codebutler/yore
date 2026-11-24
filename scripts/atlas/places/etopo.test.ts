import { describe, expect, test } from "bun:test";
import { EtopoWindow, checkHeader, type GridSpec } from "./etopo.ts";

// A 2°×2° grid at 2 samples a degree: 5×5 samples from lon 0, lat 2 down to 0.
const spec: GridSpec = { ncols: 5, nrows: 5, spd: 2, left: 0, top: 2 };
const grid = (): Uint8Array => {
  const out = new Uint8Array(spec.ncols * spec.nrows * 2);
  const dv = new DataView(out.buffer);
  for (let r = 0; r < spec.nrows; r++)
    for (let c = 0; c < spec.ncols; c++) dv.setInt16((r * spec.ncols + c) * 2, r * 10 + c, true);
  return out;
};

describe("etopo window", () => {
  test("cuts cells with shared edges, in any chunking", () => {
    for (const size of [1, 3, 7, 50]) {
      const w = new EtopoWindow(
        [
          [1, 0],
          [0, 1],
        ],
        spec,
      );
      const g = grid();
      for (let i = 0; i < g.length; i += size) w.push(g.subarray(i, i + size));
      const [se, nw] = w.finish();
      // Cell (1, 0): rows 2..4, columns 2..4.
      expect([...(se?.samples ?? [])]).toEqual([22, 23, 24, 32, 33, 34, 42, 43, 44]);
      // Cell (0, 1): rows 0..2, columns 0..2.
      expect([...(nw?.samples ?? [])]).toEqual([0, 1, 2, 10, 11, 12, 20, 21, 22]);
    }
  });

  test("a short grid or an outside cell fails", () => {
    const w = new EtopoWindow([[0, 0]], spec);
    w.push(grid().subarray(0, 20));
    expect(() => w.finish()).toThrow(/rows/);
    expect(() => new EtopoWindow([[2, 0]], spec)).toThrow(/outside/);
  });

  test("the header must be ETOPO1's layout", () => {
    const hdr = (cell: string) =>
      `NCOLS 5\nNROWS 5\nXLLCENTER 0\nYLLCENTER 0\nCELLSIZE ${cell}\nBYTEORDER LSBFIRST\nNUMBERTYPE 2_BYTE_INTEGER\nZUNITS METERS\n`;
    expect(() => {
      checkHeader(hdr("0.5"), spec);
    }).not.toThrow();
    expect(() => {
      checkHeader(hdr("0.25"), spec);
    }).toThrow(/CELLSIZE/);
  });
});
