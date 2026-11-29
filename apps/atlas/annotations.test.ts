import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { annotationLabel, hitAnnotation, simplifyStroke } from "./annotations.ts";
import type { Annotation, LonLat } from "./trip-file.ts";

const K = Math.cos((38 * Math.PI) / 180);
// 100 px per degree of latitude: 1 px is 0.01° of latitude.
const SCALE = 100;

describe("annotations", () => {
  test("hit a line within 6 px, miss at 8", () => {
    const line: Annotation = {
      id: "l1",
      kind: "line",
      points: [
        [-100, 40],
        [-99, 40],
      ],
      n: 1,
    };
    // 5 px and 8 px north of the line's middle.
    expect(hitAnnotation([line], -99.5, 40.05, SCALE)).toBe("l1");
    expect(hitAnnotation([line], -99.5, 40.08, SCALE)).toBeNull();
    // East of the end, in projected pixels: 5 px hits, 8 px misses.
    expect(hitAnnotation([line], -99 + 0.05 / K, 40, SCALE)).toBe("l1");
    expect(hitAnnotation([line], -99 + 0.08 / K, 40, SCALE)).toBeNull();
  });

  test("hit text inside its box", () => {
    const text: Annotation = { id: "t1", kind: "text", at: [-100, 40], text: "Lunch", n: 1 };
    // Unmeasured: 5 characters × 8 px = 40 px wide, 14 px tall, centred.
    const right = (pxs: number) => -100 + pxs / (K * SCALE);
    expect(hitAnnotation([text], right(30), 40.05, SCALE)).toBe("t1");
    expect(hitAnnotation([text], right(50), 40, SCALE)).toBeNull();
    expect(hitAnnotation([text], right(10), 40.1, SCALE)).toBeNull();
    // Measured narrower by the worker: 20 px.
    const boxes = new Map([["Lunch", { w: 20, h: 14 }]]);
    expect(hitAnnotation([text], right(30), 40, SCALE, boxes)).toBeNull();
    expect(hitAnnotation([text], right(15), 40, SCALE, boxes)).toBe("t1");
  });

  test("the topmost annotation wins", () => {
    const a: Annotation = {
      id: "a",
      kind: "highlight",
      points: [
        [0, 0],
        [1, 0],
      ],
      n: 1,
    };
    const b: Annotation = {
      id: "b",
      kind: "line",
      points: [
        [0, 0],
        [1, 0],
      ],
      n: 2,
    };
    expect(hitAnnotation([a, b], 0.5, 0, SCALE)).toBe("b");
  });

  test("simplify keeps ends and drops collinear points", () => {
    const stroke: LonLat[] = Array.from({ length: 100 }, (_, i) => [-100 + i * 0.01, 40]);
    const out = simplifyStroke(stroke, 2, SCALE);
    expect(out).toEqual([
      requiredFixtureValue(stroke[0], "stroke[0]"),
      requiredFixtureValue(stroke[99], "stroke[99]"),
    ]);
    // A corner survives.
    const corner: LonLat[] = [
      [0, 0],
      [0.5, 0],
      [1, 0],
      [1, 0.5],
      [1, 1],
    ];
    expect(simplifyStroke(corner, 2, SCALE)).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
  });

  test("labels per kind", () => {
    expect(annotationLabel({ id: "a", kind: "line", points: [], n: 1 })).toBe("Draw Line");
    expect(annotationLabel({ id: "a", kind: "highlight", points: [], n: 1 })).toBe("Highlight");
    expect(annotationLabel({ id: "a", kind: "text", at: [0, 0], text: "x", n: 1 })).toBe(
      "Add Text",
    );
  });
});
