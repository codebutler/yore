// Pure geometry for roadmap I16; no widget/renderer or state transitions here.
// Coordinates are integer CSS pixels in the area's coordinate space, not the
// desktop's 10px grid. Arrays are back-to-front z-order; order and extra fields
// survive layouts. Minimized children retain identity and consume no tile/step.
// No existing toolkit rect has this shape (renderer Rect uses left/top/width/
// height; the platform's BlitRect describes canvas copies, not child frames).

export interface MdiSize {
  w: number;
  h: number;
}

export interface MdiRect extends MdiSize {
  x: number;
  y: number;
}

export interface MdiChild extends MdiRect {
  minimized?: boolean;
  minW?: number;
  minH?: number;
}

export interface CascadeOptions {
  /** Caption step in pixels, including any desired frame spacing. */
  titleBarHeight: number;
  /** When supplied, reserve the packed minimized rows, just as tiling does. */
  iconSize?: MdiSize;
}

// Invalid numbers become zero; bound extreme values so arithmetic stays finite
// and integral. This leaves ample headroom for positions plus dimensions.
const LIMIT = Math.floor(Number.MAX_SAFE_INTEGER / 4);
const pixel = (n: number): number =>
  Number.isFinite(n) ? Math.max(-LIMIT, Math.min(LIMIT, Math.round(n))) : 0;
const extent = (n: number): number => Math.max(0, pixel(n));
const minimum = (n = 0): number => extent(Math.ceil(n));
const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

/** Full client area, even when icons exist. Restore state belongs to the widget. */
export function maximizedRect(area: MdiRect): MdiRect {
  return { x: pixel(area.x), y: pixel(area.y), w: extent(area.w), h: extent(area.h) };
}

function iconMetrics(area: MdiRect, size: MdiSize): MdiSize & { columns: number } {
  const w = Math.min(area.w, extent(size.w));
  const h = Math.min(area.h, extent(size.h));
  return { w, h, columns: w > 0 ? Math.max(1, Math.floor(area.w / w)) : 1 };
}

function layoutArea(area: MdiRect, children: readonly MdiChild[], iconSize?: MdiSize): MdiRect {
  const result = maximizedRect(area);
  if (iconSize) {
    const { columns, h } = iconMetrics(result, iconSize);
    const count = children.filter((child) => child.minimized).length;
    const rows = Math.ceil(count / columns);
    result.h -= Math.min(result.h, rows * h);
  }
  return result;
}

/** Bottom-left, left-to-right packing, then upward. Oversized icons shrink to
 * the area; overflow rows pile up at the top (overlap is unavoidable). */
export function arrangeIcons<T extends MdiRect>(
  area: MdiRect,
  minimizedChildren: readonly T[],
  iconSize: MdiSize,
): T[] {
  const a = maximizedRect(area);
  const { w, h, columns } = iconMetrics(a, iconSize);
  return minimizedChildren.map((child, i) => ({
    ...child,
    x: a.x + (i % columns) * w,
    y: a.y + Math.max(0, a.h - (Math.floor(i / columns) + 1) * h),
    w,
    h,
  }));
}

function cascadeSize(a: MdiRect, step: number, child: Pick<MdiChild, "minW" | "minH">): MdiSize {
  // Wine's MDI_CalcDefaultChildPos reserves floor(height / (3 * spacing))
  // caption steps. Cap by width for narrow panes, retaining a visible pixel.
  // Algorithm provenance:
  // https://github.com/wine-mirror/wine/blob/wine-10.0/dlls/user32/mdi.c
  const inset =
    step > 0
      ? Math.min(Math.floor(a.h / (3 * step)), Math.floor(Math.max(0, a.w - 1) / step)) * step
      : 0;
  // Impossible minimums yield to containment; fitting minimums are respected.
  return {
    w: Math.min(a.w, Math.max(a.w - inset, minimum(child.minW))),
    h: Math.min(a.h, Math.max(a.h - inset, minimum(child.minH))),
  };
}

/** Default newly opened child; index counts previously opened normal children.
 * Uses the same size/stagger as cascade, wrapping back to the area origin. */
export function nextChildRect(
  area: MdiRect,
  index: number,
  opts: Pick<CascadeOptions, "titleBarHeight"> & Pick<MdiChild, "minW" | "minH">,
): MdiRect {
  const a = maximizedRect(area);
  const step = extent(opts.titleBarHeight);
  const size = cascadeSize(a, step, opts);
  const slots = step > 0 ? Math.floor(Math.min(a.w - size.w, a.h - size.h) / step) + 1 : 1;
  const offset = (extent(index) % slots) * step;
  return { x: a.x + offset, y: a.y + offset, ...size };
}

/** Lay out back-to-front without changing z-order. Start a fresh diagonal at
 * the origin whenever the next child's size would run beyond either edge. */
export function cascade<T extends MdiChild>(
  area: MdiRect,
  children: readonly T[],
  opts: CascadeOptions,
): T[] {
  const a = layoutArea(area, children, opts.iconSize);
  const step = extent(opts.titleBarHeight);
  let offset = 0;
  return children.map((child) => {
    if (child.minimized) return child;
    const size = cascadeSize(a, step, child);
    if (offset + size.w > a.w || offset + size.h > a.h) offset = 0;
    const result = { ...child, x: a.x + offset, y: a.y + offset, ...size };
    offset += step;
    return result;
  });
}

// Tile count rule: Wine 10.0 MDITile (Win32 MDI implementation), same URL above:
// rows=floor(sqrt(N)), columns=floor(N/rows); horizontal swaps rows/columns.
// Fill columns top-to-bottom; the LAST column absorbs all remaining children.
// H row counts per column, N=1..9: [1],[2],[3],[2,2],[2,3],[3,3],
// [3,4],[4,4],[3,3,3]. V: [1],[1,1],[1,1,1],[2,2],[2,3],
// [2,2,2],[2,2,3],[2,2,2,2],[3,3,3]. H is not simply V transposed.
// Microsoft documents orientation, but not this count-selection algorithm:
// https://learn.microsoft.com/en-us/windows/win32/winmsg/wm-mditile
// Unlike native integer truncation, give spare pixels to earliest columns/rows
// so the union exactly fills the area. Tile cells take precedence over min sizes
// (which could otherwise force overlap); cascade honors fitting minimums.
function tile<T extends MdiChild>(
  area: MdiRect,
  children: readonly T[],
  iconSize: MdiSize,
  horizontal: boolean,
): T[] {
  const a = layoutArea(area, children, iconSize);
  const count = children.filter((child) => !child.minimized).length;
  if (!count) return [...children];
  const root = Math.floor(Math.sqrt(count));
  const rows = horizontal ? Math.floor(count / root) : root;
  const columns = horizontal ? root : Math.floor(count / root);
  let index = 0;
  return children.map((child) => {
    if (child.minimized) return child;
    const column = Math.min(columns - 1, Math.floor(index / rows));
    const row = index - column * rows;
    const rowCount = column === columns - 1 ? count - column * rows : rows;
    index++;
    const x = partition(a.w, columns, column);
    const y = partition(a.h, rowCount, row);
    return {
      ...child,
      x: a.x + x,
      y: a.y + y,
      w: partition(a.w, columns, column + 1) - x,
      h: partition(a.h, rowCount, row + 1) - y,
    };
  });
}

function partition(length: number, count: number, index: number): number {
  return Math.floor(length / count) * index + Math.min(index, length % count);
}

/** Horizontal MDI tiling; iconSize is the widget's minimized-frame metric. */
export function tileHorizontal<T extends MdiChild>(
  area: MdiRect,
  children: readonly T[],
  iconSize: MdiSize,
): T[] {
  return tile(area, children, iconSize, true);
}

/** Vertical MDI tiling, reserving every packed icon row at the bottom. */
export function tileVertical<T extends MdiChild>(
  area: MdiRect,
  children: readonly T[],
  iconSize: MdiSize,
): T[] {
  return tile(area, children, iconSize, false);
}

/** Move/resize reachability, without shrinking the child's size. Mirrors
 * js/window-manager/index.ts clampToViewport (formerly js/windows.ts): 50px
 * horizontal visibility, top >= area top, and 14px visible at the bottom.
 * That bottom margin is also capped by `titleBarHeight` (and by the child and
 * area heights) so a shorter title bar still counts as reachable. Margins
 * shrink for tiny children/areas; positive areas retain at least one pixel. */
export function clampChild(
  area: MdiRect,
  rect: MdiRect,
  opts: { titleBarHeight: number },
): MdiRect {
  const a = maximizedRect(area);
  const r = maximizedRect(rect);
  const visibleW = Math.min(50, a.w, r.w);
  const visibleH = Math.min(14, Math.max(1, extent(opts.titleBarHeight)), a.h, r.h);
  return {
    ...r,
    x: clamp(r.x, a.x - r.w + visibleW, a.x + a.w - visibleW),
    y: clamp(r.y, a.y, a.y + a.h - visibleH),
  };
}
