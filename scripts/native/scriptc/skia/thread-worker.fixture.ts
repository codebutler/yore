import { parentPort } from "node:worker_threads";
import { staticSymbols as s } from "./symbols.ts";
const port = parentPort;
if (!port) throw new Error("Native Skia thread proof requires a worker");
port.on("message", (mode: string) => {
  const surface = s.ys_surface_raster(2, 2);
  const canvas = s.ys_surface_canvas(surface);
  if (!surface || !canvas || s.ys_canvas_clear(canvas, 1, 0, 0, 1) !== 1)
    throw new Error("Worker raster drawing failed");
  const pixels = new Uint8Array(16);
  if (
    s.ys_canvas_read(canvas, 0, 0, 2, 2, pixels, pixels, 3) !== 1 ||
    pixels[0] !== 255 ||
    pixels[3] !== 255
  )
    throw new Error("Worker raster readback failed");
  // Deliberately retain both handles. Their native thread must retire them
  // after natural exit, an error, and forced termination of an infinite loop.
  port.postMessage("pixels");
  if (mode === "close") port.close();
  else if (mode === "error") throw new Error("Expected native Skia worker error");
  else {
    let counter = 0;
    for (;;) counter = (counter + 1) % 1000000;
  }
});
