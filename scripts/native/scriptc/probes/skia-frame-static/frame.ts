// The probe's one drawing source, shared by main.ts (scriptc) and main.bun.ts
// (Bun). It follows sdk/platform/native/skia/ffi.ts's frame order: create the
// host, poll for the geometry revision, acquire, draw on the output surface,
// present, then snapshot and read back. Deterministic lines go to stdout;
// timings go to stderr on lines starting "time " (the probe runner drops them).
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type { SkiaAbi } from "./contract.ts";

const WIDTH = 400;
const HEIGHT = 300;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
// Each span is a Uint8Array allocated first, with a typed view over its
// buffer. (A generic helper taking the typed array does not compile on
// scriptc 0.4.7: `.buffer` on `Float32Array | Float64Array | Int32Array` is
// SC1090, and an `ArrayBufferView` parameter is SC2020, no lowering.)

function hex(value: number, digits: number): string {
  return value.toString(16).padStart(digits, "0");
}
function fnv1a(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte === undefined) throw new Error("Frame hash byte is missing");
    hash = Math.imul(hash ^ byte, 16777619) >>> 0;
  }
  return hash;
}

export async function runFrame(abi: SkiaAbi, label: string): Promise<void> {
  const started = performance.now();
  const ms = () => (performance.now() - started).toFixed(1);
  const fail = (what: string): never => {
    throw new Error(`${what}: ${abi.error()}`);
  };
  const outDir = process.argv[2] ?? `${tmpdir()}/skia-frame-static/out`;
  mkdirSync(outDir, { recursive: true });
  console.log(`abi: version ${String(abi.version())}, live ${String(abi.live())}`);
  // Exercise the error path once (in scriptc: a pointer return copied out
  // with strlen + bcopy): a canvas of a surface that was never made fails.
  console.log(`error probe: ${String(abi.surfaceCanvas(0x7fffffff))} "${abi.error()}"`);

  const host = abi.hostCreate(WIDTH, HEIGHT, 0, 0);
  if (!host) fail("ys_host_create");
  console.error(`time ${label} host_create ${ms()}ms`);
  const statusBytes = new Uint8Array(25 * 8);
  const status = new Float64Array(statusBytes.buffer);
  const poll = () => {
    if (abi.hostPoll(host, statusBytes) !== 1) fail("ys_host_poll");
  };
  poll();
  const width = status[0];
  const height = status[1];
  if (width === undefined || height === undefined)
    throw new Error("Native frame has no dimensions");
  const scale = width / WIDTH;
  console.log(
    `surface: ${String(width)}x${String(height)} (logical ${String(status[6])}x${String(status[7])})`,
  );

  const infoBytes = new Uint8Array(2 * 4);
  const info = new Int32Array(infoBytes.buffer);
  const fullDamage = new Uint8Array(4 * 4); // ignored with count -1
  const ltrbBytes = new Uint8Array(4 * 4);
  const ltrb = new Float32Array(ltrbBytes.buffer);
  const paint = abi.paintCreate();
  if (!paint) fail("ys_paint_create");
  const rect = (canvas: number, l: number, t: number, r: number, b: number) => {
    ltrb[0] = l * scale;
    ltrb[1] = t * scale;
    ltrb[2] = r * scale;
    ltrb[3] = b * scale;
    if (abi.canvasRect(canvas, ltrbBytes, paint) !== 1) fail("ys_canvas_rect");
  };
  const draw = (canvas: number) => {
    if (abi.canvasClear(canvas, 0.1, 0.12, 0.2, 1) !== 1) fail("ys_canvas_clear");
    abi.paintColor(paint, 0.9, 0.15, 0.1, 1);
    rect(canvas, 40, 40, 200, 160);
    abi.paintColor(paint, 0.1, 0.8, 0.3, 0.5);
    rect(canvas, 120, 100, 320, 240);
    abi.paintColor(paint, 0.2, 0.4, 1, 1);
    if (abi.canvasCircle(canvas, 300 * scale, 80 * scale, 40 * scale, paint) !== 1)
      fail("ys_canvas_circle");
  };

  // Present until one lands: the first may find no drawable (2) or hit
  // presentation backpressure, both of which a later frame recovers from.
  let surface = 0;
  let attempts = 0;
  let presented = false;
  while (!presented) {
    if (++attempts > 200) throw new Error("no frame presented after 200 attempts");
    poll();
    const revision = status[2];
    if (revision === undefined) throw new Error("Native frame has no revision");
    const frame = abi.frameAcquire(host, revision, infoBytes);
    if (!frame) {
      const error = abi.error();
      if (error.includes("backpressure") || error.includes("stale geometry")) {
        await sleep(4);
        continue;
      }
      throw new Error(`ys_frame_acquire: ${error}`);
    }
    if (!info[1])
      throw new Error(
        "direct path (no output texture); this probe expects the default output texture",
      );
    surface = info[1];
    const canvas = abi.surfaceCanvas(surface);
    if (!canvas) fail("ys_surface_canvas");
    draw(canvas);
    abi.release(canvas);
    const result = abi.framePresent(frame, fullDamage, -1);
    if (result < 0) fail("ys_frame_present");
    abi.release(frame);
    presented = result === 1;
    if (!presented) await sleep(4);
  }
  console.log("frame: presented");
  console.error(
    `time ${label} first_frame ${ms()}ms (${String(attempts)} attempt${attempts === 1 ? "" : "s"})`,
  );

  // Read the frame back from the output surface.
  const pixels = new Uint8Array(width * height * 4);
  const reader = abi.surfaceCanvas(surface);
  if (!reader || abi.canvasRead(reader, 0, 0, width, height, pixels, 3) !== 1)
    fail("ys_canvas_read");
  abi.release(reader);
  const samples: ReadonlyArray<readonly [string, number, number]> = [
    ["background", 10, 10],
    ["red", 60, 60],
    ["overlap", 160, 130],
    ["green", 250, 200],
    ["blue", 300, 80],
  ];
  for (const [name, x, y] of samples) {
    const px = Math.floor(x * scale);
    const py = Math.floor(y * scale);
    const at = (py * width + px) * 4;
    console.log(
      `pixel ${name} ${String(px)},${String(py)}: ${String(pixels[at])},${String(pixels[at + 1])},${String(pixels[at + 2])},${String(pixels[at + 3])}`,
    );
  }
  console.log(`rgba fnv1a: ${hex(fnv1a(pixels), 8)}`);
  writeFileSync(`${outDir}/${label}.rgba`, pixels);

  const image = abi.surfaceSnapshot(surface);
  if (!image) fail("ys_surface_snapshot");
  const encoded = abi.imagePng(image);
  if (!encoded) fail("ys_image_png");
  const png = new Uint8Array(abi.bytesSize(encoded));
  if (abi.bytesCopy(encoded, png) !== 1) fail("ys_bytes_copy");
  const pngHeader = new DataView(png.buffer);
  const pngWidth = pngHeader.getUint32(16);
  const pngHeight = pngHeader.getUint32(20);
  console.log(`png: ${String(pngWidth)}x${String(pngHeight)}`);
  console.error(`time ${label} png ${String(png.length)} bytes fnv1a ${hex(fnv1a(png), 8)}`);
  writeFileSync(`${outDir}/${label}.png`, png);
  abi.release(encoded);
  abi.release(image);

  // Keep the window up briefly (polling pumps SDL), then report whether it
  // was on screen.
  const shownUntil = performance.now() + 500;
  while (performance.now() < shownUntil) {
    poll();
    await sleep(16);
  }
  poll();
  console.log(`window: ${status[13] === 0 ? "visible" : "hidden or minimized"}`);

  abi.release(paint);
  abi.release(surface);
  if (abi.hostClose(host) !== 1) fail("ys_host_close");
  console.log(`closed: live ${String(abi.live())}`);
  console.error(`time ${label} total ${ms()}ms`);
}
