// html-in-canvas — live-DOM rasterization + permanent canvas hosts.
//
// Chromium's experimental `CanvasRenderingContext2D.drawElementImage`
// (chrome://flags → "Experimental Web Platform features", or
// `--enable-features=CanvasDrawElement`) rasterizes a live DOM subtree —
// shadow roots and all — into a 2D canvas. That texture is what genie / the
// desktop cube / taskbar previews warp.
//
// Two modes:
//
// 1. **Permanent hosts** (preferred) — when the flag is on AND nested
//    `<canvas layoutsubtree>` works (Chromium ≥152 / after main@{#1660605}),
//    `#cb-screen` becomes a fullscreen layoutsubtree canvas and every window
//    lives inside its own nested host canvas. Identity `onpaint` keeps them
//    visible; effect capture is a bitmap copy — no reparent, no 2-frame blank.
//
// 2. **Legacy reparent capture** — when the flat API exists but nesting does
//    not (Chrome 149 + flag), or hosts were not installed, `captureElement`
//    momentarily reparents under a one-shot canvas (the old path). Callers
//    still fall back to FLIP/instant when `isSupported()` is false.
//
// If the flag is off OR the browser is too old for nesting, permanent hosts
// stay fully disabled (`hostsEnabled()` → false) and the desktop keeps its
// plain-DOM structure.

const WIN_HOST_CLASS = "cb-win-host";
const SCREEN_HOST_CLASS = "cb-screen-host";

type DrawElementCtx = CanvasRenderingContext2D & {
  drawElementImage(el: Element, x: number, y: number): DOMMatrix | void;
  drawElementImage(el: Element, x: number, y: number, w: number, h: number): DOMMatrix | void;
};

type HostCanvas = HTMLCanvasElement & {
  _cbHostKind?: "screen" | "window";
  _cbHostChild?: HTMLElement;
  _cbSkipPaint?: boolean;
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

function drawChild(ctx: DrawElementCtx, el: Element, x: number, y: number) {
  const t = ctx.drawElementImage(el, x, y);
  if (t && el instanceof HTMLElement) {
    el.style.transform = t.toString();
  }
}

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
  if (!win || host._cbSkipPaint) return;
  const ctx = host.getContext("2d") as DrawElementCtx | null;
  if (!ctx) return;
  const dpr = dprNow();
  ctx.reset();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  try {
    drawChild(ctx, win, 0, 0);
  } catch (err) {
    console.warn("[html-canvas] window host paint failed:", (err as Error).message);
  }
}

function childDrawOrigin(child: HTMLElement): { x: number; y: number } {
  // layoutsubtree can make getComputedStyle(position) report `static` even
  // when the inline style is absolute — offsetLeft/Top then ignore top/left.
  // Prefer the authored absolute offsets we pin in pinDesktopLayers / wrap.
  const left = parseFloat(child.style.left);
  const top = parseFloat(child.style.top);
  if (Number.isFinite(left) && Number.isFinite(top)) return { x: left, y: top };
  return { x: child.offsetLeft || 0, y: child.offsetTop || 0 };
}

function paintScreenHost(host: HostCanvas) {
  if (host._cbSkipPaint) return;
  const ctx = host.getContext("2d") as DrawElementCtx | null;
  if (!ctx) return;
  const dpr = dprNow();
  ctx.reset();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  try {
    // Direct children only (API contract). Nested window hosts inside
    // #content paint first (reverse-tree onpaint order) and are composited
    // into #content via Chromium's nested-canvas placeholder swap.
    for (const child of host.children) {
      if (!(child instanceof HTMLElement)) continue;
      const { x, y } = childDrawOrigin(child);
      drawChild(ctx, child, x, y);
    }
  } catch (err) {
    console.warn("[html-canvas] screen host paint failed:", (err as Error).message);
  }
}

/** Redirect geometry writes on `win.style` to the host canvas. */
function bindWindowGeometry(host: HostCanvas, win: HTMLElement) {
  const style = win.style;
  const props = ["left", "top", "width", "height", "zIndex", "right", "bottom"] as const;

  // Read authored geometry BEFORE redirecting getters to the (still empty) host.
  const seed: Partial<Record<(typeof props)[number], string>> = {};
  for (const prop of props) {
    const v = style[prop];
    if (v) seed[prop] = v;
  }

  const saved: Partial<Record<(typeof props)[number], PropertyDescriptor>> = {};
  for (const prop of props) {
    const desc = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, prop);
    if (!desc?.set || !desc.get) continue;
    saved[prop] = desc;
  }

  for (const prop of props) {
    if (seed[prop]) Reflect.set(host.style, prop, seed[prop]);
  }

  // Keep explicit pixel sizes on BOTH host and window. `width:100%` on the
  // child with no host size is a circular dependency and collapses the host
  // (and leaves an empty bitmap). left/top/z-index live only on the host.
  const applySizeToWin = (prop: "width" | "height", v: string) => {
    saved[prop]?.set?.call(style, v);
  };
  if (seed.width) applySizeToWin("width", seed.width);
  if (seed.height) applySizeToWin("height", seed.height);
  saved.left?.set?.call(style, "");
  saved.top?.set?.call(style, "");
  saved.right?.set?.call(style, "");
  saved.bottom?.set?.call(style, "");
  style.position = "static";
  style.margin = "0";
  style.boxSizing = "border-box";

  for (const prop of props) {
    const desc = saved[prop];
    if (!desc?.set || !desc.get) continue;
    Object.defineProperty(style, prop, {
      configurable: true,
      enumerable: true,
      get() {
        return Reflect.get(host.style, prop) || desc.get!.call(style);
      },
      set(v: string) {
        Reflect.set(host.style, prop, v);
        if (prop === "width" || prop === "height") {
          desc.set!.call(style, v);
          const cssW = parseFloat(host.style.width) || host.getBoundingClientRect().width || 1;
          const cssH = parseFloat(host.style.height) || host.getBoundingClientRect().height || 1;
          syncBackingStore(host, cssW, cssH);
          requestHostPaint(host);
          if (_screenHost) requestHostPaint(_screenHost);
        }
      },
    });
  }

  host.style.position = host.style.position || "absolute";
  host.style.display = "block";
  host.style.boxSizing = "border-box";
  host.style.pointerEvents = "auto";

  // If width/height still missing (fluent size pending), measure after layout.
  requestAnimationFrame(() => {
    if (!host.style.width || !host.style.height) {
      const r = win.getBoundingClientRect();
      if (!host.style.width && r.width) {
        host.style.width = `${Math.ceil(r.width)}px`;
        applySizeToWin("width", host.style.width);
      }
      if (!host.style.height && r.height) {
        host.style.height = `${Math.ceil(r.height)}px`;
        applySizeToWin("height", host.style.height);
      }
    }
    const r = host.getBoundingClientRect();
    syncBackingStore(host, Math.max(1, r.width), Math.max(1, r.height));
    requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  });

  const ro = new ResizeObserver((entries) => {
    const cr = entries[0]?.contentRect;
    if (!cr) return;
    syncBackingStore(host, Math.max(1, cr.width), Math.max(1, cr.height));
    requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  });
  ro.observe(host);
  host._cbRo = ro;

  // minimized / display:none on the window → hide the host so the desktop
  // paint doesn't keep a stale window footprint.
  const syncVisibility = () => {
    const cs = getComputedStyle(win);
    if (win.classList.contains("minimized") || cs.display === "none" || win.hidden) {
      host.style.display = "none";
    } else {
      host.style.display = "block";
      requestHostPaint(host);
      if (_screenHost) requestHostPaint(_screenHost);
    }
  };
  const mo = new MutationObserver(syncVisibility);
  mo.observe(win, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
  host._cbMo = mo;
  syncVisibility();

  host._cbGeomUnbind = () => {
    ro.disconnect();
    mo.disconnect();
    for (const prop of props) {
      const desc = saved[prop];
      if (desc) Object.defineProperty(style, prop, desc);
      else delete (style as unknown as Record<string, unknown>)[prop];
    }
  };
}

/**
 * Wrap a `.tk-window` in a permanent nested layoutsubtree host.
 * No-op when hosts are disabled or the window is already wrapped.
 * Returns the host canvas (or null).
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
  // Prefer authored style sizes when present (pre-layout mounts).
  const cssW = parseFloat(win.style.width) || rect.width || 1;
  const cssH = parseFloat(win.style.height) || rect.height || 1;
  syncBackingStore(host, cssW, cssH);

  parent.insertBefore(host, win);
  host.appendChild(win);
  bindWindowGeometry(host, win);

  host.onpaint = () => paintWindowHost(host);
  requestHostPaint(host);
  if (_screenHost) requestHostPaint(_screenHost);
  return host;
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
  const desktop = host.querySelector<HTMLElement>("cb-desktop");
  if (desktop) {
    desktop.style.position = "absolute";
    desktop.style.left = "0";
    desktop.style.top = "0";
    desktop.style.width = `${vw}px`;
    desktop.style.height = `${vh}px`;
  }
  const taskbar = host.querySelector<HTMLElement>("cb-taskbar");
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
 * Promote `#cb-screen` from a `display:contents` div into a fullscreen
 * layoutsubtree canvas that permanently hosts the desktop layers. No-op when
 * hosts are disabled or already installed. Call AFTER taskbar/desktop init
 * so layer styles exist for pinDesktopLayers().
 */
export function installDesktopHost(): HostCanvas | null {
  if (!hostsEnabled()) return null;
  if (_screenHost?.isConnected) return _screenHost;

  const screen = document.getElementById("cb-screen");
  if (!screen) return null;

  const host = document.createElement("canvas") as HostCanvas;
  host.id = "cb-screen";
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
    for (const win of content.querySelectorAll(".tk-window")) {
      wrapWindow(win as HTMLElement);
    }
  }

  requestHostPaint(host);
  return host;
}

/** Mark a window host skipped in the next desktop paint (genie in flight). */
export function setWindowHostSkipped(win: HTMLElement, skipped: boolean) {
  const host = windowHostOf(win);
  if (!host) return;
  host._cbSkipPaint = skipped;
  if (skipped) host.style.visibility = "hidden";
  else host.style.visibility = "";
  if (_screenHost) requestHostPaint(_screenHost);
}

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
type CaptureOpts = { rect?: CaptureRect; dpr?: number; zIndex?: number; asContainer?: boolean };

/**
 * Rasterize a live element. Prefer a warm window-host bitmap when the element
 * is permanently wrapped; otherwise fall back to the legacy reparent dance
 * (only when the flat API is available).
 */
export async function captureElement(el: HTMLElement, opts: CaptureOpts = {}) {
  if (!isSupported() || !el || !el.isConnected) return null;

  const host = windowHostOf(el);
  if (host) {
    requestHostPaint(host);
    // One frame so onpaint can land if a resize just happened.
    await nextFrame();
    const snap = copyCanvas(host);
    // Match legacy return: a canvas sized to the capture.
    return snap.width ? snap : null;
  }

  return captureElementLegacy(el, opts);
}

async function captureElementLegacy(el: HTMLElement, opts: CaptureOpts = {}) {
  const rect = opts.rect || el.getBoundingClientRect();
  const w = Math.max(1, Math.ceil(rect.width));
  const h = Math.max(1, Math.ceil(rect.height));
  const dpr = opts.dpr ?? dprNow();

  const canvas = document.createElement("canvas");
  canvas.setAttribute("layoutsubtree", "");
  canvas.width = Math.ceil(w * dpr);
  canvas.height = Math.ceil(h * dpr);
  const z = opts.zIndex ?? 2147483647;
  canvas.style.cssText =
    `position:fixed;left:${rect.left}px;top:${rect.top}px;` +
    `width:${w}px;height:${h}px;margin:0;pointer-events:none;z-index:${z}`;

  const parent = el.parentNode;
  const placeholder = document.createComment("cb-capture");
  const savedStyle = el.getAttribute("style");

  try {
    document.body.appendChild(canvas);
    el.replaceWith(placeholder);
    el.style.transform = "none";
    el.style.margin = "0";
    el.style.left = "0";
    el.style.top = "0";
    if (opts.asContainer) {
      el.style.position = "relative";
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    } else {
      el.style.position = "static";
    }
    canvas.appendChild(el);

    await nextFrame();
    await nextFrame();

    const ctx = canvas.getContext("2d") as DrawElementCtx | null;
    ctx?.drawElementImage(el, 0, 0);
    return canvas;
  } catch (err) {
    console.warn("[html-canvas] capture failed:", (err as Error).message);
    return null;
  } finally {
    if (placeholder.parentNode) placeholder.replaceWith(el);
    else if (parent) parent.appendChild(el);
    if (savedStyle === null) el.removeAttribute("style");
    else el.setAttribute("style", savedStyle);
    canvas.remove();
  }
}

export async function captureWindow(win: HTMLElement, opts: CaptureOpts = {}) {
  const host = windowHostOf(win);
  const rect = opts.rect || (host || win).getBoundingClientRect();
  const canvas = await captureElement(win, { ...opts, rect });
  if (!canvas) return null;
  return { canvas, rect, dpr: opts.dpr || dprNow() };
}
