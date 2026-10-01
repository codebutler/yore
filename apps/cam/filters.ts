// Closed camera filters. Frames are sampled through a renderer-owned
// CanvasCameraSurface; apps never receive a native drawing context.
import {
  rgbColor,
  type CanvasCameraSurface,
  type CanvasPixels,
  type CanvasPrimitive,
} from "../../sdk/gui/toolkit.ts";
import type { DrawableFrame } from "../../sdk/platform/renderer/camera-source-contract.ts";
import { colorPaint } from "../../sdk/gui/canvas-surface.ts";

const ASCII_RAMP = " .,:;i1tfLCG08@";
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const GB_PALETTE = [
  [0x0f, 0x38, 0x0f],
  [0x30, 0x62, 0x30],
  [0x8b, 0xac, 0x0f],
  [0x9b, 0xbc, 0x0f],
];
type Frame = DrawableFrame & { readonly width: number; readonly height: number };
type CamFilter = (
  out: CanvasCameraSurface,
  sampler: CanvasCameraSurface,
  frame: Frame,
  detail: number,
) => void;
function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v | 0));
}
function pixels(
  width: number,
  height: number,
  fill: (x: number, y: number, i: number) => [number, number, number, number],
): CanvasPixels {
  const data = new Uint8ClampedArray(width * height * 4);
  let i = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4) {
      const p = fill(x, y, i);
      data.set(p, i);
    }
  return { width, height, data };
}
function renderPhoto(out: CanvasCameraSurface, _sampler: CanvasCameraSurface, frame: Frame): void {
  out.show(frame, frame.width, frame.height, true);
}
function renderAscii(
  out: CanvasCameraSurface,
  sampler: CanvasCameraSurface,
  frame: Frame,
  detail: number,
): void {
  const cols = clamp(detail, 30, 220),
    rows = Math.max(1, Math.floor((frame.height / frame.width) * cols * 0.5)),
    sampled = sampler.sample(frame, cols, rows),
    cw = 8.4,
    ch = 11.9;
  const p: CanvasPrimitive[] = [
    {
      type: "rectangle",
      origin: [0, 0],
      size: [Math.ceil(cols * cw), Math.ceil(rows * ch)],
      fill: colorPaint(rgbColor(0, 0, 0)),
    },
  ];
  for (let y = 0; y < rows; y++) {
    let line = "";
    for (let x = 0; x < cols; x++) {
      const i = (y * cols + x) * 4,
        l = sampled.data[i] * 0.2126 + sampled.data[i + 1] * 0.7152 + sampled.data[i + 2] * 0.0722;
      line +=
        ASCII_RAMP[
          ASCII_RAMP.length -
            1 -
            Math.min(ASCII_RAMP.length - 1, ((l / 255) * (ASCII_RAMP.length - 1)) | 0)
        ];
    }
    p.push({
      type: "text",
      at: [0, y * ch],
      text: line,
      color: colorPaint(rgbColor(182, 255, 182)),
      size: 14,
      family: "mono",
      baseline: "top",
    });
  }
  out.scene(p, Math.ceil(cols * cw), Math.ceil(rows * ch));
}
function renderBlocks(
  out: CanvasCameraSurface,
  sampler: CanvasCameraSurface,
  frame: Frame,
  detail: number,
): void {
  const cols = clamp(detail * 0.6, 24, 160),
    rows = Math.max(1, Math.floor((frame.height / frame.width) * cols)),
    cell = 8,
    sampled = sampler.sample(frame, cols, rows);
  out.writePixels(
    pixels(cols * cell, rows * cell, (x, y) => {
      const i = (((y / cell) | 0) * cols + ((x / cell) | 0)) * 4;
      return [sampled.data[i], sampled.data[i + 1], sampled.data[i + 2], 255];
    }),
  );
}
function renderDither(
  out: CanvasCameraSurface,
  sampler: CanvasCameraSurface,
  frame: Frame,
  detail: number,
): void {
  const cols = clamp(detail * 2, 120, 480),
    rows = Math.max(1, Math.floor((frame.height / frame.width) * cols)),
    sampled = sampler.sample(frame, cols, rows);
  out.writePixels(
    pixels(cols, rows, (x, y, i) => {
      const l =
          (sampled.data[i] * 0.2126 + sampled.data[i + 1] * 0.7152 + sampled.data[i + 2] * 0.0722) /
          255,
        v = l > BAYER4[(y & 3) * 4 + (x & 3)] ? 255 : 0;
      return [v, v, v, 255];
    }),
  );
}
function renderGameboy(
  out: CanvasCameraSurface,
  sampler: CanvasCameraSurface,
  frame: Frame,
  detail: number,
): void {
  const cols = clamp(detail * 1.6, 100, 240),
    rows = Math.max(1, Math.floor((frame.height / frame.width) * cols)),
    sampled = sampler.sample(frame, cols, rows);
  out.writePixels(
    pixels(cols, rows, (_x, _y, i) => {
      const l =
          sampled.data[i] * 0.2126 + sampled.data[i + 1] * 0.7152 + sampled.data[i + 2] * 0.0722,
        c = GB_PALETTE[Math.min(3, (l / 64) | 0)];
      return [c[0], c[1], c[2], 255];
    }),
  );
}
function renderCrt(out: CanvasCameraSurface, _sampler: CanvasCameraSurface, frame: Frame): void {
  out.show(frame, frame.width, frame.height, true);
  // Match the original CRT pass: dim every other scanline, then apply a
  // green screen-blend tint over the mirrored frame.
  out.overlay(colorPaint(rgbColor(0, 0, 0, 0.35)), "source-over", { step: 2, height: 1 });
  out.overlay(colorPaint(rgbColor(10, 40, 10)), "screen");
}
export const FILTERS: readonly {
  id: string;
  label: string;
  pixelated: boolean;
  render: CamFilter;
}[] = [
  { id: "photo", label: "PHOTO", pixelated: false, render: renderPhoto },
  { id: "ascii", label: "ASCII", pixelated: true, render: renderAscii },
  { id: "blocks", label: "BLOCKS", pixelated: true, render: renderBlocks },
  { id: "dither", label: "DITHER", pixelated: true, render: renderDither },
  { id: "gameboy", label: "GAMEBOY", pixelated: true, render: renderGameboy },
  { id: "crt", label: "CRT", pixelated: false, render: renderCrt },
];
export function applyNoBg(out: CanvasCameraSurface, mask: DrawableFrame): void {
  out.applyMask(mask);
}
export function filterById(id: string) {
  return FILTERS.find((f) => f.id === id) || FILTERS[0];
}
