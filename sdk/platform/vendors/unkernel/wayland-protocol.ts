import type { WaylandCursor } from "../wayland/contract.ts";

export interface DamageRect {
  x: number;
  y: number;
  w: number;
  h: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}
export type WlToPage =
  | {
      w: "open";
      id: string;
      parent?: string;
      kind: "toplevel" | "popup";
      clientDecorated?: boolean;
      title?: string;
      x?: number;
      y?: number;
      /** The size of the first frame, which this message is sent with. */
      width?: number;
      height?: number;
    }
  | { w: "drawn" | "move"; id: string }
  | { w: "decoration"; id: string; clientDecorated: boolean }
  | { w: "resize-request"; id: string; edges: number }
  | { w: "maximize" | "fullscreen" | "minimize"; id: string; on: boolean }
  | {
      w: "size-limits";
      id: string;
      minWidth: number;
      minHeight: number;
      maxWidth: number;
      maxHeight: number;
    }
  | { w: "title"; id: string; title: string }
  | { w: "frame"; id: string; width: number; height: number; rects: DamageRect[] }
  | ({ w: "cursor" } & WaylandCursor)
  | { w: "configure"; id: string; width: number; height: number }
  | { w: "destroy"; id: string }
  | { w: "selection"; text: string };
export type PageToWl =
  /** The bound surfaces somebody can see; sent when it changes. */
  | { w: "visible"; ids: string[] }
  /** Display-paced surfaces whose frame callback came due this display frame. */
  | { w: "due"; ids: string[] }
  | { w: "bind"; id: string; canvas: OffscreenCanvas; displayPaced: boolean }
  | { w: "output"; width: number; height: number }
  | { w: "position"; id: string; x: number; y: number }
  | { w: "blur" | "leave"; id: string }
  | { w: "key"; id: string; code: string; down: boolean }
  | {
      w: "pointer";
      id: string;
      x: number;
      y: number;
      buttons: number;
      kind: "move" | "down" | "up" | "wheel";
      dx?: number;
      dy?: number;
    }
  | { w: "resize"; id: string; width: number; height: number }
  | { w: "close" | "focus" | "popup-dismiss"; id: string }
  | { w: "selection"; text: string };

export function damageRects(
  width: number,
  height: number,
  damage: Int32Array,
  pixels: Uint8Array,
): DamageRect[] {
  const rects: DamageRect[] = [];
  let offset = 0;
  for (let i = 0; i < damage.length; i += 4) {
    const x = damage[i] ?? -1,
      y = damage[i + 1] ?? -1,
      w = damage[i + 2] ?? 0,
      h = damage[i + 3] ?? 0,
      end = offset + 4 * w * h;
    if (
      x < 0 ||
      y < 0 ||
      w <= 0 ||
      h <= 0 ||
      x + w > width ||
      y + h > height ||
      end > pixels.length
    )
      return [];
    rects.push({ x, y, w, h, data: new Uint8ClampedArray(pixels.subarray(offset, end)) });
    offset = end;
  }
  return rects;
}
