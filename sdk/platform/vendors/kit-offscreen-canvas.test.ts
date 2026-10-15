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
  for (let at = 3; at < pixels.length; at += 4) if (pixels[at]! > 128) count++;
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
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("image did not load"));
    image.src = new URL("vendor/tuxracer/assets/hud/herring.webp", root).href;
  });
  expect(image.width).toBeGreaterThan(0);
  expect(image.data.length).toBe(image.width * image.height * 4);
  const drawn = new OffscreenCanvas(image.width, image.height) as unknown as Pixels;
  drawn.getContext("2d").drawImage(image, 0, 0);
  expect(inked(drawn)).toBeGreaterThan(0);
});
