// html-in-canvas — permanent nested canvas hosts for system effects.
//
// Chromium's experimental `CanvasRenderingContext2D.drawElementImage`
// (chrome://flags → "Experimental Web Platform features", or
// `--enable-features=CanvasDrawElement`) rasterizes a live DOM subtree —
// shadow roots and all — into a 2D canvas. That texture is what genie / the
// desktop cube / taskbar previews warp.
//
// All-or-nothing: when the flag is on AND nested `<canvas layoutsubtree>`
// works (Chromium ≥152 / after main@{#1660605}), `#yore-screen` becomes a
// fullscreen host and every window lives in a nested `yore-win-host`. Identity
// `onpaint` keeps them visible; effect capture is a warm bitmap copy.
//
// Otherwise (`hostsEnabled()` → false) nothing here installs — plain DOM
// desktop, and callers fall back to FLIP / fade / instant / text tooltips.
// There is no middle "reparent for two frames" path.
//
// Window frame geometry (left/top/width/height/z-index) is a first-class
// API in `sdk/platform/window.ts` — when hosted, those properties live on the
// host canvas. Callers go through the platform window handle's frame
// reads/writes; we do not patch CSSOM.

import { WIN_HOST_CLASS, windowHandle } from "../sdk/platform/window.ts";

const SCREEN_HOST_CLASS = "yore-screen-host";

/**
 * Window fade duration. Mirrors the `.fade-in` transition it replaces under
 * hosts (`transition: opacity 0.5s` in sdk/gui/window-surface.ts) — see
 * `stepHostAlpha` for why the composite runs the fade instead of CSS.
 */
const WINDOW_FADE_MS = 500;

type DrawElementCtx = CanvasRenderingContext2D & {
  drawElementImage(el: Element, x: number, y: number): DOMMatrix | void;
  drawElementImage(el: Element, x: number, y: number, w: number, h: number): DOMMatrix | void;
};

type HostCanvas = HTMLCanvasElement & {
  _cbHostKind?: "screen" | "window";
  _cbHostChild?: HTMLElement;
  /**
   * Genie/morph owns the pixels: skip paintWindowHost AND omit this host
   * from the screen composite so the live window doesn't double with the
   * warp overlay. Not a capture/flicker tool — permanent hosts already
   * have a warm bitmap; capture just copies it.
   */
  _cbSkipPaint?: boolean;
  /**
   * `_cbSkipPaint` was set with `interactive: true` — the window is still
   * live under its effect overlay (wobbly), so keep it hit-testable. Stored
   * on the host because `syncVisibility` re-asserts pointer-events on every
   * class/style mutation of the window (a drag toggles `.dragging`/
   * `.settling`), which would otherwise undo the caller's choice.
   */
  _cbSkipInteractive?: boolean;
  /**
   * Keep the last host bitmap; skip paintWindowHost redraws. Used at genie
   * handoff so the screen composites the same pixels the overlay is showing
   * (a live redraw can shift layout a few px and read as a jump).
   */
  _cbFreezeBitmap?: boolean;
  _cbRo?: ResizeObserver;
  _cbMo?: MutationObserver;
  /** Composite-side fade state — see `stepHostAlpha`. */
  _cbAlpha?: number;
  _cbAlphaAt?: number;
  _cbAlphaTarget?: number;
  _cbGeomUnbind?: () => void;
  onpaint: ((ev?: Event) => void) | null;
  requestPaint?: () => void;
};

let _supported: boolean | null = null;
let _nestedSupported: boolean | null = null;
let _screenHost: HostCanvas | null = null;

/**
 * Pipeline tracing — `localStorage["yore.canvas.hostDebug"] = "1"` for
 * lifecycle events (wrap / visibility transitions / fade restarts / pump
 * start+stop), `"2"` to also log every host paint. Left in-tree: the reveal
 * path spans a MutationObserver, a CSS transition and a canvas paint queue,
 * and reasoning about it without a trace has already cost two wrong fixes.
 */
let _dbgLevel: number | null = null;
function dbgLevel() {
  if (_dbgLevel === null) {
    try {
      _dbgLevel = Number(localStorage.getItem("yore.canvas.hostDebug")) || 0;
    } catch {
      _dbgLevel = 0;
    }
  }
  return _dbgLevel;
}
function dbg(...args: unknown[]) {
  if (dbgLevel() >= 1) console.log("[html-canvas]", ...args);
}
function dbg2(...args: unknown[]) {
  if (dbgLevel() >= 2) console.log("[html-canvas]", ...args);
}
function dbg3(...args: unknown[]) {
  if (dbgLevel() >= 3) console.log("[html-canvas]", ...args);
}
/**
 * `localStorage["yore.canvas.shadow"] = "0"` turns off the composite-drawn
 * window shadow. A kill switch AND a bisect tool: the shadow is the one thing
 * the composite paints that CSS didn't, so if a rendering oddity disappears
 * with this off, it's this code.
 */
let _shadowOn: boolean | null = null;
function shadowEnabled() {
  if (_shadowOn === null) {
    try {
      _shadowOn = localStorage.getItem("yore.canvas.shadow") !== "0";
    } catch {
      _shadowOn = true;
    }
  }
  return _shadowOn;
}

function winId(win: HTMLElement | undefined) {
  return win ? win.getAttribute("app") || win.getAttribute("name") || win.tagName : "(none)";
}

/** Flat drawElementImage present (flag on). */
export function isSupported() {
  if (_supported === null) {
    _supported =
      typeof document !== "undefined" &&
      typeof CanvasRenderingContext2D !== "undefined" &&
      "drawElementImage" in CanvasRenderingContext2D.prototype;
  }
  return _supported;
}

/**
 * Nested `<canvas layoutsubtree>` works. Chrome 149 throws
 * `NotSupportedError: Nested canvases are not supported.`; Chromium after
 * main@{#1660605} (~152) allows it. Probed synchronously.
 */
export function isNestedSupported() {
  if (_nestedSupported !== null) return _nestedSupported;
  if (!isSupported()) {
    _nestedSupported = false;
    return false;
  }
  const outer = document.createElement("canvas");
  outer.setAttribute("layoutsubtree", "");
  outer.width = 2;
  outer.height = 2;
  outer.style.cssText =
    "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none;z-index:-1";
  const inner = document.createElement("canvas");
  inner.setAttribute("layoutsubtree", "");
  inner.width = 1;
  inner.height = 1;
  const d = document.createElement("div");
  d.style.cssText = "width:1px;height:1px";
  inner.appendChild(d);
  outer.appendChild(inner);
  document.body.appendChild(outer);
  try {
    (inner.getContext("2d") as DrawElementCtx).drawElementImage(d, 0, 0);
    _nestedSupported = true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Only the explicit nested-block means "too old". A missing paint
    // snapshot (or similar) still means nesting is allowed.
    _nestedSupported = !/nested canvases are not supported/i.test(msg);
  }
  outer.remove();
  return _nestedSupported;
}

/** Permanent desktop + window hosts are active. */
export function hostsEnabled() {
  return isSupported() && isNestedSupported();
}

export function screenHost(): HostCanvas | null {
  return _screenHost;
}

export function windowHostOf(win: HTMLElement | null | undefined): HostCanvas | null {
  if (!win) return null;
  const p = win.parentElement;
  if (p && p instanceof HTMLCanvasElement && p.classList.contains(WIN_HOST_CLASS)) {
    return p as HostCanvas;
  }
  return null;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

function dprNow() {
  return window.devicePixelRatio || 1;
}

/**
 * Draw a child at a CSS-pixel offset within its host canvas.
 *
 * **`drawElementImage` coordinates are BACKING-STORE pixels, and the element
 * is rasterized at the canvas's device resolution automatically.** So the DPR
 * belongs in the COORDINATES, never in a `ctx.setTransform(dpr, …)`: a scaled
 * context scales the ELEMENT ITSELF, and since a parent layoutsubtree canvas
 * rasterizes its children WITH their CSS transforms, that made every window
 * 2× on a Retina display.
 *
 * The invariant is that this coordinate scale and every host's backing-store
 * scale AGREE — both DPR (what we do: full device resolution) or both CSS
 * (correct too, but it rasterizes nested content at half resolution). Mixing
 * them is 2× or ½×. Full matrix: `docs/repros/html-canvas-dpr.html`.
 *
 * The returned matrix comes back in CSS space (`matrix(1,0,0,1,x,y)` at any
 * DPR), so it's assigned verbatim.
 */
function drawChild(ctx: DrawElementCtx, el: Element, x: number, y: number) {
  const dpr = dprNow();
  const t = ctx.drawElementImage(el, x * dpr, y * dpr);
  dbg3("drawChild", el.tagName, winId(el as HTMLElement), String(t));
  if (t && el instanceof HTMLElement) {
    // drawElementImage's matrix is authored for transform-origin (0,0).
    // The CSS default (50% 50%) reinterprets the same matrix around the
    // center and desyncs hit-testing / getBoundingClientRect from the
    // painted pixels — visible as a jump when genie/morph overlays hand
    // off to the live host.
    el.style.transformOrigin = "0 0";
    el.style.transform = t.toString();
  }
}

/**
 * Size a host's backing store. EVERY host — the screen host and each nested
 * window host alike — is DPR-sized, which is what makes it agree with
 * drawChild's device coordinates (see the invariant there). A CSS-sized
 * nested backing store renders that window at HALF size.
 */
function syncBackingStore(canvas: HTMLCanvasElement, cssW: number, cssH: number) {
  const dpr = dprNow();
  const w = Math.max(1, Math.ceil(cssW * dpr));
  const h = Math.max(1, Math.ceil(cssH * dpr));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
}

function requestHostPaint(canvas: HostCanvas) {
  canvas.requestPaint?.();
}

function paintWindowHost(host: HostCanvas) {
  const win = host._cbHostChild;
  // drawElementImage only accepts immediate children of this canvas. A
  // `win.remove()` that forgot to drop the host leaves an orphaned canvas
  // whose onpaint still fires — bail before the API throws.
  if (!win) return;
  if (win.parentElement !== host || !win.isConnected) return;
  dbg2("paintWindowHost", winId(win), "opacity:", getComputedStyle(win).opacity);
  // `_cbSkipPaint` only means "omit from the screen composite" — the host
  // must still be able to warm its own bitmap (sheet open captures while
  // screen-skipped so the full-size sheet never flashes before the genie).
  // Drawing a visibility/display-hidden tree blanks the canvas (that was
  // the minimize→restore "poof"), so refuse those.
  if (host._cbFreezeBitmap) return;
  if (host.style.display === "none" || host.style.visibility === "hidden") return;
  if (win.style.visibility === "hidden" || win.classList.contains("minimized") || win.hidden) {
    return;
  }
  const ctx = host.getContext("2d") as DrawElementCtx | null;
  if (!ctx) return;
  // Identity context — any scaling lives in drawChild's coordinates.
  ctx.reset();
  try {
    drawChild(ctx, win, 0, 0);
  } catch (err) {
    console.warn("[html-canvas] window host paint failed:", (err as Error).message);
  }
}

/**
 * How opaque this window WANTS to be, 0…1.
 *
 * Under hosts the window element itself is pinned to `opacity: 1` (see the
 * `--yore-win-alpha` block in js/base-sheet.ts) and the intended value rides a
 * custom property instead, so the CSS stays the single source of truth for
 * which state means which alpha. Non-`.fade-in` windows don't set the
 * property; their static computed opacity is already correct in the bitmap.
 */
function targetAlpha(win: HTMLElement) {
  const cs = getComputedStyle(win);
  const v = cs.getPropertyValue("--yore-win-alpha").trim();
  const n = v === "" ? Number.NaN : parseFloat(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
}

/**
 * Advance a window host's composite alpha toward its target and return it.
 *
 * **The desktop composite runs window fades, not CSS.** `drawElementImage`
 * caches an element's rasterization, and an opacity that ANIMATES never
 * invalidates that cache: measured on Chrome 152, a window mid-transition
 * rasterizes at a frozen alpha for every frame of the fade, and keeps that
 * alpha afterwards — a forced repaint, a DOM mutation, even removing the
 * transition and setting `opacity: 1` don't refresh it (only re-adopting the
 * element or toggling `contain` do). That is the whole family of reports:
 * "windows draw partially or not at all then pop in", and "stay
 * semitransparent until you focus away and refocus" — refocusing swaps
 * `.active`, which re-runs the transition and freezes at a different value.
 *
 * So the element is always rasterized fully opaque and the alpha is applied
 * here, with `globalAlpha`, where we own every frame.
 */
function stepHostAlpha(host: HostCanvas, win: HTMLElement, now: number) {
  const target = targetAlpha(win);
  if (target !== host._cbAlphaTarget) {
    dbg("alpha target", winId(win), host._cbAlphaTarget ?? "(new)", "→", target);
    host._cbAlphaTarget = target;
  }
  // Start every window from transparent so its first appearance fades in,
  // whoever revealed it and whenever the host was wrapped.
  const from = host._cbAlpha ?? 0;
  const last = host._cbAlphaAt ?? now;
  host._cbAlphaAt = now;
  if (from === target) {
    host._cbAlpha = target;
    return target;
  }
  const step = Math.max(0, now - last) / WINDOW_FADE_MS;
  const next = from < target ? Math.min(target, from + step) : Math.max(target, from - step);
  host._cbAlpha = next;
  return next;
}

function childDrawOrigin(child: HTMLElement): { x: number; y: number } {
  // Inside a layoutsubtree canvas, offsetLeft/Top are always 0 even for
  // position:absolute children — layout offsets don't propagate. Author
  // left/top (pinned in pinDesktopLayers / setFrame) are the draw origin.
  //
  // Read COMPUTED left/top, not the inline style. CSS transitions (show-
  // desktop float, sheet parent-slide) assign the end value to style.left
  // immediately and interpolate only the used/computed value — painting
  // from style.left snapped every float to its destination on the first
  // requestPaint. Hit-testing for wallpaper layers is separate (pointer-
  // events under [data-html-canvas-hosts]).
  const cs = getComputedStyle(child);
  const left = parseFloat(cs.left);
  const top = parseFloat(cs.top);
  if (Number.isFinite(left) && Number.isFinite(top)) return { x: left, y: top };
  const sl = parseFloat(child.style.left);
  const st = parseFloat(child.style.top);
  if (Number.isFinite(sl) && Number.isFinite(st)) return { x: sl, y: st };
  return { x: child.offsetLeft || 0, y: child.offsetTop || 0 };
}

/** Hosts currently interpolating CSS left/top — keep the screen painting. */
const _transitioningFrames = new Set<HTMLElement>();
let _transitionPaintRaf = 0;

function pumpTransitionPaints() {
  _transitionPaintRaf = 0;
  if (!_screenHost || _transitioningFrames.size === 0) return;
  requestHostPaint(_screenHost);
  _transitionPaintRaf = requestAnimationFrame(pumpTransitionPaints);
}

/**
 * CSS left/top transitions on a frame box don't dirty the layoutsubtree
 * canvas on their own — without a per-frame requestPaint the bitmap stays
 * on the pre-transition frame (or snaps once via setFrame). Watch the
 * host and pump paints for the duration of left/top transitions.
 */
function watchFrameTransitions(el: HTMLElement) {
  const onRun = (e: TransitionEvent) => {
    if (e.target !== el) return;
    if (e.propertyName !== "left" && e.propertyName !== "top") return;
    _transitioningFrames.add(el);
    if (!_transitionPaintRaf) _transitionPaintRaf = requestAnimationFrame(pumpTransitionPaints);
  };
  const onDone = (e: TransitionEvent) => {
    if (e.target !== el) return;
    if (e.propertyName !== "left" && e.propertyName !== "top") return;
    _transitioningFrames.delete(el);
    if (_screenHost) requestHostPaint(_screenHost);
  };
  el.addEventListener("transitionrun", onRun);
  el.addEventListener("transitionstart", onRun);
  el.addEventListener("transitionend", onDone);
  el.addEventListener("transitioncancel", onDone);
}

type ParsedShadow = { color: string; dx: number; dy: number; blur: number; spread: number };

/**
 * Parse a computed `box-shadow` (Chrome's form: `rgba(…) Xpx Ypx Bpx Spx`,
 * comma-separated, `inset` prefixed). Returns only outer shadows — inset ones
 * paint inside the border box and are already in the host bitmap.
 */
function parseBoxShadows(css: string): ParsedShadow[] {
  if (!css || css === "none") return [];
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of css) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);

  const out: ParsedShadow[] = [];
  for (const part of parts) {
    const spec = part.trim();
    if (!spec || spec.includes("inset")) continue;
    const color = spec.match(/^(rgba?\([^)]*\)|#[0-9a-f]+|[a-z]+)/i)?.[0];
    if (!color) continue;
    const lengths = spec
      .slice(color.length)
      .match(/-?[\d.]+px/g)
      ?.map(parseFloat);
    if (!lengths || lengths.length < 2) continue;
    out.push({
      color,
      dx: lengths[0] as number,
      dy: lengths[1] as number,
      blur: lengths[2] ?? 0,
      spread: lengths[3] ?? 0,
    });
  }
  return out;
}

/**
 * A window's outer drop shadow as numbers, for an effect that has to draw it
 * itself.
 *
 * While an effect owns a window's pixels its host is skipped from the desktop
 * composite — which is also where `paintWindowShadow` runs, so the shadow
 * disappeared for the length of a wobble. Wobbly draws it as a second pass of
 * its own mesh instead, so the shadow deforms with the window (Compiz's did
 * too). Blur/spread come along for completeness; pc's shadow has neither.
 */
export type WindowShadow = {
  dx: number;
  dy: number;
  blur: number;
  spread: number;
  /** Straight (non-premultiplied) 0…1 components. */
  rgba: [number, number, number, number];
};

export function windowShadow(win: HTMLElement): WindowShadow | null {
  const s = parseBoxShadows(getComputedStyle(win).boxShadow)[0];
  if (!s) return null;
  // Computed shadow colors are always rgb()/rgba() in Chrome.
  const n = s.color.match(/-?[\d.]+/g)?.map(Number);
  if (!n || n.length < 3) return null;
  return {
    dx: s.dx,
    dy: s.dy,
    blur: s.blur,
    spread: s.spread,
    rgba: [
      (n[0] as number) / 255,
      (n[1] as number) / 255,
      (n[2] as number) / 255,
      n[3] === undefined ? 1 : (n[3] as number),
    ],
  };
}

/**
 * Draw a hosted window's CSS drop shadow into the desktop composite.
 *
 * A window host canvas is exactly its window's border box, so a `box-shadow`
 * — which paints OUTSIDE that box — is clipped away entirely: hosted windows
 * lost their shadow. Rather than inflate every host (frame geometry lives on
 * the host, so padding it would shift every rect the WM and the effects read),
 * the screen composite reproduces the shadow behind each window. For pc's
 * `2px 2px 0 0` offset shadow this is exact — a filled, offset rect; blur and
 * spread map onto the canvas shadow parameters if the CSS ever grows them.
 */
function paintWindowShadow(
  ctx: DrawElementCtx,
  win: HTMLElement,
  host: HTMLElement,
  x: number,
  y: number,
) {
  if (!shadowEnabled()) return;
  const shadows = parseBoxShadows(getComputedStyle(win).boxShadow);
  if (!shadows.length) return;
  const dpr = dprNow();
  const w = host.offsetWidth || parseFloat(host.style.width) || 0;
  const h = host.offsetHeight || parseFloat(host.style.height) || 0;
  if (!(w > 0) || !(h > 0)) return;
  for (const s of shadows) {
    const sx = (x + s.dx - s.spread) * dpr;
    const sy = (y + s.dy - s.spread) * dpr;
    const sw = (w + s.spread * 2) * dpr;
    const sh = (h + s.spread * 2) * dpr;
    if (!(sw > 0) || !(sh > 0)) continue;
    ctx.save();
    // CSS clips a drop shadow to OUTSIDE the border box. Without this the
    // fill sits under the window, and since a window isn't fully opaque
    // (inactive windows render at .92) it darkened the whole surface.
    // Even-odd across shadow-rect + window-rect = the visible sliver only.
    const cut = new Path2D();
    cut.rect(sx, sy, sw, sh);
    cut.rect(x * dpr, y * dpr, w * dpr, h * dpr);
    ctx.clip(cut, "evenodd");
    ctx.fillStyle = s.color;
    if (s.blur > 0) {
      // Canvas blur is a Gaussian around the shape; CSS's blur radius is
      // conventionally ~the same number, so pass it through.
      ctx.shadowColor = s.color;
      ctx.shadowBlur = s.blur * dpr;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
    ctx.fillRect(sx, sy, sw, sh);
    ctx.restore();
  }
}

function paintScreenHost(host: HostCanvas) {
  if (host._cbSkipPaint) return;
  const ctx = host.getContext("2d") as DrawElementCtx | null;
  if (!ctx) return;
  // Identity context — the DPR lives in drawChild's coordinates (see there).
  ctx.reset();
  try {
    // Direct children only (API contract). Window hosts are lifted to
    // direct children of the screen (see wrapWindow) so hit-testing works;
    // paint taskbar last so it stays above windows.
    const children = [...host.children].filter((c): c is HTMLElement => c instanceof HTMLElement);
    children.sort((a, b) => {
      const at = a.tagName === "CB-TASKBAR" ? 1 : 0;
      const bt = b.tagName === "CB-TASKBAR" ? 1 : 0;
      return at - bt;
    });
    const now = performance.now();
    let fading = false;
    for (const child of children) {
      if (child.style.display === "none") continue;
      let winChild: HTMLElement | undefined;
      let alpha = 1;
      if (child.classList.contains(WIN_HOST_CLASS)) {
        const host = child as HostCanvas;
        if (host._cbSkipPaint) continue;
        // Defence in depth for the ghost above: a host whose window is gone
        // has nothing to show but a stale bitmap.
        if (!host._cbHostChild?.isConnected) continue;
        winChild = host._cbHostChild;
        alpha = stepHostAlpha(host, winChild, now);
        if (alpha !== targetAlpha(winChild)) fading = true;
        // A fully faded-out window (closing) has nothing to contribute.
        if (alpha <= 0) continue;
      }
      if (child.style.visibility === "hidden") continue;
      const { x, y } = childDrawOrigin(child);
      if (winChild) dbg2("screen draws", winId(winChild), { x, y, alpha: alpha.toFixed(2) });
      ctx.globalAlpha = alpha;
      if (winChild) paintWindowShadow(ctx, winChild, child, x, y);
      drawChild(ctx, child, x, y);
      ctx.globalAlpha = 1;
    }
    // Keep the composite coming while any window is mid-fade, instead of
    // relying on something else (the animated wallpaper grid) to invalidate
    // this canvas every frame.
    if (fading && !_fadeRaf) {
      _fadeRaf = requestAnimationFrame(() => {
        _fadeRaf = 0;
        if (_screenHost) requestHostPaint(_screenHost);
      });
    }
  } catch (err) {
    console.warn("[html-canvas] screen host paint failed:", (err as Error).message);
  }
}

let _fadeRaf = 0;

/**
 * Move frame geometry onto the host and put the window in fill mode.
 * Ongoing reads/writes go through the platform window handle — no CSSOM
 * patching. Call AFTER `win` is a child of `host`.
 */
function bindWindowGeometry(host: HostCanvas, win: HTMLElement) {
  // Seed from the child's authored styles (still on win at wrap time).
  const seed = {
    left: win.style.left || null,
    top: win.style.top || null,
    width: win.style.width || null,
    height: win.style.height || null,
    zIndex: win.style.zIndex || null,
  };
  windowHandle(win).setFrame(seed);

  // Position/z live on the host only; clear them from the child so a stray
  // `win.style.left` read isn't a lie about layout (callers should use
  // the handle's frameStyle(), but defense in depth).
  for (const p of ["left", "top", "right", "bottom", "z-index"] as const) {
    win.style.removeProperty(p);
  }
  win.style.position = "static";
  win.style.margin = "0";
  win.style.boxSizing = "border-box";
  win.style.transformOrigin = "0 0";

  host.style.position = host.style.position || "absolute";
  host.style.display = "block";
  host.style.boxSizing = "border-box";
  host.style.pointerEvents = "auto";
  host.style.transformOrigin = "0 0";
  watchFrameTransitions(host);

  // If width/height still missing (fluent size pending), measure after layout.
  requestAnimationFrame(() => {
    if (!host.style.width || !host.style.height) {
      const r = win.getBoundingClientRect();
      const patch: { width?: string; height?: string } = {};
      if (!host.style.width && r.width) patch.width = `${Math.ceil(r.width)}px`;
      if (!host.style.height && r.height) patch.height = `${Math.ceil(r.height)}px`;
      if (patch.width || patch.height) windowHandle(win).setFrame(patch);
    }
    const r = host.getBoundingClientRect();
    syncBackingStore(host, Math.max(1, r.width), Math.max(1, r.height));
    requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  });

  const ro = new ResizeObserver((entries) => {
    const cr = entries[0]?.contentRect;
    // display:none (e.g. other-workspace .yore-ws-hidden) reports 0×0 —
    // resizing the backing store to 1×1 would wipe pixels needlessly.
    if (!cr || cr.width < 1 || cr.height < 1) return;
    syncBackingStore(host, Math.max(1, cr.width), Math.max(1, cr.height));
    requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  });
  ro.observe(host);
  host._cbRo = ro;

  // Minimize: drop the host from layout (display:none) so it leaves the
  // desktop composite. Keep the last bitmap for taskbar previews — do NOT
  // keep painting while the window is visibility/display hidden (that
  // resets the canvas to a blank frame and is what made restore "poof").
  //
  // Genie restore clears `.minimized` while `_cbSkipPaint` is still set.
  // Respect the skip: keep the host in layout, pointer-events off. Do NOT
  // force visibility:hidden here — sheet open needs a paintable host that
  // is only omitted from the screen composite (`hide: false`).
  const syncVisibility = () => {
    const minimized = win.classList.contains("minimized");
    const cs = getComputedStyle(win);
    dbg2(
      "syncVisibility",
      winId(win),
      JSON.stringify({
        minimized,
        display: cs.display,
        alpha: cs.getPropertyValue("--yore-win-alpha").trim(),
        skip: !!host._cbSkipPaint,
      }),
    );
    if (minimized || cs.display === "none" || win.hidden) {
      host.style.display = "none";
      host.style.visibility = "";
      host.style.pointerEvents = "none";
      if (_screenHost) requestHostPaint(_screenHost);
      return;
    }
    if (host._cbSkipPaint) {
      host.style.display = "block";
      host.style.pointerEvents = host._cbSkipInteractive ? "auto" : "none";
      if (_screenHost) requestHostPaint(_screenHost);
      return;
    }
    host.style.display = "block";
    host.style.visibility = "";
    host.style.pointerEvents = "auto";
    requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  };
  const mo = new MutationObserver(syncVisibility);
  mo.observe(win, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
  host._cbMo = mo;
  syncVisibility();

  host._cbGeomUnbind = () => {
    ro.disconnect();
    mo.disconnect();
  };
}

/**
 * Wrap a `.yore-window` in a permanent layoutsubtree host.
 * No-op when hosts are disabled or the window is already wrapped.
 * Returns the host canvas (or null).
 *
 * Window hosts are lifted to direct children of the screen host whenever
 * possible. Nested-under-#content hosts composite visually but miss hit
 * testing (clicks fall through) — the API hit-tests drawable subtrees of
 * the canvas that called drawElementImage.
 */
export function wrapWindow(win: HTMLElement): HostCanvas | null {
  if (!hostsEnabled() || !win || !win.isConnected) return null;
  if (windowHostOf(win)) return windowHostOf(win);

  const parent = win.parentNode;
  if (!parent) return null;

  const host = document.createElement("canvas") as HostCanvas;
  host.className = WIN_HOST_CLASS;
  host.setAttribute("layoutsubtree", "");
  host._cbHostKind = "window";
  host._cbHostChild = win;

  const rect = win.getBoundingClientRect();
  // Prefer authored style sizes when present (pre-layout mounts). CSS-only
  // sizes (e.g. `.yore-file-picker-dialog { width:600px }`) show up on GBC but
  // not win.style — stamp them onto the child BEFORE bindWindowGeometry so
  // the host gets real CSS width/height synchronously. Otherwise the host
  // canvas keeps an empty style size until a later rAF, and sheet genie
  // capture (scheduled on the next rAF) copies a 0×0 / default bitmap and
  // the open warp falls back to a delayed pop-in.
  const cssW = parseFloat(win.style.width) || rect.width || 1;
  const cssH = parseFloat(win.style.height) || rect.height || 1;
  if (!win.style.width && cssW > 1) win.style.width = `${Math.ceil(cssW)}px`;
  if (!win.style.height && cssH > 1) win.style.height = `${Math.ceil(cssH)}px`;
  syncBackingStore(host, cssW, cssH);

  // Lift onto the screen host (before the taskbar) so paintScreenHost
  // drawElementImage's them as first-class children — required for clicks.
  if (_screenHost && _screenHost.contains(win)) {
    const taskbar = _screenHost.querySelector("yore-taskbar");
    if (taskbar) _screenHost.insertBefore(host, taskbar);
    else _screenHost.appendChild(host);
    host.appendChild(win);
  } else {
    parent.insertBefore(host, win);
    host.appendChild(win);
  }
  bindWindowGeometry(host, win);

  host.onpaint = () => paintWindowHost(host);
  watchContextLoss(host);

  // If the window is removed from the host (sheet teardown, destroyWindowGroup,
  // etc.) drop the host too — an empty yore-win-host still gets screen paints
  // and its onpaint throws "Only immediate children…".
  //
  // Tear down the CAPTURED host, not `windowHostOf(win)`: by the time this
  // observer runs the window is already detached, so the lookup returns null.
  // Routing through `disposeWindowHost` here left the empty canvas on the
  // screen host — still composited, still holding the closed window's last
  // bitmap, i.e. a ghost window that never went away (every `× close` did
  // this, since destroyWindowGroup removes the window directly).
  const childMo = new MutationObserver(() => {
    if (win.parentElement === host && win.isConnected) return;
    tearDownHost(host);
  });
  childMo.observe(host, { childList: true });
  const prevUnbind = host._cbGeomUnbind;
  host._cbGeomUnbind = () => {
    childMo.disconnect();
    prevUnbind?.();
  };

  requestHostPaint(host);
  if (_screenHost) requestHostPaint(_screenHost);
  return host;
}

/**
 * Repaint a host after the GPU takes its bitmap away.
 *
 * A 2D canvas is not immune to a GPU process crash: Chrome fires `contextlost`
 * on the canvas and hands back a blank backing store on `contextrestored`.
 * Nothing else would ask these hosts to repaint — a window whose content is
 * static invalidates nothing — so without this the desktop comes back from a
 * GPU crash with blank windows until each one happens to change. Both events
 * are logged so a user who sees the browser's crash view can say whether the
 * page rode through one.
 */
function watchContextLoss(host: HostCanvas) {
  host.addEventListener("contextlost", (e) => {
    // Let Chrome restore the context rather than abandoning it.
    e.preventDefault();
    console.warn(`[html-canvas] ${host._cbHostKind} host: 2D context lost`);
  });
  host.addEventListener("contextrestored", () => {
    console.warn(`[html-canvas] ${host._cbHostKind} host: 2D context restored — repainting`);
    requestHostPaint(host);
    if (_screenHost && _screenHost !== host) requestHostPaint(_screenHost);
  });
}

/** Unwire + drop a host canvas, and repaint the desktop without it. */
function tearDownHost(host: HostCanvas) {
  host.onpaint = null;
  host._cbSkipPaint = true;
  host._cbGeomUnbind?.();
  host._cbGeomUnbind = undefined;
  host._cbHostChild = undefined;
  host.remove();
  if (_screenHost) requestHostPaint(_screenHost);
}

/**
 * Remove a window's permanent host (and the window, if still inside it).
 * Safe to call when hosts are off or the window isn't wrapped — then it's
 * just `win.remove()`. Prefer this over a bare `win.remove()` so the
 * orphaned `yore-win-host` canvas doesn't linger on `#yore-screen`.
 */
export function disposeWindowHost(win: HTMLElement | null | undefined) {
  if (!win) return;
  const host = windowHostOf(win);
  win.remove();
  if (host) tearDownHost(host);
}

/**
 * `position:fixed` / `inset:0` layers collapse or mis-anchor inside a
 * layoutsubtree canvas (the canvas is the containing block). Pin full-bleed
 * layers to absolute viewport boxes and re-place the taskbar from its
 * current edge metrics so drawElementImage sees non-zero boxes.
 */
function pinDesktopLayers(host: HostCanvas) {
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  for (const id of ["vignette", "grid", "content"]) {
    const el = host.querySelector<HTMLElement>(`#${id}`);
    if (!el) continue;
    el.style.position = "absolute";
    el.style.left = "0";
    el.style.top = "0";
    el.style.right = "auto";
    el.style.bottom = "auto";
    el.style.width = `${vw}px`;
    el.style.height = `${vh}px`;
  }
  const desktop = host.querySelector<HTMLElement>("yore-desktop");
  if (desktop) {
    desktop.style.position = "absolute";
    desktop.style.left = "0";
    desktop.style.top = "0";
    desktop.style.width = `${vw}px`;
    desktop.style.height = `${vh}px`;
  }
  const taskbar = host.querySelector<HTMLElement>("yore-taskbar");
  if (taskbar) {
    const edge = document.documentElement.getAttribute("data-taskbar-edge") || "bottom";
    taskbar.style.setProperty("position", "absolute", "important");
    taskbar.style.right = "auto";
    taskbar.style.bottom = "auto";
    if (edge === "left" || edge === "right") {
      taskbar.style.top = "0";
      taskbar.style.height = `${vh}px`;
      taskbar.style.width = "";
      void taskbar.offsetWidth;
      const thickness = Math.max(28, taskbar.getBoundingClientRect().width || 40);
      taskbar.style.width = `${thickness}px`;
      taskbar.style.left = edge === "left" ? "0" : `${Math.max(0, vw - thickness)}px`;
    } else {
      taskbar.style.left = "0";
      taskbar.style.width = `${vw}px`;
      taskbar.style.height = "28px";
      const thickness = 28;
      taskbar.style.top = edge === "top" ? "0px" : `${Math.max(0, vh - thickness)}px`;
    }
  }
}

/**
 * Promote `#yore-screen` from a `display:contents` div into a fullscreen
 * layoutsubtree canvas that permanently hosts the desktop layers. No-op when
 * hosts are disabled or already installed. Call AFTER taskbar/desktop init
 * so layer styles exist for pinDesktopLayers().
 */
export function installDesktopHost(): HostCanvas | null {
  if (!hostsEnabled()) return null;
  if (_screenHost?.isConnected) return _screenHost;

  const screen = document.getElementById("yore-screen");
  if (!screen) return null;

  const host = document.createElement("canvas") as HostCanvas;
  host.id = "yore-screen";
  host.className = SCREEN_HOST_CLASS;
  host.setAttribute("layoutsubtree", "");
  host._cbHostKind = "screen";

  while (screen.firstChild) host.appendChild(screen.firstChild);
  screen.replaceWith(host);

  const syncSize = () => {
    syncBackingStore(host, window.innerWidth || 1, window.innerHeight || 1);
    pinDesktopLayers(host);
    requestHostPaint(host);
  };
  host.style.cssText =
    "position:fixed;inset:0;width:100vw;height:100vh;display:block;margin:0;padding:0;border:0;z-index:0";
  document.documentElement.dataset.htmlCanvasHosts = "1";
  syncSize();
  window.addEventListener("resize", syncSize);

  host.onpaint = () => paintScreenHost(host);
  watchContextLoss(host);
  _screenHost = host;

  const content = host.querySelector("#content");
  if (content) {
    for (const win of content.querySelectorAll(".yore-window")) {
      wrapWindow(win as HTMLElement);
    }
  }

  requestHostPaint(host);
  return host;
}

/**
 * Omit a window host from the desktop composite (genie in flight).
 *
 * `hide` (default true) also sets `visibility:hidden` on the host, which
 * freezes the bitmap — `paintWindowHost` refuses to draw a hidden tree
 * (drawing it would blank the canvas). Pass `hide: false` when the host
 * must stay paintable while screen-skipped (sheet open: warm capture
 * without flashing the full-size sheet before the genie first frame).
 *
 * `interactive` keeps the host clickable while skipped. Default false: a
 * genie is a transition to somewhere else, so swallowing clicks is right.
 * Wobbly is the opposite — the window is still THERE, just jiggling, and a
 * dead window for the length of the settle is a bug (it ate the resize drag
 * that followed a drag). Hit-testing then uses the rigid box under the
 * deformed picture, which is exactly what Compiz's input region did.
 */
export function setWindowHostSkipped(
  win: HTMLElement,
  skipped: boolean,
  opts: { hide?: boolean; interactive?: boolean } = {},
) {
  const host = windowHostOf(win);
  if (!host) return;
  host._cbSkipPaint = skipped;
  host._cbSkipInteractive = skipped ? !!opts.interactive : false;
  const hide = opts.hide !== false;
  if (skipped) {
    host.style.pointerEvents = opts.interactive ? "auto" : "none";
    if (hide) host.style.visibility = "hidden";
    else host.style.visibility = "";
  } else if (host.style.display !== "none") {
    host.style.visibility = "";
    host.style.pointerEvents = "auto";
  }
  if (_screenHost) requestHostPaint(_screenHost);
}

/** Freeze/unfreeze the host bitmap (see `_cbFreezeBitmap`). */
export function setWindowHostBitmapFrozen(win: HTMLElement, frozen: boolean) {
  const host = windowHostOf(win);
  if (!host) return;
  host._cbFreezeBitmap = frozen;
  if (!frozen) {
    requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  }
}

/** Copy a host bitmap 1:1 — every backing store is already device-sized. */
function copyCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = Math.max(1, src.width);
  out.height = Math.max(1, src.height);
  const ctx = out.getContext("2d");
  if (ctx && src.width && src.height) ctx.drawImage(src, 0, 0);
  return out;
}

/** Snapshot the live desktop host bitmap (cube face). Null if not hosted. */
export function captureDesktopHost(): HTMLCanvasElement | null {
  if (!_screenHost?.isConnected) return null;
  requestHostPaint(_screenHost);
  return copyCanvas(_screenHost);
}

type CaptureRect = { left: number; top: number; width: number; height: number };
type CaptureOpts = {
  rect?: CaptureRect;
  dpr?: number;
  /** When false, copy the host bitmap without requestPaint. Default true. */
  fresh?: boolean;
};

function hostLayoutRect(host: HostCanvas): CaptureRect {
  // The live box (drawElementImage's hit-test translate applied); the
  // authored styles are the fallback for a host that hasn't painted yet.
  // Both are plain CSS pixels at any DPR — see drawChild.
  const r = host.getBoundingClientRect();
  if (r.width > 0 && r.height > 0) {
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  const w = parseFloat(host.style.width);
  const h = parseFloat(host.style.height);
  const left = parseFloat(host.style.left);
  const top = parseFloat(host.style.top);
  return {
    left: Number.isFinite(left) ? left : 0,
    top: Number.isFinite(top) ? top : 0,
    width: w > 0 ? w : 1,
    height: h > 0 ? h : 1,
  };
}

/**
 * Snapshot a permanently-hosted window's warm bitmap. Returns null when
 * hosts are off or the element isn't wrapped — callers fall back to FLIP /
 * instant / tooltip.
 */
export async function captureElement(el: HTMLElement, opts: CaptureOpts = {}) {
  if (!hostsEnabled() || !el || !el.isConnected) return null;

  const host = windowHostOf(el);
  if (!host) return null;

  if (opts.fresh !== false) {
    requestHostPaint(host);
    // One frame so onpaint can land if a resize just happened.
    await nextFrame();
  }
  const snap = copyCanvas(host);
  return snap.width ? snap : null;
}

export async function captureWindow(win: HTMLElement, opts: CaptureOpts = {}) {
  if (!hostsEnabled()) return null;
  const host = windowHostOf(win);
  if (!host) return null;
  // Prefer an explicit rect; otherwise measure (visibility:hidden hosts
  // still have a layout box; fall back to authored style sizes).
  const rect = opts.rect || hostLayoutRect(host);
  const canvas = await captureElement(win, { ...opts, rect });
  if (!canvas) return null;
  return { canvas, rect, dpr: opts.dpr || dprNow() };
}
