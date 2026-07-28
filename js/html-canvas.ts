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
// API in `js/window-frame.ts` — when hosted, those properties live on the
// host canvas. Callers use writeFrame/readFrame; we do not patch CSSOM.

import { WIN_HOST_CLASS, writeFrame } from "./window-frame.ts";

const SCREEN_HOST_CLASS = "yore-screen-host";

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
  _cbGeomUnbind?: () => void;
  onpaint: ((ev?: Event) => void) | null;
  requestPaint?: () => void;
};

let _supported: boolean | null = null;
let _nestedSupported: boolean | null = null;
let _screenHost: HostCanvas | null = null;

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
 * Draw a child at a CSS-pixel offset within its host canvas. `scale` is the
 * host's backing-store-to-CSS ratio (see `hostScale`).
 *
 * **`drawElementImage` coordinates are BACKING-STORE pixels, and the element
 * is rasterized at the canvas's own device resolution automatically.** So the
 * DPR belongs in the COORDINATES, never in a `ctx.setTransform(dpr, …)`: a
 * scaled context scales the ELEMENT ITSELF (a 200×100 div drew 400×200 at
 * dpr 2), and because a parent layoutsubtree canvas rasterizes its children
 * with their CSS transforms, every window on a Retina display came out 2×.
 * Verified at dpr 1 and 2 in `docs/repros/html-canvas-dpr.html`.
 *
 * The returned matrix is already in CSS space (`matrix(1,0,0,1,x,y)` at any
 * DPR), so it's assigned verbatim.
 */
function drawChild(ctx: DrawElementCtx, el: Element, x: number, y: number, scale: number) {
  const t = ctx.drawElementImage(el, x * scale, y * scale);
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
 * Backing-store-to-CSS ratio for a host canvas.
 *
 * The SCREEN host paints to the page, so it needs the usual DPR-multiplied
 * backing store. A WINDOW host does not: it's rasterized by its parent
 * layoutsubtree canvas, which already applies the device scale to the whole
 * subtree. Give a nested host a DPR-sized buffer and its content is drawn at
 * dpr× into a box only dpr× bigger than CSS — i.e. rendered twice as large
 * and clipped to the left half (the "everything is HUGE" Retina bug).
 * `docs/repros/html-canvas-dpr.html` demonstrates both.
 */
function hostScale(canvas: HTMLCanvasElement): number {
  return (canvas as HostCanvas)._cbHostKind === "window" ? 1 : dprNow();
}

function syncBackingStore(canvas: HTMLCanvasElement, cssW: number, cssH: number, scale = dprNow()) {
  const w = Math.max(1, Math.ceil(cssW * scale));
  const h = Math.max(1, Math.ceil(cssH * scale));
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
    drawChild(ctx, win, 0, 0, hostScale(host));
  } catch (err) {
    console.warn("[html-canvas] window host paint failed:", (err as Error).message);
  }
}

function childDrawOrigin(child: HTMLElement): { x: number; y: number } {
  // Inside a layoutsubtree canvas, offsetLeft/Top are always 0 even for
  // position:absolute children — layout offsets don't propagate. Author
  // left/top (pinned in pinDesktopLayers / writeFrame) are the draw origin.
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
 * on the pre-transition frame (or snaps once via writeFrame). Watch the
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

function paintScreenHost(host: HostCanvas) {
  if (host._cbSkipPaint) return;
  const ctx = host.getContext("2d") as DrawElementCtx | null;
  if (!ctx) return;
  // Identity context — the DPR lives in drawChild's coordinates (see there).
  ctx.reset();
  const scale = hostScale(host);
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
    for (const child of children) {
      if (child.style.display === "none") continue;
      if (child.classList.contains(WIN_HOST_CLASS)) {
        const host = child as HostCanvas;
        if (host._cbSkipPaint) continue;
        // Defence in depth for the ghost above: a host whose window is gone
        // has nothing to show but a stale bitmap.
        if (!host._cbHostChild?.isConnected) continue;
      }
      if (child.style.visibility === "hidden") continue;
      const { x, y } = childDrawOrigin(child);
      drawChild(ctx, child, x, y, scale);
    }
  } catch (err) {
    console.warn("[html-canvas] screen host paint failed:", (err as Error).message);
  }
}

/**
 * Move frame geometry onto the host and put the window in fill mode.
 * Ongoing reads/writes go through `writeFrame` / `readFrame` — no CSSOM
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
  writeFrame(win, seed);

  // Position/z live on the host only; clear them from the child so a stray
  // `win.style.left` read isn't a lie about layout (callers should use
  // readFrame, but defense in depth).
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
      if (patch.width || patch.height) writeFrame(win, patch);
    }
    const r = host.getBoundingClientRect();
    syncBackingStore(host, Math.max(1, r.width), Math.max(1, r.height), 1);
    requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  });

  const ro = new ResizeObserver((entries) => {
    const cr = entries[0]?.contentRect;
    // display:none (e.g. other-workspace .yore-ws-hidden) reports 0×0 —
    // resizing the backing store to 1×1 would wipe pixels needlessly.
    if (!cr || cr.width < 1 || cr.height < 1) return;
    syncBackingStore(host, Math.max(1, cr.width), Math.max(1, cr.height), 1);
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
  syncBackingStore(host, cssW, cssH, 1);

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

/**
 * Copy a host bitmap, optionally upscaling by `scale`.
 *
 * A WINDOW host's backing store is CSS-sized (see `hostScale`), but its
 * snapshot holds real device-resolution detail — drawing it into a dpr×
 * bigger canvas recovers that instead of upscaling CSS pixels, so genie /
 * burn textures stay crisp on a Retina display. The screen host is already
 * device-sized and copies 1:1.
 */
function copyCanvas(src: HTMLCanvasElement, scale = 1): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.ceil(src.width * scale));
  out.height = Math.max(1, Math.ceil(src.height * scale));
  const ctx = out.getContext("2d");
  if (ctx && src.width && src.height) ctx.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

/**
 * How much bigger than its backing store a host's real pixels are — i.e. the
 * factor an effect texture should be captured at. 1 for the screen host
 * (already device-sized), devicePixelRatio for a CSS-sized window host.
 */
export function hostTextureScale(host: HTMLCanvasElement): number {
  return dprNow() / hostScale(host);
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
  const snap = copyCanvas(host, hostTextureScale(host));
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
