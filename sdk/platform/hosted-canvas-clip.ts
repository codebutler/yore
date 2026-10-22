// Leaf geometry for hosted descendant-canvas blits. `paintDescendantCanvases`
// hides each canvas from the window's DOM snapshot and draws its live bitmap;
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

/** Where CSS `object-fit` puts a `sourceW`×`sourceH` bitmap inside `box`
 *  (centred: the default `object-position`, the only one the toolkit sets).
 *  `sourceScale` converts bitmap pixels to the box's units (`none` and
 *  `scale-down` draw one bitmap pixel per CSS pixel, so in device space that
 *  is the dpr). Unknown values behave as `fill`. The result may overhang the
 *  box (`cover`, `none`): clip it to the box. */
export function objectFitRect(
  box: BlitRect,
  sourceW: number,
  sourceH: number,
  fit: string,
  sourceScale = 1,
): BlitRect {
  if (!(sourceW > 0) || !(sourceH > 0)) return box;
  const naturalW = sourceW * sourceScale;
  const naturalH = sourceH * sourceScale;
  let scale: number;
  if (fit === "contain") scale = Math.min(box.w / naturalW, box.h / naturalH);
  else if (fit === "cover") scale = Math.max(box.w / naturalW, box.h / naturalH);
  else if (fit === "none") scale = 1;
  else if (fit === "scale-down") scale = Math.min(1, box.w / naturalW, box.h / naturalH);
  else return box;
  const w = naturalW * scale;
  const h = naturalH * scale;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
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

/** The alpha a canvas blit must carry: the product of the canvas's own
 *  computed `opacity` and every ancestor's up to (not including) the window
 *  root. The DOM snapshot applies these to ordinary DOM; a canvas drawn
 *  outside the snapshot must apply them itself. Unparseable values count as 1
 *  and the result is clamped to 0…1. */
export function compositedOpacity(opacities: readonly number[]): number {
  let alpha = 1;
  for (const o of opacities) {
    if (Number.isFinite(o)) alpha *= Math.min(1, Math.max(0, o));
  }
  return alpha;
}

/** Which canvases a host paint must hide from the snapshot and which it must
 *  release: `hide` are newly seen (still in this frame's paint record, so their
 *  box is cleared once), `release` were hidden by an earlier paint and are no
 *  longer inside the window (removed or moved elsewhere). */
export function snapshotHidePlan<T>(
  previous: ReadonlySet<T>,
  current: Iterable<T>,
): { hide: T[]; release: T[] } {
  const seen = new Set(current);
  const hide: T[] = [];
  const release: T[] = [];
  for (const item of seen) if (!previous.has(item)) hide.push(item);
  for (const item of previous) if (!seen.has(item)) release.push(item);
  return { hide, release };
}

/** Snap a host-pixel rect to whole device pixels, edge by edge, the way the
 *  browser snaps replaced content. A canvas at a half-pixel CSS offset (Slide's
 *  card sits at y = 160.5) would otherwise be sampled exactly on its source
 *  pixel edges, and a nearest-neighbour blit turns those ties into ragged
 *  edges. */
export function snapBlitRect(r: BlitRect): BlitRect {
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  return { x, y, w: Math.round(r.x + r.w) - x, h: Math.round(r.y + r.h) - y };
}

/** Whether a computed CSS `background-color` paints anything. Computed
 *  colors serialize as `rgb(…)`/`rgba(…)` (or `transparent`); zero alpha is
 *  nothing to draw. */
export function cssColorPaints(color: string): boolean {
  if (!color || color === "transparent") return false;
  return !/^rgba\([^)]*[,/]\s*0(\.0+)?\)$/.test(color);
}
