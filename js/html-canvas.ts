// html-in-canvas — permanent nested canvas hosts for system effects.
//
// Chromium's experimental `CanvasRenderingContext2D.drawElementImage`
// (chrome://flags → "Experimental Web Platform features", or
// `--enable-features=CanvasDrawElement`) rasterizes a live DOM subtree —
// shadow roots and all — into a 2D canvas. That texture is what genie / the
// desktop cube / taskbar previews warp.
//
// All-or-nothing: when the flag is on AND nested `<canvas layoutsubtree>`
// works (Chromium ≥152 / after main@{#1660605}), `#cb-screen` becomes a
// fullscreen host and every window lives in a nested `cb-win-host`. Identity
// `onpaint` keeps them visible; effect capture is a warm bitmap copy.
//
// Otherwise (`hostsEnabled()` → false) nothing here installs — plain DOM
// desktop, and callers fall back to FLIP / fade / instant / text tooltips.
// There is no middle "reparent for two frames" path.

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
      if (child.classList.contains(WIN_HOST_CLASS) && (child as HostCanvas)._cbSkipPaint) continue;
      if (child.style.visibility === "hidden") continue;
      const { x, y } = childDrawOrigin(child);
      drawChild(ctx, child, x, y);
    }
  } catch (err) {
    console.warn("[html-canvas] screen host paint failed:", (err as Error).message);
  }
}

/**
 * Redirect geometry writes on `win` to the host canvas.
 *
 * Chromium's `CSSStyleDeclaration` no longer exposes prototype accessors for
 * `left`/`top`/… (descriptors are null), and the toolkit writes geometry via
 * `style.setProperty()` — which bypasses any IDL `style.left =` interceptor.
 * So we patch setProperty/removeProperty/getPropertyValue AND install own
 * accessors for direct assignment (cluster drag still uses `el.style.left =`).
 */
function bindWindowGeometry(host: HostCanvas, win: HTMLElement) {
  const style = win.style;
  const camelProps = ["left", "top", "width", "height", "zIndex", "right", "bottom"] as const;
  type CamelProp = (typeof camelProps)[number];
  const kebabOf: Record<CamelProp, string> = {
    left: "left",
    top: "top",
    width: "width",
    height: "height",
    zIndex: "z-index",
    right: "right",
    bottom: "bottom",
  };
  const camelOfKebab = new Map<string, CamelProp>(
    (Object.entries(kebabOf) as [CamelProp, string][]).map(([c, k]) => [k, c]),
  );

  const origSetProperty = style.setProperty.bind(style);
  const origRemoveProperty = style.removeProperty.bind(style);
  const origGetPropertyValue = style.getPropertyValue.bind(style);

  // Read authored geometry BEFORE clearing / redirecting.
  const seed: Partial<Record<CamelProp, string>> = {};
  for (const prop of camelProps) {
    const kebab = kebabOf[prop];
    const v = style[prop] || origGetPropertyValue(kebab);
    if (v) seed[prop] = v;
  }

  for (const prop of camelProps) {
    if (seed[prop]) host.style.setProperty(kebabOf[prop], seed[prop]!);
  }

  // Keep explicit pixel sizes on BOTH host and window. `width:100%` on the
  // child with no host size is a circular dependency and collapses the host
  // (and leaves an empty bitmap). left/top/z-index live only on the host.
  const applySizeToWin = (prop: "width" | "height", v: string) => {
    origSetProperty(prop, v);
  };
  if (seed.width) applySizeToWin("width", seed.width);
  if (seed.height) applySizeToWin("height", seed.height);
  for (const p of ["left", "top", "right", "bottom"] as const) {
    origRemoveProperty(p);
  }
  style.position = "static";
  style.margin = "0";
  style.boxSizing = "border-box";

  const paintAfterGeom = (sized: boolean) => {
    if (sized) {
      const cssW = parseFloat(host.style.width) || host.getBoundingClientRect().width || 1;
      const cssH = parseFloat(host.style.height) || host.getBoundingClientRect().height || 1;
      syncBackingStore(host, cssW, cssH);
    }
    requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  };

  const applyGeom = (camel: CamelProp, value: string, priority?: string) => {
    const kebab = kebabOf[camel];
    if (priority) host.style.setProperty(kebab, value, priority);
    else host.style.setProperty(kebab, value);
    if (camel === "width" || camel === "height") {
      applySizeToWin(camel, value);
      paintAfterGeom(true);
    } else {
      paintAfterGeom(false);
    }
  };

  const clearGeom = (camel: CamelProp) => {
    const kebab = kebabOf[camel];
    host.style.removeProperty(kebab);
    if (camel === "width" || camel === "height") origRemoveProperty(kebab);
    paintAfterGeom(camel === "width" || camel === "height");
  };

  const normalizeKebab = (prop: string) =>
    prop.startsWith("--") ? prop : prop.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());

  style.setProperty = (prop: string, value: string, priority?: string) => {
    const kebab = normalizeKebab(prop);
    const camel = camelOfKebab.get(kebab);
    if (camel) {
      applyGeom(camel, value, priority);
      return;
    }
    origSetProperty(prop, value, priority);
  };
  style.removeProperty = (prop: string) => {
    const kebab = normalizeKebab(prop);
    const camel = camelOfKebab.get(kebab);
    if (camel) {
      clearGeom(camel);
      return "";
    }
    return origRemoveProperty(prop);
  };
  style.getPropertyValue = (prop: string) => {
    const kebab = normalizeKebab(prop);
    const camel = camelOfKebab.get(kebab);
    if (camel) return host.style.getPropertyValue(kebab);
    return origGetPropertyValue(prop);
  };

  // Direct IDL assignment (cluster drag: `el.style.left = …`) — prototype
  // accessors are gone, but own accessors on the instance still intercept.
  for (const prop of camelProps) {
    Object.defineProperty(style, prop, {
      configurable: true,
      enumerable: true,
      get() {
        return host.style.getPropertyValue(kebabOf[prop]) || "";
      },
      set(v: string) {
        applyGeom(prop, v == null ? "" : String(v));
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
        const w = `${Math.ceil(r.width)}px`;
        host.style.width = w;
        applySizeToWin("width", w);
      }
      if (!host.style.height && r.height) {
        const h = `${Math.ceil(r.height)}px`;
        host.style.height = h;
        applySizeToWin("height", h);
      }
    }
    const r = host.getBoundingClientRect();
    syncBackingStore(host, Math.max(1, r.width), Math.max(1, r.height));
    requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  });

  const ro = new ResizeObserver((entries) => {
    const cr = entries[0]?.contentRect;
    // display:none (e.g. other-workspace .cb-ws-hidden) reports 0×0 —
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
  // Respect the skip: keep the host in layout but hidden so MutationObserver
  // doesn't wipe the visibility:hidden `setWindowHostSkipped` just applied.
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
      host.style.visibility = "hidden";
      host.style.pointerEvents = "none";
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
    style.setProperty = origSetProperty;
    style.removeProperty = origRemoveProperty;
    style.getPropertyValue = origGetPropertyValue;
    for (const prop of camelProps) {
      delete (style as unknown as Record<string, unknown>)[prop];
    }
  };
}

/**
 * Wrap a `.tk-window` in a permanent layoutsubtree host.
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
  // Prefer authored style sizes when present (pre-layout mounts).
  const cssW = parseFloat(win.style.width) || rect.width || 1;
  const cssH = parseFloat(win.style.height) || rect.height || 1;
  syncBackingStore(host, cssW, cssH);

  // Lift onto the screen host (before the taskbar) so paintScreenHost
  // drawElementImage's them as first-class children — required for clicks.
  if (_screenHost && _screenHost.contains(win)) {
    const taskbar = _screenHost.querySelector("cb-taskbar");
    if (taskbar) _screenHost.insertBefore(host, taskbar);
    else _screenHost.appendChild(host);
    host.appendChild(win);
  } else {
    parent.insertBefore(host, win);
    host.appendChild(win);
  }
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

/** Hide a window host from the desktop composite (genie in flight). */
export function setWindowHostSkipped(win: HTMLElement, skipped: boolean) {
  const host = windowHostOf(win);
  if (!host) return;
  host._cbSkipPaint = skipped;
  if (skipped) host.style.visibility = "hidden";
  else if (host.style.display !== "none") host.style.visibility = "";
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
type CaptureOpts = {
  rect?: CaptureRect;
  dpr?: number;
  /** When false, copy the host bitmap without requestPaint. Default true. */
  fresh?: boolean;
};

function hostLayoutRect(host: HostCanvas): CaptureRect {
  const w = parseFloat(host.style.width);
  const h = parseFloat(host.style.height);
  if (w > 0 && h > 0) {
    const left = parseFloat(host.style.left);
    const top = parseFloat(host.style.top);
    return {
      left: Number.isFinite(left) ? left : 0,
      top: Number.isFinite(top) ? top : 0,
      width: w,
      height: h,
    };
  }
  const r = host.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width || 1, height: r.height || 1 };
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
