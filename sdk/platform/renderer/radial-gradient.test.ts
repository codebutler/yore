import { expect, test } from "bun:test";
import { required } from "../../std/testing/required.ts";
import { radialGeometry, radialRamp, withHardStopBias } from "./radial-gradient.ts";
import { HARD_STOP_BIAS } from "./linear-gradient.ts";
import type { RgbColor, ThemeColor } from "./types.ts";
const black: RgbColor = { rgb: [0, 0, 0], opacity: 1 };
const white: RgbColor = { rgb: [255, 255, 255], opacity: 1 };
const color = (value: ThemeColor): RgbColor => {
  if (!("rgb" in value)) throw new Error("Unexpected color");
  return value;
};

test("radial stops fill missing runs and clamp decreasing positions", () => {
  const ramp = radialRamp(
    [
      { color: black },
      { color: white, position: 20 },
      { color: black },
      { color: white, position: 80 },
      { color: black, position: 50 },
      { color: white },
    ],
    color,
  );
  expect(ramp.stops.map((stop) => stop.position)).toEqual([0, 0.2, 0.5, 0.8, 0.8, 1]);
});

test("negative stops interpolate at the center and stops beyond 100 extend the radius", () => {
  const ramp = radialRamp(
    [
      { color: black, position: -100 },
      { color: white, position: 200 },
    ],
    color,
  );
  expect(ramp.extent).toBe(2);
  expect(ramp.stops[0]).toEqual({ position: 0, color: { rgb: [85, 85, 85], opacity: 1 } });
  expect(ramp.stops[1].position).toBe(1);
  expect(
    radialRamp(
      [
        { color: black, position: -50 },
        { color: white, position: -10 },
      ],
      color,
    ).stops,
  ).toEqual([
    { position: 0, color: white },
    { position: 1, color: white },
  ]);
});

test("circle and ellipse use the farthest corner from the authored center", () => {
  const rect = { left: 0, top: 0, right: 80, bottom: 40, width: 80, height: 40 };
  const stops = [{ color: black }, { color: white }];
  expect(radialGeometry({ shape: "circle", center: [50, 50], stops }, rect).rx).toBeCloseTo(
    Math.sqrt(2000),
  );
  expect(radialGeometry({ shape: "ellipse", center: [25, 25], stops }, rect)).toEqual({
    x: 20,
    y: 10,
    rx: 60 * Math.SQRT2,
    ry: 30 * Math.SQRT2,
  });
});

test("radial hard-stop edges never tie with a device pixel centre at common scales", () => {
  // A ring whose edge sits 10 CSS px from a centre on a pixel centre: at
  // scale 1 (and 3) the edge lands on pixel centres along both axes, which
  // a clipped draw rounds the other way (Task 8's linear stripes).
  const rect = { left: 0.5, top: 0.5, right: 60.5, bottom: 80.5, width: 60, height: 80 };
  const stops = [
    { color: black, position: 0 },
    { color: black, position: 20 },
    { color: white, position: 20 },
    { color: white, position: 100 },
  ];
  for (const shape of ["circle", "ellipse"] as const) {
    const geometry = radialGeometry({ shape, center: [50, 50], stops }, rect);
    const ramp = withHardStopBias(radialRamp(stops, color), geometry);
    const hard = ramp.stops.findIndex(
      (stop, i) =>
        i > 0 &&
        stop.position === required(ramp.stops[i - 1], "expected preceding radial stop").position,
    );
    expect(hard).toBeGreaterThan(0);
    const hardStop = required(ramp.stops[hard], "expected radial hard stop");
    const edge = hardStop.position * ramp.extent;
    for (const scale of [1, 1.25, 1.5, 1.75, 2, 3])
      for (const [centre, radius] of [
        [geometry.x, geometry.rx],
        [geometry.y, geometry.ry],
      ] as const)
        for (const sign of [-1, 1]) {
          const device = (centre + sign * edge * radius) * scale;
          expect(Math.abs(device - Math.floor(device) - 0.5)).toBeGreaterThan(1e-3);
        }
    // The edge moves outward by the bias along the major axis, and by a
    // positive sliver no larger than that along the minor one.
    const plain = radialRamp(stops, color);
    const moved = (axis: number) =>
      (hardStop.position * ramp.extent -
        required(plain.stops[hard], "expected plain radial hard stop").position * plain.extent) *
      axis;
    expect(moved(Math.max(geometry.rx, geometry.ry))).toBeCloseTo(HARD_STOP_BIAS, 9);
    expect(moved(Math.min(geometry.rx, geometry.ry))).toBeGreaterThan(0);
    expect(moved(Math.min(geometry.rx, geometry.ry))).toBeLessThanOrEqual(HARD_STOP_BIAS + 1e-12);
  }
  // A soft gradient keeps its exact ramp.
  const soft = radialRamp([{ color: black }, { color: white }], color);
  const geometry = radialGeometry({ shape: "circle", center: [50, 50], stops }, rect);
  expect(withHardStopBias(soft, geometry)).toBe(soft);
});

test("a very flat ellipse's hard stop moves a sliver along both axes, never a pixel", () => {
  // rx 400, ry 4: a bias measured along the minor axis moved the major
  // axis's edge 100 times as far (about 1.6 CSS px).
  const geometry = { x: 200.5, y: 100.5, rx: 400, ry: 4 };
  const stops = [
    { color: black, position: 0 },
    { color: black, position: 50 },
    { color: white, position: 50 },
    { color: white, position: 100 },
  ];
  const plain = radialRamp(stops, color);
  const ramp = withHardStopBias(plain, geometry);
  const before = required(plain.stops[2], "expected original hard stop").position * plain.extent;
  const after = required(ramp.stops[2], "expected biased hard stop").position * ramp.extent;
  for (const [centre, radius] of [
    [geometry.x, geometry.rx],
    [geometry.y, geometry.ry],
  ] as const) {
    const moved = (after - before) * radius;
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThanOrEqual(1 / 32);
    // The edge sat on a pixel centre (a centre at .5, a whole radius times
    // 0.5): it is off it now, by the move.
    for (const scale of [1, 2, 3]) {
      const device = (centre + after * radius) * scale;
      const tie = Math.abs(device - Math.floor(device) - 0.5);
      expect(tie).toBeGreaterThan((moved * scale) / 2);
    }
  }
});
