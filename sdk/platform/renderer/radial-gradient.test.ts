import { expect, test } from "bun:test";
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
      (stop, i) => i > 0 && stop.position === ramp.stops[i - 1]!.position,
    );
    expect(hard).toBeGreaterThan(0);
    const edge = ramp.stops[hard]!.position * ramp.extent;
    for (const scale of [1, 1.25, 1.5, 1.75, 2, 3])
      for (const [centre, radius] of [
        [geometry.x, geometry.rx],
        [geometry.y, geometry.ry],
      ] as const)
        for (const sign of [-1, 1]) {
          const device = (centre + sign * edge * radius) * scale;
          expect(Math.abs(device - Math.floor(device) - 0.5)).toBeGreaterThan(1e-3);
        }
    // Every edge moves outward by at least the bias, and by no more than a
    // sliver of a pixel.
    const plain = radialRamp(stops, color);
    const shift =
      ramp.stops[hard]!.position * ramp.extent * Math.min(geometry.rx, geometry.ry) -
      plain.stops[hard]!.position * plain.extent * Math.min(geometry.rx, geometry.ry);
    expect(shift).toBeCloseTo(HARD_STOP_BIAS, 9);
  }
  // A soft gradient keeps its exact ramp.
  const soft = radialRamp([{ color: black }, { color: white }], color);
  const geometry = radialGeometry({ shape: "circle", center: [50, 50], stops }, rect);
  expect(withHardStopBias(soft, geometry)).toBe(soft);
});
