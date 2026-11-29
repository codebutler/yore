import { expect, test } from "bun:test";
import { loadKitCanvasRuntime } from "./kit-offscreen-canvas.ts";

interface Pixels {
  width: number;
  height: number;
  pixels(): Uint8ClampedArray;
  getContext(kind: "2d"): CanvasRenderingContext2D;
  transferToImageBitmap(): { width: number; height: number; data: Uint8ClampedArray };
}

const root = new URL("../../../", import.meta.url).href;

function inked(canvas: Pixels): number {
  const pixels = canvas.pixels();
  let count = 0;
  for (let at = 3; at < pixels.length; at += 4) if (pixels[at] > 128) count++;
  return count;
}

test("a CanvasKit OffscreenCanvas draws arcs, text and other canvases", async () => {
  const { OffscreenCanvas, Image } = await loadKitCanvasRuntime(root);
  const source = new OffscreenCanvas(20, 20) as unknown as Pixels;
  const paint = source.getContext("2d");
  paint.strokeStyle = "#ff0000";
  paint.lineWidth = 4;
  paint.beginPath();
  paint.arc(10, 10, 6, 0, Math.PI * 2);
  paint.stroke();
  expect(inked(source)).toBeGreaterThan(20);

  const target = new OffscreenCanvas(60, 40) as unknown as Pixels;
  const context = target.getContext("2d");
  expect(context.canvas as unknown).toBe(target);
  context.drawImage(source as unknown as CanvasImageSource, 0, 0);
  context.font = "bold 20px sans-serif";
  context.fillStyle = "#000";
  context.fillText("Hi", 25, 25);
  expect(inked(target)).toBeGreaterThan(inked(source) + 20);

  // A size change keeps the context object, with a fresh backing.
  target.width = 10;
  expect(target.getContext("2d")).toBe(context);
  expect(inked(target)).toBe(0);

  // A bitmap taken from a canvas draws like the canvas did, and carries RGBA.
  const bitmap = source.transferToImageBitmap();
  expect(bitmap.data.length).toBe(20 * 20 * 4);
  const copy = new OffscreenCanvas(20, 20) as unknown as Pixels;
  copy.getContext("2d").drawImage(bitmap as unknown as CanvasImageSource, 0, 0);
  expect(inked(copy)).toBeGreaterThan(20);

  // An Image decodes from its URL and exposes RGBA pixels for a texture.
  const image = new Image() as unknown as HTMLImageElement & { data: Uint8ClampedArray };
  await new Promise<void>((resolve, reject) => {
    image.onload = () => {
      resolve();
    };
    image.onerror = () => {
      reject(new Error("image did not load"));
    };
    image.src = new URL("vendor/tuxracer/assets/hud/herring.webp", root).href;
  });
  expect(image.width).toBeGreaterThan(0);
  expect(image.data.length).toBe(image.width * image.height * 4);
  const drawn = new OffscreenCanvas(image.width, image.height) as unknown as Pixels;
  drawn.getContext("2d").drawImage(image, 0, 0);
  expect(inked(drawn)).toBeGreaterThan(0);
});

test("conic gradients sweep from their start angle", async () => {
  const { OffscreenCanvas } = await loadKitCanvasRuntime(root);
  const canvas = new OffscreenCanvas(40, 40) as unknown as Pixels;
  const context = canvas.getContext("2d");
  const gradient = context.createConicGradient(0, 20, 20);
  gradient.addColorStop(0, "red");
  gradient.addColorStop(1, "blue");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 40, 40);
  const pixels = canvas.pixels();
  const at = (x: number, y: number) => (y * 40 + x) * 4;
  // Just past the start (east, a little clockwise): red; just before it: blue.
  expect(pixels[at(38, 21)]).toBeGreaterThan(200);
  expect(pixels[at(38, 18) + 2]).toBeGreaterThan(200);
});

test("text follows textAlign", async () => {
  const { OffscreenCanvas } = await loadKitCanvasRuntime(root);
  const canvas = new OffscreenCanvas(100, 30) as unknown as Pixels;
  const context = canvas.getContext("2d");
  context.font = "bold 20px sans-serif";
  context.fillStyle = "#000";
  context.textAlign = "right";
  context.textBaseline = "middle";
  expect(context.textAlign).toBe("right");
  context.fillText("88", 100, 15);
  const pixels = canvas.pixels();
  let leftmost = 100;
  for (let y = 0; y < 30; y++)
    for (let x = 0; x < 100; x++)
      if (pixels[(y * 100 + x) * 4 + 3] > 128) leftmost = Math.min(leftmost, x);
  // Right-aligned at the edge: the ink sits in the right half, not past it.
  expect(leftmost).toBeGreaterThan(60);
  expect(leftmost).toBeLessThan(100);
});

test("createImageBitmap reads ImageData, crops, and decodes an encoded Blob", async () => {
  const { ImageData, createImageBitmap } = await loadKitCanvasRuntime(root);
  const data = new Uint8ClampedArray([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 9, 9, 9, 255,
  ]);
  const whole = await createImageBitmap(new ImageData(data, 2, 2));
  expect([whole.width, whole.height]).toEqual([2, 2]);
  expect([...whole.data]).toEqual([...data]);
  const corner = await createImageBitmap(new ImageData(data, 2, 2), 1, 1, 1, 1);
  expect([...corner.data]).toEqual([9, 9, 9, 255]);

  // A 2×1, 32-bit, top-down BMP as Greenfield writes for xrgb8888 buffers:
  // blue-green-red-x, the x byte zero (the picture is opaque).
  const header = new DataView(new ArrayBuffer(54));
  header.setUint8(0, 66);
  header.setUint8(1, 77);
  header.setUint32(2, 8, true);
  header.setUint8(10, 54);
  header.setUint32(14, 40, true);
  header.setInt32(18, 2, true);
  header.setInt32(22, -1, true);
  header.setUint16(26, 1, true);
  header.setUint16(28, 32, true);
  const pixels = new Uint8Array([0, 0, 255, 0, 255, 0, 0, 0]);
  const bmp = await createImageBitmap(new Blob([header.buffer, pixels], { type: "image/bmp" }));
  expect([...bmp.data]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
});

test("canvas text preserves caller coercion for both measurement and paint", async () => {
  const { OffscreenCanvas } = await loadKitCanvasRuntime(root);
  const canvas = new OffscreenCanvas(80, 30) as unknown as Pixels;
  const context = canvas.getContext("2d");
  context.font = "20px sans-serif";
  let conversions = 0;
  const text = {
    toString() {
      conversions++;
      return "Hi";
    },
  };
  Reflect.apply(context.fillText.bind(context), context, [text, 1, 22]);
  expect(conversions).toBe(2);
  expect(inked(canvas)).toBeGreaterThan(0);
});
