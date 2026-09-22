import { describe, expect, test } from "bun:test";
import {
  arrangeIcons,
  cascade,
  clampChild,
  maximizedRect,
  nextChildRect,
  tileHorizontal,
  tileVertical,
  type MdiChild,
  type MdiRect,
} from "./mdi-area-geom.ts";

const area = { x: 11, y: 23, w: 600, h: 360 };
const iconSize = { w: 120, h: 24 };
const opts = { titleBarHeight: 24, iconSize };
const children = (n: number): (MdiChild & { id: number })[] =>
  Array.from({ length: n }, (_, id) => ({ id, x: -99, y: -99, w: 999, h: 999 }));
const rect = ({ x, y, w, h }: MdiRect): MdiRect => ({ x, y, w, h });

function inside(a: MdiRect, r: MdiRect): void {
  expect(r.x).toBeGreaterThanOrEqual(a.x);
  expect(r.y).toBeGreaterThanOrEqual(a.y);
  expect(r.x + r.w).toBeLessThanOrEqual(a.x + a.w);
  expect(r.y + r.h).toBeLessThanOrEqual(a.y + a.h);
  for (const v of Object.values(rect(r))) expect(Number.isSafeInteger(v)).toBe(true);
  expect(r.w).toBeGreaterThanOrEqual(0);
  expect(r.h).toBeGreaterThanOrEqual(0);
}

function overlap(a: MdiRect, b: MdiRect): boolean {
  return (
    a.w > 0 &&
    a.h > 0 &&
    b.w > 0 &&
    b.h > 0 &&
    a.x < b.x + b.w &&
    b.x < a.x + a.w &&
    a.y < b.y + b.h &&
    b.y < a.y + a.h
  );
}

// Exact column-major rect fixtures on a 120x120 area: each tuple is x,y,w,h.
// Five and seven are intentional ragged columns, not a padded rectangular grid.
const layouts: [number[][], number[][]][] = [
  [[[0, 0, 120, 120]], [[0, 0, 120, 120]]],
  [
    [
      [0, 0, 120, 60],
      [0, 60, 120, 60],
    ],
    [
      [0, 0, 60, 120],
      [60, 0, 60, 120],
    ],
  ],
  [
    [
      [0, 0, 120, 40],
      [0, 40, 120, 40],
      [0, 80, 120, 40],
    ],
    [
      [0, 0, 40, 120],
      [40, 0, 40, 120],
      [80, 0, 40, 120],
    ],
  ],
  [
    [
      [0, 0, 60, 60],
      [0, 60, 60, 60],
      [60, 0, 60, 60],
      [60, 60, 60, 60],
    ],
    [
      [0, 0, 60, 60],
      [0, 60, 60, 60],
      [60, 0, 60, 60],
      [60, 60, 60, 60],
    ],
  ],
  [
    [
      [0, 0, 60, 60],
      [0, 60, 60, 60],
      [60, 0, 60, 40],
      [60, 40, 60, 40],
      [60, 80, 60, 40],
    ],
    [
      [0, 0, 60, 60],
      [0, 60, 60, 60],
      [60, 0, 60, 40],
      [60, 40, 60, 40],
      [60, 80, 60, 40],
    ],
  ],
  [
    [
      [0, 0, 60, 40],
      [0, 40, 60, 40],
      [0, 80, 60, 40],
      [60, 0, 60, 40],
      [60, 40, 60, 40],
      [60, 80, 60, 40],
    ],
    [
      [0, 0, 40, 60],
      [0, 60, 40, 60],
      [40, 0, 40, 60],
      [40, 60, 40, 60],
      [80, 0, 40, 60],
      [80, 60, 40, 60],
    ],
  ],
  [
    [
      [0, 0, 60, 40],
      [0, 40, 60, 40],
      [0, 80, 60, 40],
      [60, 0, 60, 30],
      [60, 30, 60, 30],
      [60, 60, 60, 30],
      [60, 90, 60, 30],
    ],
    [
      [0, 0, 40, 60],
      [0, 60, 40, 60],
      [40, 0, 40, 60],
      [40, 60, 40, 60],
      [80, 0, 40, 40],
      [80, 40, 40, 40],
      [80, 80, 40, 40],
    ],
  ],
  [
    [
      [0, 0, 60, 30],
      [0, 30, 60, 30],
      [0, 60, 60, 30],
      [0, 90, 60, 30],
      [60, 0, 60, 30],
      [60, 30, 60, 30],
      [60, 60, 60, 30],
      [60, 90, 60, 30],
    ],
    [
      [0, 0, 30, 60],
      [0, 60, 30, 60],
      [30, 0, 30, 60],
      [30, 60, 30, 60],
      [60, 0, 30, 60],
      [60, 60, 30, 60],
      [90, 0, 30, 60],
      [90, 60, 30, 60],
    ],
  ],
  [
    [
      [0, 0, 40, 40],
      [0, 40, 40, 40],
      [0, 80, 40, 40],
      [40, 0, 40, 40],
      [40, 40, 40, 40],
      [40, 80, 40, 40],
      [80, 0, 40, 40],
      [80, 40, 40, 40],
      [80, 80, 40, 40],
    ],
    [
      [0, 0, 40, 40],
      [0, 40, 40, 40],
      [0, 80, 40, 40],
      [40, 0, 40, 40],
      [40, 40, 40, 40],
      [40, 80, 40, 40],
      [80, 0, 40, 40],
      [80, 40, 40, 40],
      [80, 80, 40, 40],
    ],
  ],
];

for (const [name, tile, fixture] of [
  ["horizontal", tileHorizontal, 0],
  ["vertical", tileVertical, 1],
] as const) {
  describe(`tile ${name}`, () => {
    for (let n = 1; n <= 9; n++) {
      test(`exact ${n}-child layout`, () => {
        const input = children(n);
        const result = tile({ x: 0, y: 0, w: 120, h: 120 }, input, iconSize);
        expect(result.map(({ x, y, w, h }) => [x, y, w, h])).toEqual(layouts[n - 1][fixture]);
        expect(result.map((r) => r.id)).toEqual(input.map((r) => r.id));
      });
    }

    test("minimized children keep identity and reserve all packed icon rows", () => {
      const icons = children(6).map((r) => ({ ...r, minimized: true }));
      const normal = children(5);
      const input = [normal[0], ...icons, ...normal.slice(1)];
      const result = tile(area, input, iconSize);
      for (let i = 0; i < icons.length; i++) expect(result[i + 1]).toBe(icons[i]);
      const usable = { ...area, h: 312 };
      expect(result.filter((r) => !r.minimized)).toEqual(tile(usable, normal, iconSize));
      for (const r of result.filter((r) => !r.minimized)) inside(usable, r);
    });

    test("empty and all-minimized input", () => {
      expect(tile(area, [], iconSize)).toEqual([]);
      const input = children(3).map((r) => ({ ...r, minimized: true }));
      expect(tile(area, input, iconSize)).toEqual(input);
      expect(tile(area, input, iconSize)[0]).toBe(input[0]);
    });

    test("cells fill the usable area even when minimums cannot fit", () => {
      const input = children(9).map((r) => ({ ...r, minW: 1000, minH: 1000 }));
      expect(tile(area, input, iconSize).map(rect)).toEqual(
        tile(area, children(9), iconSize).map(rect),
      );
    });

    test("deterministic, immutable, contained, disjoint and complete for many sizes/counts", () => {
      for (const w of [0, 1, 2, 17, 121, 601]) {
        for (const h of [0, 1, 19, 359]) {
          for (const n of [1, 2, 5, 7, 9, 10, 17, 31]) {
            const a = Object.freeze({ x: -13, y: 7, w, h });
            const input = Object.freeze(children(n).map((r) => Object.freeze(r)));
            const result = tile(a, input, iconSize);
            expect(result).toEqual(tile(a, input, iconSize));
            expect(result.reduce((sum, r) => sum + r.w * r.h, 0)).toBe(w * h);
            for (let i = 0; i < n; i++) {
              inside(a, result[i]);
              for (let j = i + 1; j < n; j++) expect(overlap(result[i], result[j])).toBe(false);
            }
          }
        }
      }
    });
  });
}

test("tile remainders go to the earliest columns and rows", () => {
  expect(tileVertical({ x: 11, y: 23, w: 101, h: 103 }, children(5), iconSize).map(rect)).toEqual([
    { x: 11, y: 23, w: 51, h: 52 },
    { x: 11, y: 75, w: 51, h: 51 },
    { x: 62, y: 23, w: 50, h: 35 },
    { x: 62, y: 58, w: 50, h: 34 },
    { x: 62, y: 92, w: 50, h: 34 },
  ]);
});

describe("cascade and new-child placement", () => {
  test("caption steps, area-derived size, wrap, unchanged z-order", () => {
    const input = children(8);
    const result = cascade(area, input, opts);
    expect(result.map((r) => r.id)).toEqual(input.map((r) => r.id));
    expect(result.map(rect)).toEqual(
      [0, 24, 48, 72, 96, 120, 0, 24].map((d) => ({
        x: 11 + d,
        y: 23 + d,
        w: 480,
        h: 240,
      })),
    );
    for (let i = 0; i < result.length; i++)
      expect(nextChildRect(area, i, opts)).toEqual(rect(result[i]));
  });

  test("minimized children neither move nor advance the diagonal", () => {
    const input = children(3);
    input[1].minimized = true;
    const result = cascade(area, input, { titleBarHeight: 24 });
    expect(result[1]).toBe(input[1]);
    expect(rect(result[2])).toEqual({ x: 35, y: 47, w: 480, h: 240 });
  });

  test("fitting minimums enlarge children and can force an early wrap", () => {
    const input = children(4);
    input[2].minW = 590;
    input[2].minH = 350;
    expect(cascade(area, input, opts).map(rect)).toEqual([
      { x: 11, y: 23, w: 480, h: 240 },
      { x: 35, y: 47, w: 480, h: 240 },
      { x: 11, y: 23, w: 590, h: 350 },
      { x: 35, y: 47, w: 480, h: 240 },
    ]);
    expect(nextChildRect(area, 100, { titleBarHeight: 24, minW: 590, minH: 350 })).toEqual({
      x: 11,
      y: 23,
      w: 590,
      h: 350,
    });
  });

  test("oversized minimums are capped to the area", () => {
    const input = children(2).map((r) => ({ ...r, minW: 9999, minH: 9999 }));
    expect(cascade(area, input, opts).map(rect)).toEqual([area, area]);
  });

  test("reserves the same icon band as tiling", () => {
    const input = [...children(6).map((r) => ({ ...r, minimized: true })), ...children(8)];
    const result = cascade(area, input, opts).filter((r) => !r.minimized);
    expect(result).toEqual(cascade({ ...area, h: 312 }, children(8), opts));
  });

  test("empty input and zero caption step", () => {
    expect(cascade(area, [], opts)).toEqual([]);
    expect(cascade(area, children(2), { titleBarHeight: 0 }).map(rect)).toEqual([area, area]);
    expect(nextChildRect(area, 999, { titleBarHeight: 0 })).toEqual(area);
  });

  test("a narrow nonempty pane never cascades children down to zero width", () => {
    const a = { x: 0, y: 0, w: 24, h: 360 };
    expect(cascade(a, children(3), opts).map(rect)).toEqual([a, a, a]);
    expect(nextChildRect(a, 9, opts)).toEqual(a);
  });

  test("containment, determinism, minimums and no mutation across degenerate areas", () => {
    for (const w of [0, 1, 13, 101, 601]) {
      for (const h of [0, 1, 103, 359]) {
        for (const step of [0, 1, 23, 1000]) {
          const a = Object.freeze({ x: -9, y: 11, w, h });
          const input = Object.freeze(
            children(30).map((r) =>
              Object.freeze({
                ...r,
                minW: r.id * 17,
                minH: r.id * 11,
              }),
            ),
          );
          const options = { titleBarHeight: step };
          const result = cascade(a, input, options);
          expect(result).toEqual(cascade(a, input, options));
          for (const r of result) {
            inside(a, r);
            expect(r.w).toBeGreaterThanOrEqual(Math.min(w, r.minW));
            expect(r.h).toBeGreaterThanOrEqual(Math.min(h, r.minH));
            inside(a, nextChildRect(a, r.id, { ...options, minW: r.minW, minH: r.minH }));
          }
        }
      }
    }
  });
});

describe("icons", () => {
  test("bottom-left rows wrap upward in input order", () => {
    const input = children(7);
    expect(arrangeIcons({ x: 11, y: 23, w: 250, h: 100 }, input, iconSize).map(rect)).toEqual(
      [
        [11, 99],
        [131, 99],
        [11, 75],
        [131, 75],
        [11, 51],
        [131, 51],
        [11, 27],
      ].map(([x, y]) => ({ x, y, ...iconSize })),
    );
    expect(arrangeIcons(area, input, iconSize).map((r) => r.id)).toEqual(input.map((r) => r.id));
    expect(arrangeIcons(area, [], iconSize)).toEqual([]);
  });

  test("oversized icons and too many rows stay inside, overlapping at the top", () => {
    const a = { x: 10, y: 20, w: 40, h: 10 };
    expect(arrangeIcons(a, children(3), iconSize).map(rect)).toEqual([a, a, a]);
    const input = [...children(3).map((r) => ({ ...r, minimized: true })), ...children(1)];
    expect(rect(tileHorizontal(a, input, iconSize)[3])).toEqual({ ...a, h: 0 });
  });

  test("zero dimensions never divide by zero", () => {
    for (const a of [area, { x: 0, y: 0, w: 0, h: 0 }]) {
      for (const size of [
        { w: 0, h: 0 },
        { w: 0, h: 24 },
        { w: 120, h: 0 },
      ]) {
        for (const r of arrangeIcons(a, children(10), size)) inside(a, r);
      }
    }
  });
});

describe("clamp and maximize", () => {
  test("desktop's 50px horizontal / 14px vertical reachability rule", () => {
    expect(clampChild(area, { x: -1000, y: -1000, w: 200, h: 100 }, opts)).toEqual({
      x: -139,
      y: 23,
      w: 200,
      h: 100,
    });
    expect(clampChild(area, { x: 1000, y: 1000, w: 200, h: 100 }, opts)).toEqual({
      x: 561,
      y: 369,
      w: 200,
      h: 100,
    });
    expect(clampChild(area, { x: 40, y: 50, w: 2000, h: 1000 }, opts)).toEqual({
      x: 40,
      y: 50,
      w: 2000,
      h: 1000,
    });
  });

  test("tiny titlebars, children and areas reduce the visibility margins", () => {
    expect(clampChild(area, { x: 999, y: 999, w: 10, h: 10 }, { titleBarHeight: 7 })).toEqual({
      x: 601,
      y: 376,
      w: 10,
      h: 10,
    });
    expect(
      clampChild({ x: 11, y: 23, w: 1, h: 1 }, { x: 999, y: 999, w: 200, h: 100 }, opts),
    ).toEqual({ x: 11, y: 23, w: 200, h: 100 });
  });

  test("clamp is idempotent and leaves reachable titlebar pixels", () => {
    for (const w of [1, 10, 600])
      for (const h of [1, 10, 360]) {
        const a = { x: -13, y: 17, w, h };
        for (const x of [-999, 0, 999])
          for (const y of [-999, 0, 999]) {
            const result = clampChild(a, { x, y, w: 900, h: 900 }, opts);
            expect(clampChild(a, result, opts)).toEqual(result);
            expect(overlap(a, { ...result, h: 24 })).toBe(true);
            expect(result.y).toBeGreaterThanOrEqual(a.y);
          }
      }
  });

  test("maximize returns a fresh full area in integer pixels", () => {
    expect(maximizedRect(area)).toEqual(area);
    expect(maximizedRect(area)).not.toBe(area);
    expect(maximizedRect({ x: 1.2, y: -3.6, w: 101.4, h: 99.7 })).toEqual({
      x: 1,
      y: -4,
      w: 101,
      h: 100,
    });
  });
});

test("all functions stay finite with invalid/extreme numeric inputs", () => {
  for (const value of [NaN, Infinity, -Infinity, -999, 0, 0.4, Number.MAX_VALUE]) {
    const a = { x: value, y: value, w: value, h: value };
    const options = { titleBarHeight: value, iconSize: a };
    const input = [{ ...a, minW: value, minH: value }];
    const results = [
      maximizedRect(a),
      clampChild(a, a, options),
      nextChildRect(a, value, options),
      ...cascade(a, input, options),
      ...tileHorizontal(a, input, a),
      ...tileVertical(a, input, a),
      ...arrangeIcons(a, input, a),
    ];
    for (const r of results)
      for (const n of Object.values(rect(r))) expect(Number.isSafeInteger(n)).toBe(true);
  }
});
