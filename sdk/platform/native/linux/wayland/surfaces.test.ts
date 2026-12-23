import { expect, spyOn, test } from "bun:test";
import { decodeWaylandEvent, type WaylandLayer } from "./server.ts";
import {
  composedScale,
  createClientSurfaces,
  layerChange,
  layersScale,
  showsWhole,
} from "./surfaces.ts";

const layer = (over: Partial<WaylandLayer> = {}): WaylandLayer => ({
  picture: 1,
  opaque: true,
  size: { width: 200, height: 100 },
  from: { x: 0, y: 0, width: 200, height: 100 },
  to: { x: 0, y: 0, width: 100, height: 50 },
  news: { x: 0, y: 0, width: 200, height: 100 },
  ...over,
});

test("a surface that is one whole picture is shown as it is; any other is composed", () => {
  const size = { width: 100, height: 50 };
  expect(showsWhole(layer(), size)).toBe(true);
  // A client's own shadow is cut away.
  expect(showsWhole(layer({ from: { x: 10, y: 10, width: 180, height: 80 } }), size)).toBe(false);
  expect(showsWhole(layer({ to: { x: 5, y: 0, width: 95, height: 50 } }), size)).toBe(false);
});

test("a surface changes where its program says it drew, and nowhere else", () => {
  const next = layer({ picture: 2, news: { x: 20, y: 10, width: 30, height: 40 } });
  expect(layerChange(layer(), next)).toEqual({
    width: 200,
    height: 100,
    boxes: [{ left: 20, top: 10, right: 50, bottom: 50 }],
  });
  const none = { x: 0, y: 0, width: 0, height: 0 };
  expect(layerChange(layer(), layer({ news: none }))?.boxes).toEqual([]);
  // The first one, another size, and one that is seen through now are whole.
  expect(layerChange(null, next)).toBeNull();
  expect(layerChange(layer({ size: { width: 100, height: 100 } }), next)).toBeNull();
  expect(layerChange(layer({ opaque: false }), next)).toBeNull();
});

test("a composed surface is as sharp as its sharpest picture", () => {
  expect(layersScale([layer({ to: { x: 0, y: 0, width: 200, height: 100 } }), layer()])).toBe(2);
  expect(layersScale([])).toBe(1);
});

test("a composed surface is no larger than a picture can be, whatever its program says", () => {
  expect(composedScale({ width: 1280, height: 800 }, 2)).toBe(2);
  expect(composedScale({ width: 8000, height: 100 }, 2)).toBeCloseTo(1.024);
  const { width, height } = { width: 2 ** 31 - 1, height: 2 ** 31 - 1 };
  const scale = composedScale({ width, height }, 4);
  expect(Math.round(width * scale)).toBe(8192);
  expect(composedScale({ width: 0, height: 0 }, 1)).toBe(1);
});

type Options = Parameters<typeof createClientSurfaces>[0];

test("a picture the GPU cannot make costs its surface that picture, and nothing else", () => {
  let refuses = true;
  const image = {} as never;
  const surfaces = createClientSurfaces({
    native: {
      kit: {},
      windowHandle: () => 1,
      adoptImage: () => {
        if (refuses) throw new Error("no texture");
        return image;
      },
    } as unknown as Options["native"],
    window: {} as Options["window"],
    server: () => ({ layers: () => [layer()], image: () => 5 }),
    rest: {} as Options["rest"],
  });
  const context = undefined as never;
  const lease = surfaces.claim(7, () => surfaces.surfaces.open(100, 50, context, () => {}));
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(lease.take()).toBeNull();
    surfaces.drawn(7, { width: 100, height: 50 });
    expect(lease.take()).toBeNull();
    // Once, not at every frame.
    expect(logged).toHaveBeenCalledTimes(1);
    refuses = false;
    surfaces.drawn(7, { width: 100, height: 50 });
    expect(lease.take()).toBe(image);
  } finally {
    logged.mockRestore();
  }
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
