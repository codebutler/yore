/** Compare the direct WASM-4 rasterizer with the pinned vendor's own one.
 * Usage: bun scripts/wasm4-framebuffer-parity.ts
 * Opt-in because this intentionally evaluates the raster class extracted from
 * the vendored browser bundle, then runs 16,000 deterministic pixel cases.
 */
import { readFileSync } from "node:fs";
import { Wasm4Framebuffer } from "../sdk/platform/vendors/wasm4-runtime.ts";
import { WASM4_FONT } from "../sdk/platform/vendors/wasm4-font.ts";

interface ReferenceFramebuffer {
  clear(): void;
  drawLine(x1: number, y1: number, x2: number, y2: number): void;
  drawRect(x: number, y: number, width: number, height: number): void;
  drawOval(x: number, y: number, width: number, height: number): void;
  drawHLine(x: number, y: number, length: number): void;
  drawVLine(x: number, y: number, length: number): void;
  drawText(bytes: Uint8Array, x: number, y: number): void;
  blit(
    sprite: Uint8Array,
    x: number,
    y: number,
    width: number,
    height: number,
    sourceX: number,
    sourceY: number,
    stride: number,
    twoBits: boolean,
    flipX: boolean,
    flipY: boolean,
    rotate: boolean,
  ): void;
}

const source = readFileSync(new URL("../vendor/wasm4/wasm4.js", import.meta.url), "utf8");
const start = source.indexOf("class qt{");
const end = source.indexOf("}const Yt=", start) + 1;
if (start < 0 || end === 0) throw new Error("Pinned WASM-4 framebuffer class changed");
// This parity oracle deliberately loads only the raster class extracted from
// the repository-pinned WASM-4 browser bundle, with its original constants.
// oxlint-disable-next-line typescript/no-implied-eval -- intentional pinned vendor rasterizer loader
const factory = new Function("ft", "mt", "xt", `${source.slice(start, end)};return qt`);
const Reference: unknown = Reflect.apply(factory, undefined, [160, 160, WASM4_FONT]);
if (typeof Reference !== "function") throw new TypeError("Pinned WASM-4 rasterizer class missing");
function admitFramebuffer(value: unknown): ReferenceFramebuffer {
  if (value === null || typeof value !== "object")
    throw new TypeError("Pinned framebuffer instance missing");
  const call = (name: string, args: unknown[]): void => {
    const fn: unknown = Reflect.get(value, name);
    if (typeof fn !== "function") throw new TypeError(`Pinned framebuffer lacks ${name}`);
    Reflect.apply(fn, value, args);
  };
  return {
    clear(...args: Parameters<ReferenceFramebuffer["clear"]>) {
      call("clear", args);
    },
    drawLine(...args: Parameters<ReferenceFramebuffer["drawLine"]>) {
      call("drawLine", args);
    },
    drawRect(...args: Parameters<ReferenceFramebuffer["drawRect"]>) {
      call("drawRect", args);
    },
    drawOval(...args: Parameters<ReferenceFramebuffer["drawOval"]>) {
      call("drawOval", args);
    },
    drawHLine(...args: Parameters<ReferenceFramebuffer["drawHLine"]>) {
      call("drawHLine", args);
    },
    drawVLine(...args: Parameters<ReferenceFramebuffer["drawVLine"]>) {
      call("drawVLine", args);
    },
    drawText(...args: Parameters<ReferenceFramebuffer["drawText"]>) {
      call("drawText", args);
    },
    blit(...args: Parameters<ReferenceFramebuffer["blit"]>) {
      call("blit", args);
    },
  };
}

let seed = 123456789;
function random(limit: number): number {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % limit;
}

const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
const referenceMemory = new ArrayBuffer(65536);
const actual = new Wasm4Framebuffer(memory);
const expected = admitFramebuffer(Reflect.construct(Reference, [referenceMemory]));
const actualPixels = new Uint8Array(memory.buffer, 160, 6400);
const expectedPixels = new Uint8Array(referenceMemory, 160, 6400);
function compare(name: string, args: unknown[]): void {
  for (let index = 0; index < actualPixels.length; index++) {
    if (actualPixels[index] === expectedPixels[index]) continue;
    throw new Error(
      `${name} differs at byte ${String(index)}: ${String(actualPixels[index])} vs ${String(expectedPixels[index])}; arguments ${JSON.stringify(args)}`,
    );
  }
}
function prepare(): void {
  actual.clear();
  expected.clear();
  const drawColors = random(0x10000);
  new DataView(memory.buffer).setUint16(20, drawColors, true);
  new DataView(referenceMemory).setUint16(20, drawColors, true);
}

for (const kind of ["line", "rect", "oval", "hline", "vline"] as const) {
  for (let iteration = 0; iteration < 2000; iteration++) {
    prepare();
    const x = random(180) - 10;
    const y = random(180) - 10;
    const width = kind === "rect" || kind === "oval" ? random(90) : random(180) - 10;
    const height = kind === "rect" || kind === "oval" ? random(90) : random(180) - 10;
    if (kind === "line") {
      actual.line(x, y, width, height);
      expected.drawLine(x, y, width, height);
    } else if (kind === "rect") {
      actual.rect(x, y, width, height);
      expected.drawRect(x, y, width, height);
    } else if (kind === "oval") {
      actual.oval(x, y, width, height);
      expected.drawOval(x, y, width, height);
    } else if (kind === "hline") {
      actual.hline(x, y, width);
      expected.drawHLine(x, y, width);
    } else {
      actual.vline(x, y, width);
      expected.drawVLine(x, y, width);
    }
    compare(kind, [x, y, width, height]);
  }
  console.log(`PASS ${kind}: 2,000 cases`);
}

for (let iteration = 0; iteration < 4000; iteration++) {
  prepare();
  const sprite = Uint8Array.from({ length: 512 }, () => random(256));
  const x = random(180) - 10;
  const y = random(180) - 10;
  const width = random(25);
  const height = random(25);
  const sourceX = random(8);
  const sourceY = random(8);
  const stride = 32;
  const flags = random(16);
  actual.blit(sprite, x, y, width, height, sourceX, sourceY, stride, flags);
  expected.blit(
    sprite,
    x,
    y,
    width,
    height,
    sourceX,
    sourceY,
    stride,
    !!(flags & 1),
    !!(flags & 2),
    !!(flags & 4),
    !!(flags & 8),
  );
  compare("blit", [x, y, width, height, sourceX, sourceY, stride, flags]);
}
console.log("PASS blit: 4,000 cases");

for (let iteration = 0; iteration < 2000; iteration++) {
  prepare();
  const bytes = Uint8Array.from({ length: 12 }, (_, index) => (index === 11 ? 0 : random(256)));
  const x = random(170) - 10;
  const y = random(170) - 10;
  actual.text(bytes, x, y);
  expected.drawText(bytes, x, y);
  compare("text", [x, y, [...bytes]]);
}
console.log("PASS text: 2,000 cases");
