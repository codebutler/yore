import { expect, test } from "bun:test";
import { decodeWaylandEvent, type WaylandLayer } from "./server.ts";
import { layersScale, showsWhole } from "./surfaces.ts";

const layer = (over: Partial<WaylandLayer> = {}): WaylandLayer => ({
  picture: 1,
  opaque: true,
  size: { width: 200, height: 100 },
  from: { x: 0, y: 0, width: 200, height: 100 },
  to: { x: 0, y: 0, width: 100, height: 50 },
  ...over,
});

test("a surface that is one whole picture is shown as it is; any other is composed", () => {
  const size = { width: 100, height: 50 };
  expect(showsWhole(layer(), size)).toBe(true);
  // A client's own shadow is cut away.
  expect(showsWhole(layer({ from: { x: 10, y: 10, width: 180, height: 80 } }), size)).toBe(false);
  expect(showsWhole(layer({ to: { x: 5, y: 0, width: 95, height: 50 } }), size)).toBe(false);
});

test("a composed surface is as sharp as its sharpest picture", () => {
  expect(layersScale([layer({ to: { x: 0, y: 0, width: 200, height: 100 } }), layer()])).toBe(2);
  expect(layersScale([])).toBe(1);
});

test("an event's values are read in the server's order", () => {
  const values = new Float64Array(16);
  values.set([2, 7, 1, 0, 300, 200, 3, -4, 5, 10, 20, 300, 200, 320, 240]);
  expect(decodeWaylandEvent(values, new Uint8Array())).toEqual({
    type: "content",
    id: 7,
    width: 300,
    height: 200,
    parent: 3,
    dx: -4,
    dy: 5,
    geometry: { x: 10, y: 20, width: 300, height: 200 },
    buffer: { width: 320, height: 240 },
  });
  values.fill(0);
  values.set([3, 7]);
  expect(decodeWaylandEvent(values, new TextEncoder().encode("Títle"))).toEqual({
    type: "title",
    id: 7,
    title: "Títle",
  });
  values[0] = 99;
  expect(decodeWaylandEvent(values, new Uint8Array())).toBeNull();
});
