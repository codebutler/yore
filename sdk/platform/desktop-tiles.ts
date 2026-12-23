import type { DesktopCapturePart } from "./desktop-capture.ts";
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

const TILE = 128;
const HEADER = 4;
const RECORD = 8;

/** A strict upper bound for one complete tile patch at this geometry. */
export function maximumTileBytes(width: number, height: number): number {
  return HEADER + Math.ceil(width / TILE) * Math.ceil(height / TILE) * RECORD + width * height * 4;
}

/** A bounded, row-major RGBA tile patch. The caller chooses a PNG keyframe when larger.
 *  With `parts`, only the tiles those parts touch are compared. */
export function encodeTiles(
  previous: CanvasPixels,
  next: CanvasPixels,
  parts?: readonly DesktopCapturePart[] | null,
): Uint8Array | null {
  if (previous.width !== next.width || previous.height !== next.height) return null;
  const { width, height } = next;
  if (previous.data.length !== width * height * 4 || next.data.length !== width * height * 4)
    return null;
  const changed: Array<{ x: number; y: number; w: number; h: number }> = [];
  let length = HEADER;
  for (let y = 0; y < height; y += TILE) {
    for (let x = 0; x < width; x += TILE) {
      const w = Math.min(TILE, width - x);
      const h = Math.min(TILE, height - y);
      if (
        parts &&
        !parts.some(
          (part) =>
            part.x < x + w &&
            part.x + part.width > x &&
            part.y < y + h &&
            part.y + part.height > y,
        )
      )
        continue;
      let different = false;
      for (let row = 0; row < h && !different; row++) {
        const start = ((y + row) * width + x) * 4;
        for (let byte = 0; byte < w * 4; byte++) {
          if (previous.data[start + byte] !== next.data[start + byte]) {
            different = true;
            break;
          }
        }
      }
      if (!different) continue;
      changed.push({ x, y, w, h });
      length += RECORD + w * h * 4;
    }
  }
  if (!changed.length) return new Uint8Array(0);
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, changed.length, false);
  let offset = HEADER;
  for (const { x, y, w, h } of changed) {
    view.setUint16(offset, x, false);
    view.setUint16(offset + 2, y, false);
    view.setUint16(offset + 4, w, false);
    view.setUint16(offset + 6, h, false);
    offset += RECORD;
    for (let row = 0; row < h; row++) {
      const start = ((y + row) * width + x) * 4;
      bytes.set(next.data.subarray(start, start + w * 4), offset);
      offset += w * 4;
    }
  }
  return bytes;
}

/** Validate the entire patch before returning an owned framebuffer. */
export function applyTiles(previous: CanvasPixels, bytes: Uint8Array): CanvasPixels | null {
  const { width, height } = previous;
  if (bytes.length < HEADER || previous.data.length !== width * height * 4) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(0, false);
  const columns = Math.ceil(width / TILE);
  const rows = Math.ceil(height / TILE);
  if (!count || count > columns * rows) return null;
  const records: Array<{ x: number; y: number; w: number; h: number; offset: number }> = [];
  let offset = HEADER;
  let lastIndex = -1;
  for (let tile = 0; tile < count; tile++) {
    if (offset + RECORD > bytes.length) return null;
    const x = view.getUint16(offset, false);
    const y = view.getUint16(offset + 2, false);
    const w = view.getUint16(offset + 4, false);
    const h = view.getUint16(offset + 6, false);
    offset += RECORD;
    const index = Math.floor(y / TILE) * columns + Math.floor(x / TILE);
    if (
      x % TILE ||
      y % TILE ||
      x >= width ||
      y >= height ||
      w !== Math.min(TILE, width - x) ||
      h !== Math.min(TILE, height - y) ||
      index <= lastIndex ||
      offset + w * h * 4 > bytes.length
    )
      return null;
    lastIndex = index;
    records.push({ x, y, w, h, offset });
    offset += w * h * 4;
  }
  if (offset !== bytes.length) return null;
  const data = new Uint8ClampedArray(previous.data);
  for (const record of records)
    for (let row = 0; row < record.h; row++) {
      const start = ((record.y + row) * width + record.x) * 4;
      const source = record.offset + row * record.w * 4;
      data.set(bytes.subarray(source, source + record.w * 4), start);
    }
  return { width, height, data };
}
