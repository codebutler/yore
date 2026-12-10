// The relay's RGBA views expire when onEvent returns. Keep one backing per
// wl_surface, in buffer coordinates. Compose damage in window-geometry space.
import { ROLE_SUBSURFACE, stackOrder } from "../../../../vendor/unkernel/wland/engine.mjs";
import type { DamageRect } from "./wayland-protocol.ts";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface GpuLayerSurface {
  canvas: OffscreenCanvas;
  context: OffscreenCanvasRenderingContext2D;
}
export interface Layer extends Box {
  surface: number;
  role: number;
  parent: number;
  root: number;
  seq: number;
  z: number;
  logicalWidth: number;
  logicalHeight: number;
  pixels: Uint8ClampedArray<ArrayBuffer>;
  gpu?: GpuLayerSurface;
}
export function updatePixels(layer: Layer, rects: DamageRect[]) {
  for (const r of rects)
    for (let row = 0; row < r.h; row++) {
      layer.pixels.set(
        r.data.subarray(row * r.w * 4, (row + 1) * r.w * 4),
        ((r.y + row) * layer.width + r.x) * 4,
      );
    }
}
export function orderedLayers(layers: Map<number, Layer>, surface: number): Layer[] {
  const root = layers.get(surface);
  if (!root) return [];
  const members = [root];
  const visit = (parent: number) => {
    for (const l of layers.values())
      if (l.role === ROLE_SUBSURFACE && l.parent === parent && !members.includes(l)) {
        members.push(l);
        visit(l.surface);
      }
  };
  visit(surface);
  return stackOrder(members, surface) as Layer[];
}
export function intersect(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y),
    w = Math.min(a.x + a.width, b.x + b.width) - x,
    h = Math.min(a.y + a.height, b.y + b.height) - y;
  return w > 0 && h > 0 ? { x, y, width: w, height: h } : null;
}
export function layerBox(l: Layer): Box {
  return { x: l.x, y: l.y, width: l.logicalWidth, height: l.logicalHeight };
}
/** wl_shm uses premultiplied color. ImageData and toolkit cursors take straight RGBA. */
export function toStraightAlpha(data: Uint8ClampedArray) {
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (!alpha || alpha === 255) continue;
    for (let c = 0; c < 3; c++) data[i + c] = ((data[i + c] ?? 0) * 255) / alpha;
  }
}
export function compose(layers: Layer[], box: Box): DamageRect {
  const { x, y, width: w, height: h } = box,
    data = new Uint8ClampedArray(w * h * 4);
  for (const [index, l] of layers.entries()) {
    if (l.width <= 0 || l.height <= 0 || l.logicalWidth <= 0 || l.logicalHeight <= 0) continue;
    const clip = intersect(box, layerBox(l));
    if (!clip) continue;
    for (let py = clip.y; py < clip.y + clip.height; py++) {
      const sy = Math.min(
        l.height - 1,
        Math.max(0, Math.floor(((py - l.y) * l.height) / l.logicalHeight)),
      );
      if (index === 0 && l.width === l.logicalWidth) {
        const start = (sy * l.width + clip.x - l.x) * 4;
        data.set(l.pixels.subarray(start, start + clip.width * 4), ((py - y) * w + clip.x - x) * 4);
        continue;
      }
      for (let px = clip.x; px < clip.x + clip.width; px++) {
        const sx = Math.min(
          l.width - 1,
          Math.max(0, Math.floor(((px - l.x) * l.width) / l.logicalWidth)),
        );
        const src = (sy * l.width + sx) * 4,
          dst = ((py - y) * w + px - x) * 4;
        const alpha = l.pixels[src + 3] ?? 0;
        if (!alpha) continue;
        const under = 1 - alpha / 255;
        for (let c = 0; c < 3; c++)
          data[dst + c] = (l.pixels[src + c] ?? 0) + (data[dst + c] ?? 0) * under;
        data[dst + 3] = alpha + (data[dst + 3] ?? 0) * under;
      }
    }
  }
  toStraightAlpha(data);
  return { x, y, w, h, data };
}
/** Straight RGBA (what getImageData gives) to the premultiplied colour wl_shm layers hold. */
export function toPremultipliedAlpha(data: Uint8ClampedArray) {
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha === 255) continue;
    for (let c = 0; c < 3; c++) data[i + c] = Math.round(((data[i + c] ?? 0) * (alpha ?? 0)) / 255);
  }
}
/** Straight RGBA of a rectangle of a drawn GPU buffer, rows from the top; null when unreadable. */
export type GpuImageRead = (
  x: number,
  y: number,
  w: number,
  h: number,
) => Uint8ClampedArray<ArrayBuffer> | null;
/** Validates wland damage tuples against a buffer size; empty on malformed rects. */
export function damageBoxes(width: number, height: number, damage: Int32Array): Box[] {
  const boxes: Box[] = [];
  for (let i = 0; i < damage.length; i += 4) {
    const x = damage[i] ?? -1,
      y = damage[i + 1] ?? -1,
      w = damage[i + 2] ?? 0,
      h = damage[i + 3] ?? 0;
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width || y + h > height) return [];
    boxes.push({ x, y, width: w, height: h });
  }
  return boxes;
}
/**
 * A GPU buffer's commit (wland format "gpu": the client rendered into a
 * virgl resource and the engine's `gpu.resolve` drew it) as the damage
 * rects a wl_shm commit carries: premultiplied RGBA, buffer coordinates.
 * The same malformed damage that empties an shm commit empties this one.
 */
export function gpuDamageRects(
  width: number,
  height: number,
  damage: Int32Array,
  read: GpuImageRead,
): DamageRect[] {
  const rects: DamageRect[] = [];
  for (const box of damageBoxes(width, height, damage)) {
    const data = read(box.x, box.y, box.width, box.height);
    if (!data || data.length !== box.width * box.height * 4) return [];
    toPremultipliedAlpha(data);
    rects.push({ x: box.x, y: box.y, w: box.width, h: box.height, data });
  }
  return rects;
}
