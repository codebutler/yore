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

/** Map an overflow ancestor's untransformed client box onto its
 *  transformed viewport border box. `getBoundingClientRect` is already in
 *  viewport space; `clientWidth` / `clientLeft` are local CSS px — a scale
 *  (or non-uniform stretch) on the ancestor would otherwise shrink the clip
 *  and miss the paper. Pass `clientLeft`/`clientTop` (not border widths):
 *  they include a classic scrollbar when it sits on the left (RTL).
 *  Rotation is approximated by the border-box AABB. */
export function overflowClientBlitRect(
  borderBox: BlitRect,
  offsetW: number,
  offsetH: number,
  clientLeft: number,
  clientTop: number,
  clientW: number,
  clientH: number,
  clipX: boolean,
  clipY: boolean,
): BlitRect | null {
  if (!clipX && !clipY) return null;
  const scaleX = offsetW > 0 ? borderBox.w / offsetW : 1;
  const scaleY = offsetH > 0 ? borderBox.h / offsetH : 1;
  return {
    x: clipX ? borderBox.x + clientLeft * scaleX : borderBox.x - 1e6,
    y: clipY ? borderBox.y + clientTop * scaleY : borderBox.y - 1e6,
    w: clipX ? clientW * scaleX : borderBox.w + 2e6,
    h: clipY ? clientH * scaleY : borderBox.h + 2e6,
  };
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
