import { expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { required } from "../../std/testing/required.ts";
import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";
import { bindWorkerHost } from "../worker-host.ts";
import { createNativeSkia } from "./skia/ffi.ts";
import { drawThumbnail } from "./thumbnail-drawing.ts";
import { createNativeThumbnails } from "./thumbnails.ts";
import { nativeWorkerHost } from "./worker-host.ts";

const library = process.env["YORE_SKIA_FFI_LIBRARY"];

/** A PNG whose left half is red and right half blue. */
function halves(kit: SkiaApi, width: number, height: number): Uint8Array<ArrayBuffer> {
  const surface = required(kit.MakeSurface(width, height), "a surface");
  const paint = new kit.Paint();
  try {
    const canvas = surface.getCanvas();
    canvas.clear(kit.Color(255, 0, 0));
    paint.setColor(kit.Color(0, 0, 255));
    canvas.drawRect(kit.XYWHRect(width / 2, 0, width / 2, height), paint);
    surface.flush();
    const image = surface.makeImageSnapshot();
    try {
      return new Uint8Array(required(image.encodeToBytes(), "a PNG"));
    } finally {
      image.delete();
    }
  } finally {
    paint.delete();
    surface.dispose();
  }
}

/** A flat grey PNG, a small file whatever its size. */
function flat(width: number, height: number): Uint8Array<ArrayBuffer> {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length, 0);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))),
      chunk("IEND", new Uint8Array()),
    ]),
  );
}

const at = (pixels: CanvasPixels, x: number, y: number) =>
  Array.from(pixels.data.slice((y * pixels.width + x) * 4, (y * pixels.width + x) * 4 + 4));

function checkDrawing(kit: SkiaApi): void {
  const large = required(
    drawThumbnail(kit, { kind: "image", bytes: halves(kit, 640, 320) }, 48),
    "a picture",
  );
  expect([large.width, large.height]).toEqual([48, 24]);
  expect(at(large, 10, 12)).toEqual([255, 0, 0, 255]);
  expect(at(large, 40, 12)).toEqual([0, 0, 255, 255]);
  // Its frame, over the picture's own edge.
  expect(at(large, 0, 12)).not.toEqual([255, 0, 0, 255]);

  // Pixel art is enlarged block by block: the colours stay apart.
  const small = required(
    drawThumbnail(kit, { kind: "image", bytes: halves(kit, 4, 4) }, 32),
    "a small picture",
  );
  expect([small.width, small.height]).toEqual([32, 32]);
  expect(at(small, 15, 16)).toEqual([255, 0, 0, 255]);
  expect(at(small, 16, 16)).toEqual([0, 0, 255, 255]);

  const text = required(
    drawThumbnail(kit, { kind: "text", bytes: new TextEncoder().encode("Title") }, 64),
    "a text",
  );
  expect([text.width, text.height]).toEqual([49, 64]);
  expect(at(text, 24, 50)).toEqual([255, 255, 255, 255]);
  expect(at(text, 7, 7)[0]).toBeLessThan(120);

  const data = new Uint8ClampedArray(8 * 16 * 4).fill(0);
  const page = required(
    drawThumbnail(kit, { kind: "page", pixels: { width: 8, height: 16, data } }, 32),
    "a page",
  );
  expect([page.width, page.height]).toEqual([16, 32]);
  // What the page left open is paper.
  expect(at(page, 8, 16)).toEqual([255, 255, 255, 255]);

  expect(
    drawThumbnail(kit, { kind: "image", bytes: new TextEncoder().encode("no picture") }, 48),
  ).toBeNull();
}

test("Skia draws a picture, a page and a text as thumbnails", async () => {
  checkDrawing(
    await init({
      locateFile: (name) =>
        fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
    }),
  );
});

test.skipIf(!library)("the native library draws them in a worker", async () => {
  const path = required(library, "the native library");
  const native = createNativeSkia(path);
  checkDrawing(native.kit);
  const release = bindWorkerHost(nativeWorkerHost);
  const thumbnails = createNativeThumbnails(path);
  const { engine } = thumbnails;
  try {
    const bytes = new Blob([halves(native.kit, 640, 320)]);
    const picture = required(await engine.render({ kind: "image", bytes }, 48), "a picture");
    expect(at(picture, 10, 12)).toEqual([255, 0, 0, 255]);
    expect(await engine.render({ kind: "image", bytes: new Blob(["no picture"]) }, 48)).toBeNull();
    expect(await engine.render({ kind: "video", bytes: new Blob([]) }, 48)).toBeNull();
    // A small file that unpacks to a quarter of a gigabyte is not unpacked for
    // anybody else.
    const huge = new Blob([flat(8000, 8000)]);
    expect(huge.size).toBeLessThan(100_000);
    expect(await engine.render({ kind: "image", bytes: huge }, 48, { untrusted: true })).toBeNull();
    const text = new Blob(["<h1>Title</h1>"]);
    const page = required(
      await engine.render({ kind: "text", bytes: text, page: true }, 64),
      "a page",
    );
    expect([page.width, page.height]).toEqual([49, 64]);
  } finally {
    await thumbnails.dispose();
    await release();
  }
});

test("a film's picture comes from a little way in; one that cannot be decoded, or is somebody else's, has none", async () => {
  const asked: string[] = [];
  let broken = false;
  const thumbnails = createNativeThumbnails(join("no", "library"), {
    films: (source) => {
      asked.push(`open ${String(source.length)}`);
      return {
        format: () => ({ width: 8, height: 8, duration: 5, sound: false }),
        fit: (width) => asked.push(`fit ${String(width)}`),
        made: () =>
          broken ? Promise.reject(new Error("The decoder stopped")) : Promise.resolve(true),
        seek: (seconds) => asked.push(`seek ${String(seconds)}`),
        // There is no library to draw it with here.
        take: () => null,
        next: () => null,
        over: () => false,
        close: () => asked.push("close"),
      };
    },
  });
  const bytes = new Blob(["film"]);
  expect(thumbnails.engine.movies).toBe(true);
  expect(await thumbnails.engine.render({ kind: "video", bytes }, 32)).toBeNull();
  expect(asked.splice(0)).toEqual(["open 4", "fit 64", "seek 0.5", "close"]);
  broken = true;
  expect(await thumbnails.engine.render({ kind: "video", bytes }, 32)).toBeNull();
  expect(asked.splice(0)).toEqual(["open 4", "fit 64", "close"]);
  expect(
    await thumbnails.engine.render({ kind: "video", bytes }, 32, { untrusted: true }),
  ).toBeNull();
  expect(asked).toEqual([]);
  await thumbnails.dispose();
});
