// Window frame geometry — the positioned box a `.yore-window` occupies on the
// desktop.
//
// When permanent html-in-canvas hosts are active, each window lives inside a
// `yore-win-host` canvas; left/top/width/height/z-index belong on THAT host,
// not the child (the child is `position:static` and fills the host). Callers
// MUST go through `frameOf` / `readFrame` / `writeFrame` instead of poking
// `win.style` — there is no CSSOM interceptor. With hosts off, `frameOf`
// returns the window itself and these helpers are ordinary style writes.

export const WIN_HOST_CLASS = "yore-win-host";

export type FrameGeom = {
  left?: string | number | null;
  top?: string | number | null;
  width?: string | number | null;
  height?: string | number | null;
  zIndex?: string | number | null;
};

export type FrameSnapshot = {
  left: string;
  top: string;
  width: string;
  height: string;
  zIndex: string;
};

/** The element that owns this window's desktop frame geometry. */
export function frameOf(win: HTMLElement): HTMLElement {
  const p = win.parentElement;
  if (p instanceof HTMLCanvasElement && p.classList.contains(WIN_HOST_CLASS)) return p;
  return win;
}

export function isHosted(win: HTMLElement): boolean {
  return frameOf(win) !== win;
}

function cssLen(v: string | number | null | undefined): string | null {
  if (v == null || v === "") return null;
  return typeof v === "number" ? `${v}px` : String(v);
}

/**
 * z-index is unitless — `cssLen` would write `101px`, which browsers reject
 * (computed stays `auto`, so stacking falls back to DOM order). Exported for
 * the bun gate; `writeFrame` is the only runtime caller.
 */
export function formatZIndex(v: string | number | null | undefined): string | null {
  if (v == null || v === "") return null;
  return String(v);
}

function setProp(el: HTMLElement, prop: string, v: string | number | null | undefined) {
  const css = cssLen(v);
  if (css == null) el.style.removeProperty(prop);
  else el.style.setProperty(prop, css);
}

function syncHostBacking(host: HTMLCanvasElement) {
  // DPR-sized, matching js/html-canvas.js's syncBackingStore + drawChild's
  // device coordinates. Those three have to agree: a CSS-sized backing store
  // here renders the window at half size on a Retina display.
  const dpr = window.devicePixelRatio || 1;
  const cssW = parseFloat(host.style.width) || host.getBoundingClientRect().width || 1;
  const cssH = parseFloat(host.style.height) || host.getBoundingClientRect().height || 1;
  const w = Math.max(1, Math.ceil(cssW * dpr));
  const h = Math.max(1, Math.ceil(cssH * dpr));
  if (host.width !== w) host.width = w;
  if (host.height !== h) host.height = h;
}

function requestHostPaints(host: HTMLCanvasElement) {
  (host as { requestPaint?: () => void }).requestPaint?.();
  const screen = document.getElementById("yore-screen");
  if (screen instanceof HTMLCanvasElement && screen !== host) {
    (screen as { requestPaint?: () => void }).requestPaint?.();
  }
}

/** Read the authored frame geometry (inline styles on the frame box). */
export function readFrame(win: HTMLElement): FrameSnapshot {
  const box = frameOf(win);
  return {
    left: box.style.left,
    top: box.style.top,
    width: box.style.width,
    height: box.style.height,
    zIndex: box.style.zIndex,
  };
}

/** Pixel numbers for layout math; falls back to the frame's layout box. */
export function readFramePx(win: HTMLElement): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const f = readFrame(win);
  const box = frameOf(win);
  const r = box.getBoundingClientRect();
  return {
    left: parseFloat(f.left) || 0,
    top: parseFloat(f.top) || 0,
    width: parseFloat(f.width) || r.width || 0,
    height: parseFloat(f.height) || r.height || 0,
  };
}

/** Pixel numbers for layout math from an opaque handle — thin wrapper for
 *  DOM-free code (stickies-window.ts) that receives a `.hostEl()` as `unknown`
 *  and must call back into this DOM module. The cast lives here once. */
export function readFramePxOf(win: unknown): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  return readFramePx(win as HTMLElement);
}

/**
 * Live (possibly mid-transition) frame position in CSS pixels.
 * `readFramePx` reads inline style, which jumps to the end value the moment
 * a CSS left/top transition is assigned — sheet glue / dim sync must use
 * this so they track the parent while it slides to make room.
 */
export function readFrameComputedPx(win: HTMLElement): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const box = frameOf(win);
  const cs = getComputedStyle(box);
  const left = parseFloat(cs.left);
  const top = parseFloat(cs.top);
  const width = parseFloat(cs.width);
  const height = parseFloat(cs.height);
  if (Number.isFinite(left) && Number.isFinite(top)) {
    return {
      left,
      top,
      width: width > 0 ? width : box.offsetWidth || 0,
      height: height > 0 ? height : box.offsetHeight || 0,
    };
  }
  return readFramePx(win);
}

/**
 * Screen-space box of the window's frame (host canvas when hosted).
 *
 * Effects (genie / maximize morph) capture the host bitmap and must place
 * their overlay on THIS rect — not `win.getBoundingClientRect()`, which is
 * the child's box inside the host and doesn't carry the host's position.
 */
export function readFrameScreenRect(win: HTMLElement): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const r = frameOf(win).getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/**
 * Screen box implied by authored frame styles under the drawElementImage
 * hit-test matrix (`transform-origin:0 0` + a pure CSS-px translate).
 *
 * Use when the live transform is stale — e.g. right after `writeFrame`
 * while the host is skipped from the screen composite so `onpaint` hasn't
 * refreshed `style.transform`. Matches `readFrameScreenRect` once paint
 * catches up.
 *
 * The authored sizes ARE the screen sizes: the DPR lives in the host's
 * backing store and in drawChild's draw coordinates, never in the hit-test
 * matrix (js/html-canvas.js). This used to multiply by devicePixelRatio to
 * cancel a DPR scale that shouldn't have been there — which is also why
 * every window painted 2× on a Retina display.
 */
export function frameScreenRectFromStyle(win: HTMLElement): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const box = frameOf(win);
  const width = parseFloat(box.style.width);
  const height = parseFloat(box.style.height);
  if (!(width > 0) || !(height > 0)) return readFrameScreenRect(win);
  const left = parseFloat(box.style.left);
  const top = parseFloat(box.style.top);
  return {
    left: Number.isFinite(left) ? left : 0,
    top: Number.isFinite(top) ? top : 0,
    width,
    height,
  };
}

/**
 * Write frame geometry. Hosted windows: position/z-index go to the host
 * only; width/height update both host and child (and refresh the host
 * bitmap). Unhosted: ordinary style writes on the window.
 */
export function writeFrame(win: HTMLElement, geom: FrameGeom): void {
  const box = frameOf(win);
  const hosted = box !== win;
  let sized = false;

  if ("left" in geom) setProp(box, "left", geom.left);
  if ("top" in geom) setProp(box, "top", geom.top);
  if ("zIndex" in geom) {
    const z = formatZIndex(geom.zIndex);
    if (z == null) box.style.removeProperty("z-index");
    else box.style.setProperty("z-index", z);
  }

  if ("width" in geom) {
    setProp(box, "width", geom.width);
    if (hosted) setProp(win, "width", geom.width);
    sized = true;
  }
  if ("height" in geom) {
    setProp(box, "height", geom.height);
    if (hosted) setProp(win, "height", geom.height);
    sized = true;
  }

  if (hosted && box instanceof HTMLCanvasElement) {
    if (sized) syncHostBacking(box);
    requestHostPaints(box);
  }
}

/** Write frame geometry from an opaque handle — thin wrapper for DOM-free code
 *  (stickies-window.ts) that receives a `.hostEl()` as `unknown` and must call
 *  back into this DOM module. The cast lives here once. */
export function writeFrameOf(win: unknown, geom: FrameGeom): void {
  writeFrame(win as HTMLElement, geom);
}
