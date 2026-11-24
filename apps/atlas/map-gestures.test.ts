import { describe, expect, test } from "bun:test";
import {
  MAC_WHEEL_QUANTUM,
  PINCH_MAX_STEP,
  WHEEL_ZOOM_STEP,
  WheelClassifier,
  pinchStep,
  zoomAround,
  type WheelAction,
  type WheelInput,
} from "./map-gestures.ts";

// Sample sequences shaped like what each device sends (deltas as Chrome and
// Safari report them on macOS, Windows and Linux; Firefox's line mode). Each
// row is [ms, deltaX, deltaY]; the units and modifiers are per sequence.
type Row = readonly [number, number, number];
const run = (rows: readonly Row[], extra: Partial<WheelInput> = {}): WheelAction[] => {
  const c = new WheelClassifier();
  return rows.map(([t, deltaX, deltaY]) =>
    c.classify({ deltaX, deltaY, unit: "pixel", ctrl: false, shift: false, ...extra }, t),
  );
};
const kinds = (actions: WheelAction[]) => actions.map((a) => a.kind);

// A Mac trackpad: a two-finger swipe down and to the right, then its
// momentum tail decaying at 60 Hz (macOS sends the inertia itself).
const TRACKPAD_SWIPE: Row[] = [
  [0, 0, 2],
  [16, 1, 6],
  [33, 2, 14],
  [50, 3, 22],
  [66, 2, 31],
  [83, 1, 40],
  [100, 0, 52], // the swipe's fastest sample: big, but mid-session
  [116, 0, 38],
  [133, 0, 24],
  [150, 0, 13],
  [166, 0, 6],
  [183, 0, 2],
  [200, 0, 1],
];
// A purely vertical trackpad scroll (no sideways part at all).
const TRACKPAD_VERTICAL: Row[] = [
  [0, 0, -1],
  [16, 0, -3],
  [33, 0, -7.5],
  [50, 0, -12],
  [66, 0, -9],
  [83, 0, -4],
];
// A mouse wheel on macOS Chrome/Safari: whole multiples of the quantum, the
// later ones accelerated.
const MAC_MOUSE: Row[] = [
  [0, 0, MAC_WHEEL_QUANTUM],
  [60, 0, MAC_WHEEL_QUANTUM],
  [110, 0, 2 * MAC_WHEEL_QUANTUM],
  [150, 0, 3 * MAC_WHEEL_QUANTUM],
];
// Windows Chrome at 100% and 150% display scale; Linux Chrome.
const WINDOWS_MOUSE: Row[] = [
  [0, 0, -100],
  [80, 0, -100],
  [160, 0, -100],
];
const WINDOWS_MOUSE_150: Row[] = [
  [0, 0, 66.666664],
  [90, 0, 66.666664],
];
const LINUX_MOUSE: Row[] = [
  [0, 0, 53],
  [400, 0, -53],
];
// Chromium's trackpad pinch: ctrl-wheel in pixels, deltaY = −100·ln(step).
const PINCH_OUT: Row[] = [
  [0, 0, -1.2],
  [16, 0, -3.4],
  [33, 0, -5.1],
  [50, 0, -2.2],
];

describe("WheelClassifier", () => {
  test("a trackpad swipe pans the whole way, momentum included", () => {
    const actions = run(TRACKPAD_SWIPE);
    expect(kinds(actions).every((k) => k === "pan")).toBe(true);
    // 1:1, content follows the fingers.
    expect(actions[1]).toEqual({ kind: "pan", dx: -1, dy: -6 });
    expect(actions[6]).toEqual({ kind: "pan", dx: -0, dy: -52 });
  });

  test("a vertical-only trackpad scroll pans", () => {
    expect(kinds(run(TRACKPAD_VERTICAL)).every((k) => k === "pan")).toBe(true);
  });

  test("a Mac mouse wheel zooms a notch per sample", () => {
    const actions = run(MAC_MOUSE);
    expect(actions).toEqual(MAC_MOUSE.map(() => ({ kind: "zoom", factor: 1 / WHEEL_ZOOM_STEP })));
  });

  test("Windows and Linux mouse notches zoom", () => {
    expect(run(WINDOWS_MOUSE)[0]).toEqual({ kind: "zoom", factor: WHEEL_ZOOM_STEP });
    expect(kinds(run(WINDOWS_MOUSE))).toEqual(["zoom", "zoom", "zoom"]);
    expect(kinds(run(WINDOWS_MOUSE_150))).toEqual(["zoom", "zoom"]);
    expect(run(LINUX_MOUSE)).toEqual([
      { kind: "zoom", factor: 1 / WHEEL_ZOOM_STEP },
      { kind: "zoom", factor: WHEEL_ZOOM_STEP },
    ]);
  });

  test("Firefox's line-mode wheel zooms", () => {
    expect(run([[0, 0, 3]], { unit: "line" })).toEqual([
      { kind: "zoom", factor: 1 / WHEEL_ZOOM_STEP },
    ]);
  });

  test("Shift turns a mouse wheel sideways: still a mouse", () => {
    expect(run([[0, MAC_WHEEL_QUANTUM, 0]], { shift: true })[0]?.kind).toBe("zoom");
  });

  test("a pinch zooms continuously, by the fingers' scale", () => {
    const actions = run(PINCH_OUT, { ctrl: true });
    for (const [i, a] of actions.entries()) {
      const row = PINCH_OUT[i];
      if (!row || a.kind !== "zoom") throw new Error("expected a zoom");
      expect(a.factor).toBeCloseTo(Math.exp(-row[2] / 100), 12);
      expect(a.factor).toBeGreaterThan(1);
    }
    // The product of the steps is the pinch's total scale.
    const total = actions.reduce((p, a) => (a.kind === "zoom" ? p * a.factor : p), 1);
    expect(total).toBeCloseTo(Math.exp((1.2 + 3.4 + 5.1 + 2.2) / 100), 12);
  });

  test("Safari's pinch (marked by the host) zooms the same way", () => {
    expect(run([[0, 0, 10]], { pinch: true })[0]).toEqual({
      kind: "zoom",
      factor: Math.exp(-0.1),
    });
  });

  test("Ctrl over a mouse notch zooms a bounded step", () => {
    expect(run([[0, 0, -100]], { ctrl: true })[0]).toEqual({
      kind: "zoom",
      factor: PINCH_MAX_STEP,
    });
    expect(run([[0, 0, 3]], { ctrl: true, unit: "line" })[0]).toEqual({
      kind: "zoom",
      factor: 1 / WHEEL_ZOOM_STEP,
    });
  });

  test("a pinch inside a trackpad scroll does not end it", () => {
    const c = new WheelClassifier();
    const base = { unit: "pixel", ctrl: false, shift: false } as const;
    expect(c.classify({ ...base, deltaX: 1, deltaY: 4 }, 0).kind).toBe("pan");
    expect(c.classify({ ...base, ctrl: true, deltaX: 0, deltaY: -2 }, 16).kind).toBe("zoom");
    expect(c.classify({ ...base, deltaX: 0, deltaY: 60 }, 33).kind).toBe("pan");
  });

  test("a new session decides afresh", () => {
    const c = new WheelClassifier();
    const base = { unit: "pixel", ctrl: false, shift: false } as const;
    expect(c.classify({ ...base, deltaX: 2, deltaY: 3 }, 0).kind).toBe("pan");
    expect(c.device).toBe("trackpad");
    expect(c.classify({ ...base, deltaX: 0, deltaY: MAC_WHEEL_QUANTUM }, 1000).kind).toBe("zoom");
    expect(c.device).toBe("mouse");
  });

  test("a trackpad session never turns into a mouse, even on a big sample", () => {
    const c = new WheelClassifier();
    const base = { unit: "pixel", ctrl: false, shift: false } as const;
    c.classify({ ...base, deltaX: 0, deltaY: 3 }, 0);
    // A quantum-sized sample mid-swipe stays a pan.
    expect(c.classify({ ...base, deltaX: 0, deltaY: 2 * MAC_WHEEL_QUANTUM }, 16).kind).toBe("pan");
  });
});

describe("zoomAround", () => {
  const size = { width: 800, height: 600 };
  const world = (v: { cx: number; cy: number; scale: number }, sx: number, sy: number) => [
    (sx - size.width / 2) / v.scale + v.cx,
    (sy - size.height / 2) / v.scale + v.cy,
  ];

  test("keeps the point under the cursor fixed", () => {
    const view = { cx: 12.5, cy: -40, scale: 300 };
    for (const [sx, sy, f] of [
      [100, 50, 1.15],
      [700, 590, 1 / 1.15],
      [400, 300, 2],
      [0, 0, 0.4],
    ] as const) {
      const next = zoomAround(view, size, sx, sy, f, 2, 60000);
      expect(next.scale).toBeCloseTo(view.scale * f, 9);
      const [a, b] = world(view, sx, sy);
      const [c, d] = world(next, sx, sy);
      expect(c).toBeCloseTo(a ?? NaN, 9);
      expect(d).toBeCloseTo(b ?? NaN, 9);
    }
  });

  test("clamps the scale and still keeps the point fixed", () => {
    const view = { cx: 0, cy: 0, scale: 50000 };
    const next = zoomAround(view, size, 10, 20, 4, 2, 60000);
    expect(next.scale).toBe(60000);
    const [a, b] = world(view, 10, 20);
    const [c, d] = world(next, 10, 20);
    expect(c).toBeCloseTo(a ?? NaN, 9);
    expect(d).toBeCloseTo(b ?? NaN, 9);
  });

  test("many small pinch steps compose to one zoom", () => {
    let v = { cx: 3, cy: 4, scale: 100 };
    for (let i = 0; i < 20; i++) v = zoomAround(v, size, 250, 410, 1.05, 2, 60000);
    const once = zoomAround({ cx: 3, cy: 4, scale: 100 }, size, 250, 410, 1.05 ** 20, 2, 60000);
    expect(v.scale).toBeCloseTo(once.scale, 6);
    expect(v.cx).toBeCloseTo(once.cx, 9);
    expect(v.cy).toBeCloseTo(once.cy, 9);
  });
});

describe("pinchStep", () => {
  test("spreading two fingers zooms around their midpoint", () => {
    const step = pinchStep(
      [
        [100, 100],
        [200, 100],
      ],
      [
        [50, 100],
        [250, 100],
      ],
    );
    expect(step).toEqual({ cx: 150, cy: 100, factor: 2, dx: 0, dy: 0 });
  });

  test("moving both fingers together pans by the midpoint", () => {
    expect(
      pinchStep(
        [
          [100, 100],
          [200, 100],
        ],
        [
          [130, 80],
          [230, 80],
        ],
      ),
    ).toEqual({ cx: 150, cy: 100, factor: 1, dx: 30, dy: -20 });
  });

  test("the map point under the fingers' midpoint follows it", () => {
    const size = { width: 800, height: 600 };
    const view = { cx: 1, cy: 2, scale: 400 };
    const prev = [
      [300, 200],
      [400, 260],
    ] as const;
    const next = [
      [280, 210],
      [440, 290],
    ] as const;
    const s = pinchStep(prev, next);
    const zoomed = zoomAround(view, size, s.cx, s.cy, s.factor, 2, 60000);
    // The map's panBy(dx, dy) moves the centre by −d/scale.
    const moved = {
      ...zoomed,
      cx: zoomed.cx - s.dx / zoomed.scale,
      cy: zoomed.cy - s.dy / zoomed.scale,
    };
    const world = (v: typeof view, x: number, y: number) => [
      (x - size.width / 2) / v.scale + v.cx,
      (y - size.height / 2) / v.scale + v.cy,
    ];
    const [a, b] = world(view, s.cx, s.cy);
    const [c, d] = world(moved, s.cx + s.dx, s.cy + s.dy);
    expect(c).toBeCloseTo(a ?? NaN, 9);
    expect(d).toBeCloseTo(b ?? NaN, 9);
  });
});
