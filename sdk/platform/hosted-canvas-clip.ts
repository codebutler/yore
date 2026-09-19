// Leaf geometry for hosted descendant-canvas blits. `paintDescendantCanvases`
// punches each canvas out of the window host and draws its live bitmap;
// getBoundingClientRect is the unclipped border box, so an overflow:auto
// parent (Brush's paper wrap, any scrollport) would otherwise be overdrawn —
// scrollbars, sibling chrome, everything. Clip dest to the overflow client
// boxes, then map that visible dest back onto the canvas backing store.

export interface BlitRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface CanvasBlit {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
}

export function intersectBlitRect(a: BlitRect, b: BlitRect): BlitRect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  const w = right - x;
  const h = bottom - y;
  if (!(w > 0) || !(h > 0)) return null;
  return { x, y, w, h };
}

/** Intersect `dest` with every clip, then express that visible box as a
 *  source rectangle on a `sourceW`×`sourceH` bitmap stretched over `dest`. */
export function clipHostedCanvasBlit(
  dest: BlitRect,
  clips: readonly BlitRect[],
  sourceW: number,
  sourceH: number,
): CanvasBlit | null {
  if (!(dest.w > 0) || !(dest.h > 0) || !(sourceW > 0) || !(sourceH > 0)) return null;
  let visible: BlitRect | null = dest;
  for (const clip of clips) {
    visible = intersectBlitRect(visible, clip);
    if (!visible) return null;
  }
  const scaleX = sourceW / dest.w;
  const scaleY = sourceH / dest.h;
  return {
    sx: (visible.x - dest.x) * scaleX,
    sy: (visible.y - dest.y) * scaleY,
    sw: visible.w * scaleX,
    sh: visible.h * scaleY,
    dx: visible.x,
    dy: visible.y,
    dw: visible.w,
    dh: visible.h,
  };
}
