import { TestWidgetNode } from "../../gui/internal/test-widget-node.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { immutableImageSource, SkiaImages } from "./skia-images.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const surface = requireFixture(
  kit.MakeSurface(3, 2),
  "skia-images.test.ts:11: expected kit.MakeSurface(3, 2)",
);
surface.getCanvas().clear(kit.RED);
const snapshot = surface.makeImageSnapshot();
const bytes = requireFixture(
  snapshot.encodeToBytes(),
  "skia-images.test.ts:14: expected snapshot.encodeToBytes()",
);
snapshot.delete();
surface.dispose();

test("image ownership decodes real pixels, reuses unchanged sources and releases native images", async () => {
  let reads = 0;
  const images = new SkiaImages(kit, () => {
    return fixturePromise(() => {
      reads++;
      return bytes;
    });
  });
  const id = new TestWidgetNode("image").id;
  const first = images.set(id, "red.png");
  expect(images.set(id, "red.png")).toBe(first);
  expect(await first).toEqual({ state: "ready", width: 3, height: 2 });
  expect(reads).toBe(1);
  const pixels = requireFixture(
    images.get(id),
    "skia-images.test.ts:29: expected images.get(id)",
  ).readPixels(0, 0, {
    width: 1,
    height: 1,
    colorType: kit.ColorType.RGBA_8888,
    alphaType: kit.AlphaType.Unpremul,
    colorSpace: kit.ColorSpace.SRGB,
  });
  expect(Array.from(pixels)).toEqual([255, 0, 0, 255]);
  expect(images.nativeImages).toBe(1);
  images.delete(id);
  expect(images.nativeImages).toBe(0);
  expect(images.get(id)).toBeNull();
  images.dispose();
  expect(() => images.set(id, "red.png")).toThrow("disposed");
});

test("replacement and disposal settle waiters even when the host ignores abort", async () => {
  const requests: Array<{ resolve: (bytes: Uint8Array) => void; signal: AbortSignal }> = [];
  const images = new SkiaImages(
    kit,
    (_source, signal) => new Promise((resolve) => requests.push({ resolve, signal })),
  );
  const id = new TestWidgetNode("image").id;
  const old = images.set(id, "old.png");
  const current = images.set(id, "current.png");
  expect(await old).toEqual({ state: "cancelled" });
  expect(requests[0].signal.aborted).toBe(true);
  requests[0].resolve(bytes);
  await Promise.resolve();
  expect(images.nativeImages).toBe(0);
  expect(images.pending).toBe(1);
  images.dispose();
  expect(await current).toEqual({ state: "cancelled" });
  expect(requests[1].signal.aborted).toBe(true);
  requests[1].resolve(bytes);
  await Promise.resolve();
  expect(images.pending).toBe(0);
  expect(images.nativeImages).toBe(0);
});

test("read and decode failures are observable and a replacement can recover", async () => {
  const images = new SkiaImages(kit, (source) => {
    return fixturePromise(() => {
      if (source === "missing") throw new Error("Missing asset");
      return source === "bad" ? new Uint8Array([1, 2, 3]) : bytes;
    });
  });
  const id = new TestWidgetNode("image").id;
  expect((await images.set(id, "missing")).state).toBe("error");
  expect((await images.set(id, "bad")).state).toBe("error");
  expect(images.pending).toBe(0);
  expect(images.nativeImages).toBe(0);
  expect((await images.set(id, "good")).state).toBe("ready");
  images.dispose();
  expect(images.nativeImages).toBe(0);
});

test("SVG images use host pixels at intrinsic size and release stale rasterization", async () => {
  const svg = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>',
  );
  let finish!: (pixels: { width: number; height: number; data: Uint8ClampedArray }) => void;
  const images = new SkiaImages(
    kit,
    () => fixturePromise(() => svg),
    undefined,
    async (_bytes, _signal, size) => {
      expect(size).toBe("intrinsic");
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  );
  const id = new TestWidgetNode("image").id;
  const old = images.set(id, "old.svg");
  await Promise.resolve();
  const next = images.set(id, "next.svg");
  expect(await old).toEqual({ state: "cancelled" });
  await Promise.resolve();
  finish({ width: 4, height: 3, data: new Uint8ClampedArray(4 * 3 * 4).fill(255) });
  expect(await next).toEqual({ state: "ready", width: 4, height: 3 });
  expect(images.nativeImages).toBe(1);
  images.dispose();
  expect(images.nativeImages).toBe(0);
});

test("a host with both draws SVG off its thread, falling back to its own document", async () => {
  const svg = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>',
  );
  const text = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><text>a</text></svg>',
  );
  const sources: Record<string, Uint8Array> = { "a.svg": svg, "b.svg": svg, "text.svg": text };
  let documents = 0;
  let rasters = 0;
  let fail = false;
  const images = new SkiaImages(
    kit,
    (source) => fixturePromise(() => requireFixture(sources[source], `no ${source}`)),
    () => {
      documents++;
      return {
        width: 4,
        height: 3,
        render: (canvas) => {
          canvas.clear(kit.RED);
        },
        delete: () => {},
      };
    },
    (_bytes, _signal) => {
      rasters++;
      return fail
        ? Promise.reject(new Error("raster worker failed"))
        : Promise.resolve({
            width: 4,
            height: 3,
            data: new Uint8ClampedArray(4 * 3 * 4).fill(255),
          });
    },
  );
  expect(await images.set(new TestWidgetNode("image").id, "a.svg")).toEqual({
    state: "ready",
    width: 4,
    height: 3,
  });
  expect([rasters, documents]).toEqual([1, 0]);
  fail = true;
  expect(await images.set(new TestWidgetNode("image").id, "b.svg")).toEqual({
    state: "ready",
    width: 4,
    height: 3,
  });
  expect([rasters, documents]).toEqual([2, 1]);
  // Text needs the desktop's fonts: the host's own document draws it.
  fail = false;
  expect(await images.set(new TestWidgetNode("image").id, "text.svg")).toEqual({
    state: "ready",
    width: 4,
    height: 3,
  });
  expect([rasters, documents]).toEqual([2, 2]);
  images.dispose();
});

test("widgets showing one URL share its decoded image, kept after the last goes", async () => {
  let reads = 0;
  const read = () =>
    fixturePromise(() => {
      reads++;
      return bytes;
    });
  const images = new SkiaImages(kit, read);
  const other = new SkiaImages(kit, read);
  const a = new TestWidgetNode("image").id;
  const b = new TestWidgetNode("image").id;
  try {
    expect(await images.set(a, "shared-red.png")).toMatchObject({ state: "ready" });
    expect(await other.set(b, "shared-red.png")).toMatchObject({ state: "ready" });
    expect(reads).toBe(1);
    expect(other.get(b)).toBe(images.get(a));
    images.delete(a);
    // Still shown by b: its image stays usable.
    expect(other.get(b)?.width()).toBe(3);
    other.delete(b);
    expect(images.idleBytes).toBeGreaterThanOrEqual(3 * 2 * 4);
    // Scrolled back into view: drawn from the idle image, not read again.
    expect(await images.set(a, "shared-red.png")).toMatchObject({ state: "ready" });
    expect(reads).toBe(1);
    expect(images.get(a)?.height()).toBe(2);
  } finally {
    images.dispose();
    other.dispose();
  }
});

test("only sources that cannot change are shared; a remote or file URL is read per widget", async () => {
  expect(immutableImageSource("data:image/png;base64,AAAA")).toBe(true);
  expect(immutableImageSource("blob:http://localhost/3f2a")).toBe(true);
  expect(immutableImageSource("img/icons/x.png")).toBe(true);
  expect(immutableImageSource("/img/icons/x.png")).toBe(true);
  expect(immutableImageSource("https://example.com/avatar.png")).toBe(false);
  expect(immutableImageSource("file:///Users/me/picture.png")).toBe(false);
  // The server's picture changes under the same URL: a widget shown after
  // the change reads it again instead of sharing the first decode.
  const blue = (() => {
    const surface = requireFixture(kit.MakeSurface(3, 2), "blue surface");
    surface.getCanvas().clear(kit.BLUE);
    const image = surface.makeImageSnapshot();
    const encoded = requireFixture(image.encodeToBytes(), "blue bytes");
    image.delete();
    surface.dispose();
    return encoded;
  })();
  let served = bytes;
  let reads = 0;
  const images = new SkiaImages(kit, () =>
    fixturePromise(() => {
      reads++;
      return served;
    }),
  );
  const a = new TestWidgetNode("image").id;
  const b = new TestWidgetNode("image").id;
  const pixel = (id: typeof a) =>
    Array.from(
      requireFixture(images.get(id), "image").readPixels(0, 0, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
    );
  try {
    const url = "https://example.com/avatar.png";
    expect(await images.set(a, url)).toMatchObject({ state: "ready" });
    served = blue;
    expect(await images.set(b, url)).toMatchObject({ state: "ready" });
    expect(reads).toBe(2);
    expect(pixel(a)).toEqual([255, 0, 0, 255]);
    expect(pixel(b)).toEqual([0, 0, 255, 255]);
    // Not shared, so not kept idle either: each widget's image is its own.
    const idle = images.idleBytes;
    images.delete(a);
    images.delete(b);
    expect(images.idleBytes).toBe(idle);
    expect(images.nativeImages).toBe(0);
  } finally {
    images.dispose();
  }
});
