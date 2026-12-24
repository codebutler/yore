import { requiredValue as checkedInvariant } from "../../required-value.ts";
import { itemAt } from "../../../std/array.ts";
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
// API in `sdk/platform/renderer/dom/window.ts` — when hosted, those properties live on the
// host canvas. Callers go through the platform window handle's frame
// reads/writes; we do not patch CSSOM.

import { Z_LAYERS } from "../../z-bands.ts";
import { desktopWorkArea, type DesktopRect } from "../../desktop-area.ts";
import { syncWindowDisplay } from "./window-display.ts";
import { syncHostedWindowFilter } from "./window-host-filter.ts";
import { WIN_HOST_CLASS, windowHandle } from "./window.ts";
import type { WindowHandle } from "./window.ts";
import type { WindowEffectsCompositor } from "./window-effects-compositor.ts";
import { stackingOrder } from "./stacking-order.ts";
import {
  occludedFlags,
  uncoveredParts,
  type OcclusionEntry,
  type OcclusionRect,
} from "../occlusion.ts";
import { installFrameClockDebug } from "../../browser-frame-clock-debug.ts";
import {
  clipHostedCanvasBlit,
  compositedOpacity,
  cssColorPaints,
  intersectBlitRect,
  overflowClientBlitRect,
  type BlitRect,
  type CanvasBlit,
  objectFitRect,
  snapBlitRect,
  snapshotHidePlan,
} from "../../hosted-canvas-clip.ts";

const SCREEN_HOST_CLASS = "yore-screen-host";
/** On a window kept in layout for a live consumer while off the desktop. The
 *  frame sheet (window-frame-renderer.ts) lets it outrank `display: none`. */
export const HOST_LIVE_CLASS = "yore-host-live";
const TASKBAR_HOST_CLASS = "yore-taskbar-host";

import { animationDuration } from "../animation-duration.ts";
import { presenceDuration, presenceSample, presenceTarget } from "../window-presence.ts";

type DrawElementCtx = CanvasRenderingContext2D & {
  drawElementImage(el: Element, x: number, y: number): DOMMatrix | undefined;
  drawElementImage(el: Element, x: number, y: number, w: number, h: number): DOMMatrix | undefined;
};

/** The html-in-canvas geometry API (Chromium ~156+). Only the no-options
 *  call is used: it registers the element for hit testing and leaves its
 *  canvas transform at identity, so the CSS transform drawChild writes stays
 *  the one source of the element's DOM position. */
type GeometryCanvas = HTMLCanvasElement & {
  updateElementGeometry?(el: Element): void;
};

type HostCanvas = HTMLCanvasElement & {
  _cbHostKind?: "screen" | "window" | "taskbar";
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
  _cbAlphaFrom?: number;
  _cbAlphaStart?: number;
  _cbAlphaDuration?: number;
  _cbAlphaTarget?: number;
  _cbGeomUnbind?: () => void;
  /**
   * Consumers showing this window somewhere other than the desktop — a taskbar
   * preview. While any exist a minimized window stays laid out and paintable
   * (it is still omitted from the screen composite), so its picture is live.
   */
  _cbLive?: number;
  /** Last `hostPresented` answer, to notice the hidden → presented edge. */
  _cbPresented?: boolean;
  /** Called after every successful host paint (live mirrors copy from it). */
  _cbPainted?: Set<() => void>;
  /** Bounded retries for a paint attempted before the first paint record. */
  _cbPaintRetry?: number;
  /** Completely hidden behind opaque windows (see `updateOcclusion`). */
  _cbOccluded?: boolean;
  /** Cached `hostOpaque` answer; dropped whenever the window repaints or its
   *  classes change, since either can add a hole or translucency. */
  _cbOpaque?: boolean;
  /** Bumped on every host paint — part of the occlusion signature. */
  _cbPaintGen?: number;
  /** Descendant canvases this host has hidden from its DOM snapshot (see
   *  `paintDescendantCanvases`); released when they leave the window or the
   *  host is torn down. */
  _cbSnapshotHidden?: Set<HTMLCanvasElement>;
  onpaint: ((ev?: Event) => void) | null;
  requestPaint?: () => void;
};

let _supported: boolean | null = null;
let _nestedSupported: boolean | null = null;
let _screenHost: HostCanvas | null = null;
const desktopPaintListeners = new Set<() => void>();

/** Observe a completed screen composite without retaining its canvas. */
export function onDesktopHostPainted(listener: () => void): () => void {
  desktopPaintListeners.add(listener);
  return () => desktopPaintListeners.delete(listener);
}

const CAPTURE_MIRROR_CLASS = "yore-desktop-capture-mirror";

// A static body-level leaf (the desktop vignette is one example) need not be
// cloned and rasterized for every unrelated window or canvas paint. Dynamic
// subtrees still take the live path below. Cache entries are full-screen
// bitmaps so compositing order and transparent edges remain identical.
let captureOverlayRevision = 0;
const captureLeafCache = new Map<
  HTMLElement,
  {
    readonly canvas: HTMLCanvasElement;
    readonly revision: number;
    readonly key: string;
  }
>();

function invalidateCaptureLeaves(): void {
  captureOverlayRevision++;
  captureLeafCache.clear();
}

function overlayCandidate(element: Element): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element !== _screenHost &&
    element !== _taskbarHost &&
    !element.classList.contains(CAPTURE_MIRROR_CLASS) &&
    !["STYLE", "SCRIPT", "LINK"].includes(element.tagName)
  );
}

function overlayAncestor(node: Node): HTMLElement | null {
  let current: Node | null = node;
  while (current && current.parentNode !== document.body)
    current = current instanceof ShadowRoot ? current.host : current.parentNode;
  return current instanceof Element && overlayCandidate(current) ? current : null;
}

/** Body-level menus, dialogs and tooltips paint above the nested screen host.
 * Observe them only while a complete-desktop consumer is subscribed. */
export function onDesktopCompositeChanged(listener: () => void): () => void {
  const offPaint = onDesktopHostPainted(listener);
  let queued = false;
  let subscribed = true;
  const notify = () => {
    if (queued || !subscribed) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (subscribed) listener();
    });
  };
  let canvasTick: ReturnType<typeof setTimeout> | null = null;
  const activeBodyCanvas = () => {
    for (const element of document.body.children) {
      if (!overlayCandidate(element)) continue;
      let active = false;
      const check = (canvas: HTMLCanvasElement) => {
        const style = getComputedStyle(canvas);
        const rect = canvas.getBoundingClientRect();
        active ||=
          rect.width > 0 &&
          rect.height > 0 &&
          rect.right > 0 &&
          rect.bottom > 0 &&
          rect.left < window.innerWidth &&
          rect.top < window.innerHeight &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) > 0;
      };
      if (element instanceof HTMLCanvasElement) check(element);
      eachDescendantCanvas(element, check);
      const hasActiveCanvas = () => active;
      if (hasActiveCanvas()) return true;
    }
    return false;
  };
  const scheduleCanvasTick = () => {
    if (canvasTick || !activeBodyCanvas()) return;
    canvasTick = setTimeout(() => {
      canvasTick = null;
      if (!activeBodyCanvas()) return;
      // Canvas bitmap writes have no DOM mutation. Keep active body-level
      // transition/guest stages live at a bounded rate while they are shown.
      notify();
      scheduleCanvasTick();
    }, 100);
  };
  const observedShadowRoots = new WeakSet<ShadowRoot>();
  const observeShadowRoots = (node: Node) => {
    if (node instanceof Element && node.shadowRoot) {
      const root = node.shadowRoot;
      if (!observedShadowRoots.has(root)) {
        observedShadowRoots.add(root);
        observer.observe(root, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
      }
      observeShadowRoots(root);
    }
    if (node instanceof Element || node instanceof ShadowRoot)
      for (const child of node.children) observeShadowRoots(child);
  };
  const observer = new MutationObserver((changes) => {
    let changed = false;
    for (const change of changes) {
      if (document.head.contains(change.target)) changed = true;
      if (change.type === "childList")
        for (const node of change.addedNodes) if (overlayAncestor(node)) observeShadowRoots(node);
      if (overlayAncestor(change.target)) {
        changed = true;
      }
      if (
        change.target === document.body &&
        change.type === "childList" &&
        [...change.addedNodes, ...change.removedNodes].some(
          (node) => node instanceof Element && overlayCandidate(node),
        )
      ) {
        changed = true;
      }
      if (change.target === document.body && change.type === "attributes") changed = true;
    }
    if (changed) {
      invalidateCaptureLeaves();
      notify();
      scheduleCanvasTick();
    }
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  observer.observe(document.head, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  for (const child of document.body.children)
    if (overlayCandidate(child)) observeShadowRoots(child);
  const onScroll = (event: Event) => {
    if (event.target instanceof Node && overlayAncestor(event.target)) {
      invalidateCaptureLeaves();
      notify();
    }
  };
  const onValue = (event: Event) => {
    if (event.target instanceof Node && overlayAncestor(event.target)) {
      invalidateCaptureLeaves();
      notify();
    }
  };
  document.addEventListener("scroll", onScroll, true);
  document.addEventListener("input", onValue, true);
  document.addEventListener("change", onValue, true);
  scheduleCanvasTick();
  return () => {
    subscribed = false;
    offPaint();
    observer.disconnect();
    invalidateCaptureLeaves();
    if (canvasTick) clearTimeout(canvasTick);
    document.removeEventListener("scroll", onScroll, true);
    document.removeEventListener("input", onValue, true);
    document.removeEventListener("change", onValue, true);
  };
}
let _taskbarHost: HostCanvas | null = null;
let _taskbarDock: { edge: "top" | "bottom" | "left" | "right"; thickness: number } | null = null;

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
  if (dbgLevel() >= 1) console.log("[compositor]", ...args);
}
function dbg2(...args: unknown[]) {
  if (dbgLevel() >= 2) console.log("[compositor]", ...args);
}
function dbg3(...args: unknown[]) {
  if (dbgLevel() >= 3) console.log("[compositor]", ...args);
}
/**
 * `localStorage["yore.canvas.shadow"] = "0"` turns off the composite-drawn
 * window shadow. A kill switch AND a bisect tool: the shadow is the one thing
 * the composite paints that CSS didn't, so if a rendering oddity disappears
 * with this off, it's this code. Set
 * `localStorage["yore.canvas.shadowDebug"] = "1"` and reload to log changes to
 * each hosted window's parsed shadow list.
 */
let _shadowOn: boolean | null = null;
let _shadowDebug: boolean | null = null;
const _shadowDebugLists = new WeakMap<HTMLElement, string>();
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
function shadowDebugEnabled() {
  if (_shadowDebug === null) {
    try {
      _shadowDebug = localStorage.getItem("yore.canvas.shadowDebug") === "1";
    } catch {
      _shadowDebug = false;
    }
  }
  return _shadowDebug;
}

function logShadowChange(win: HTMLElement, shadows: readonly ParsedShadow[]) {
  if (!shadowDebugEnabled()) return;
  const previous = _shadowDebugLists.get(win);
  if (!shadows.length && previous === undefined) return;
  const current = JSON.stringify(shadows);
  if (current === previous) return;
  _shadowDebugLists.set(win, current);
  console.log("[canvas-shadow]", winId(win), shadows);
}

function winId(win: HTMLElement | undefined) {
  return win ? win.getAttribute("app") || win.getAttribute("name") || win.tagName : "(none)";
}

/**
 * A paint failure that clears by itself: the element has not been through a
 * rendering update since it entered its host, so it has no paint record yet.
 */
const TRANSIENT_PAINT_FAILURE = /no cached paint record/i;

let _paintFaultReported = false;

/** What a transient failure has been logged for: every frame tries it again. */
const _unpaintedLogged = new WeakSet<Element>();

/**
 * Report a paint of `el` that threw. A transient failure only warns, once. Any other
 * failure means the compositor cannot draw the desktop, so it is reported as
 * an uncaught error (once — the next frame would fail the same way), which
 * reaches the crash screen. A console warning alone left Chrome 158 users a
 * blank desktop with no sign anything was wrong.
 */
function hostPaintFailed(kind: string, el: Element, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  if (TRANSIENT_PAINT_FAILURE.test(message)) {
    if (_unpaintedLogged.has(el)) return;
    _unpaintedLogged.add(el);
    console.warn(`[compositor] ${kind} host paint failed:`, el.id || el.className, message);
    return;
  }
  if (_paintFaultReported) return;
  _paintFaultReported = true;
  reportError(new Error(`Compositor ${kind} host paint failed: ${message}`, { cause: err }));
}

/**
 * Make a canvas an html-in-canvas host. Chromium up to ~157 reads
 * `layoutsubtree`; Chrome 158 renamed it to `content="drawable"` and throws
 * "DrawElementImage requires the canvas to have the content=drawable
 * attribute" without it, so the whole desktop painted nothing. Both are set
 * so either build composites.
 */
function markDrawableHost(canvas: HTMLCanvasElement) {
  canvas.setAttribute("layoutsubtree", "");
  canvas.setAttribute("content", "drawable");
}

/**
 * Chrome 158 also requires every element passed to `drawElementImage` to
 * carry `drawable` ("Descendants passed to DrawElementImage must have the
 * 'drawable' attribute"). Older builds ignore it. Compare-before-write: a
 * repeated attribute write queues a mutation the hosts answer with a paint.
 */
function markDrawable(el: Element) {
  if (!el.hasAttribute("drawable")) el.setAttribute("drawable", "");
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
  markDrawableHost(outer);
  outer.width = 2;
  outer.height = 2;
  outer.style.cssText =
    "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none;z-index:-1";
  const inner = document.createElement("canvas");
  markDrawableHost(inner);
  markDrawable(inner);
  inner.width = 1;
  inner.height = 1;
  const d = document.createElement("div");
  d.style.cssText = "width:1px;height:1px";
  markDrawable(d);
  inner.appendChild(d);
  outer.appendChild(inner);
  document.body.appendChild(outer);
  try {
    (inner.getContext("2d") as DrawElementCtx).drawElementImage(d, 0, 0);
    _nestedSupported = true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // A detached probe has never been through a rendering update, so a
    // working API answers "no cached paint record" here. Anything else —
    // "Nested canvases are not supported" (Chrome 149), a renamed attribute
    // (Chrome 158's content=drawable) — means the hosts cannot paint, and
    // the desktop must stay on plain DOM rather than turn on hosts that
    // composite nothing. (Before this, any message but the nested one counted
    // as supported, and Chrome 158 showed a blank desktop with no error.)
    _nestedSupported = TRANSIENT_PAINT_FAILURE.test(msg);
    if (!_nestedSupported) console.warn("[compositor] html-in-canvas hosts disabled:", msg);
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

/** The window host a node lives in, crossing shadow roots. */
function hostOfDescendant(node: Node): HostCanvas | null {
  let current: Node | null = node;
  while (current) {
    const win =
      current instanceof HTMLElement
        ? current.classList.contains("yore-window")
          ? current
          : current.closest(".yore-window")
        : null;
    const host = windowHostOf(win instanceof HTMLElement ? win : null);
    if (host) return host;
    current =
      current.parentNode instanceof ShadowRoot ? current.parentNode.host : current.parentNode;
  }
  return null;
}

/** The window is part of the desktop picture (not minimized / other desktop). */
function hostOnDesktop(host: HostCanvas): boolean {
  const win = host._cbHostChild;
  if (!win || win.hidden) return false;
  return !win.classList.contains("minimized") && !win.classList.contains("yore-ws-hidden");
}

/**
 * Somebody is showing this window's picture: the desktop, or a live consumer
 * (`retainWindowLive`). This is the compositor's one answer to "is it worth
 * painting", and what frame callbacks for worker surfaces follow — the
 * Wayland rule that a surface nobody shows hears nothing and so draws nothing.
 */
function hostPresented(host: HostCanvas): boolean {
  const win = host._cbHostChild;
  if (!win || win.hidden) return false;
  return (host._cbLive ?? 0) > 0 || hostSeenOnDesktop(host);
}

/** On the desktop AND not completely hidden behind an opaque window. */
function hostSeenOnDesktop(host: HostCanvas): boolean {
  return hostOnDesktop(host) && host._cbOccluded !== true;
}

/** How a window is being shown: on the desktop, only to a live consumer (a
 *  taskbar preview), or to nobody. */
export type HostPresentation = "desktop" | "live" | "none";

export function hostedDescendantPresentation(node: EventTarget | null): HostPresentation {
  if (!hostsEnabled() || !node || !(node instanceof Node)) return "desktop";
  const host = hostOfDescendant(node);
  if (!host) return "desktop";
  if (hostSeenOnDesktop(host) && !host._cbHostChild?.hidden) return "desktop";
  return hostPresented(host) ? "live" : "none";
}

/** Dispatched on every descendant canvas when its window becomes presented
 *  again, so a worker surface owed a frame callback can be woken. */
export const HOST_PRESENTED_EVENT = "yore-host-presented";

/** Ask the nearest window host (and the desktop) to resample after a
 * descendant canvas bitmap changed. `drawElementImage` does not notice 2d
 * canvas writes or OffscreenCanvas blits on its own, so Disk Usage's
 * sunburst stayed blank under permanent hosts.
 *
 * Damage goes only to whoever shows the window: a minimized window repaints
 * its host for a live consumer and never the desktop, which does not draw it
 * (measured before this rule: a minimized Teapot forced 60 full-desktop
 * composites a second). */
export function invalidateHostedDescendant(node: EventTarget | null): void {
  if (!hostsEnabled() || !node || !(node instanceof Node)) return;
  const host = hostOfDescendant(node);
  dbg2("descendant commit", host ? winId(host._cbHostChild) : "desktop");
  if (!host) {
    if (_screenHost) requestHostPaint(_screenHost);
    return;
  }
  if (hostPresented(host)) requestHostPaint(host);
  if (hostSeenOnDesktop(host) && _screenHost && _screenHost !== host) {
    requestHostPaint(_screenHost);
  }
}

/**
 * Keep a window's picture live for a consumer other than the desktop (a
 * taskbar preview). A minimized window returns to layout — still omitted from
 * the screen composite, inert, and not hit-testable — and repaints on its own
 * damage. Returns the release; at zero consumers it drops out of layout again,
 * so an idle minimized window costs nothing.
 */
export function retainWindowLive(win: HTMLElement): () => void {
  const host = windowHostOf(win);
  if (!host) return () => {};
  host._cbLive = (host._cbLive ?? 0) + 1;
  syncWindowHostVisibility(host);
  // One frame later on purpose: a window that just re-entered layout has no
  // paint record until a rendering update has run. Painting sooner throws
  // "No cached paint record" AFTER the host was reset, wiping the warm bitmap
  // a preview shows first. paintWindowHost's bounded retry is only a backstop.
  requestAnimationFrame(() => {
    if ((host._cbLive ?? 0) > 0 && host.isConnected) requestHostPaint(host);
  });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    host._cbLive = Math.max(0, (host._cbLive ?? 1) - 1);
    if (host.isConnected) syncWindowHostVisibility(host);
  };
}

/** A window's size in CSS pixels, valid while it is out of layout too. */
export function windowHostSize(win: HTMLElement): { width: number; height: number } | null {
  const host = windowHostOf(win);
  if (!host) return null;
  const rect = hostLayoutRect(host);
  return { width: rect.width, height: rect.height };
}

/** The window host's current bitmap, for a renderer-owned live mirror. */
export function windowHostBitmap(win: HTMLElement): HTMLCanvasElement | null {
  const host = windowHostOf(win);
  return host && host.width > 0 && host.height > 0 ? host : null;
}

/** Run `fn` after each successful paint of this window's host. */
export function onWindowHostPainted(win: HTMLElement, fn: () => void): () => void {
  const host = windowHostOf(win);
  if (!host) return () => {};
  (host._cbPainted ??= new Set()).add(fn);
  return () => host._cbPainted?.delete(fn);
}

const nextFrame = () =>
  new Promise<void>((r) =>
    requestAnimationFrame(() => {
      r();
    }),
  );

function dprNow() {
  return window.devicePixelRatio || 1;
}

/** `DOMMatrix.toString()` / CSSOM serialization of the identity transform. */
const IDENTITY_TRANSFORM = "matrix(1, 0, 0, 1, 0, 0)";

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
  // A leftover hit-test translate empties a DOM child's layout box on the
  // next rasterize. Nested canvas hosts keep pixels on the backing store —
  // clearing their transform drops the cached paint record and the parent
  // composites wallpaper in their place.
  //
  // Every style write below is compare-before-write. A window child sits at
  // (0,0) in its host, so its matrix is always the identity: toggling it
  // none → identity on every paint queued a `style` mutation, the host's
  // visibility observer (bindWindowGeometry) answered with requestPaint,
  // and every hosted window plus the screen repainted every frame forever
  // (measured: 126 host paints in 126 frames with one idle Filer window).
  if (el instanceof HTMLElement && !(el instanceof HTMLCanvasElement)) {
    const current = el.style.transform;
    if (current && current !== "none" && current !== IDENTITY_TRANSFORM)
      el.style.transform = "none";
  }
  markDrawable(el);
  const t = ctx.drawElementImage(el, x * dpr, y * dpr);
  // Nested layoutsubtree canvases keep their picture on the 2D backing
  // store. drawElementImage still supplies the hit-test matrix, but in
  // current Chromium it does not copy those pixels — without this blit
  // the screen composite is wallpaper where windows and the taskbar host
  // should be (measured: drawElementImage succeeds, getImageData is still
  // the previous child).
  // An invisible draw (an interactive skip — see paintScreenHost) only wants
  // the hit-test matrix: skip the full-window blit.
  if (el instanceof HTMLCanvasElement && el.width && el.height && ctx.globalAlpha > 0)
    ctx.drawImage(el, x * dpr, y * dpr);
  dbg3("drawChild", el.tagName, winId(el as HTMLElement), String(t));
  if (t && el instanceof HTMLElement) {
    // drawElementImage's matrix is authored for transform-origin (0,0).
    // The CSS default (50% 50%) reinterprets the same matrix around the
    // center and desyncs hit-testing / getBoundingClientRect from the
    // painted pixels — visible as a jump when genie/morph overlays hand
    // off to the live host.
    if (el.style.transformOrigin !== "0px 0px") el.style.transformOrigin = "0 0";
    const next = t.toString();
    if (el.style.transform !== next) el.style.transform = next;
  }
  // Newer Chromium (Canary 156) no longer hit-tests a canvas child just
  // because it is laid out: a child is hit-testable only once
  // `updateElementGeometry` has been called for it, and the draw's automatic
  // update does not register it. Without this every click landed on the host
  // canvas itself — the whole desktop took every click and no window,
  // taskbar button, or menu could be reached. Each call also moves the child
  // to the top of the canvas's hit-test order, so calling it in draw order
  // keeps hit order in step with paint order. Older builds lack the method
  // and hit-test children by layout.
  (ctx.canvas as GeometryCanvas).updateElementGeometry?.(el);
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
  if (canvas === _screenHost) _screenPaintRequested = true;
  canvas.requestPaint?.();
}

/** Someone asked for a desktop composite since the last one ran. */
let _screenPaintRequested = false;

/**
 * The browser also fires the screen's `paint` whenever a child canvas
 * changes, and names the children in `changedElements`. A window kept live
 * for a taskbar preview is a laid-out child that the composite does not draw,
 * so its every repaint would otherwise recomposite the whole desktop for
 * nothing (measured: 60 full composites a second while previewing a minimized
 * Teapot). Skip exactly that case: nobody asked, and every changed child is
 * an off-desktop window host.
 */
function screenPaintIsOffDesktopOnly(ev: Event | undefined): boolean {
  if (_screenPaintRequested) return false;
  const changed = (ev as (Event & { changedElements?: Iterable<Element> }) | undefined)
    ?.changedElements;
  if (!changed) return false;
  let any = false;
  for (const el of changed) {
    any = true;
    if (!(el instanceof HTMLCanvasElement) || !el.classList.contains(WIN_HOST_CLASS)) return false;
    // Off-desktop only. An OCCLUDED host must still composite: occlusion is
    // re-evaluated inside the composite, so skipping it when a hidden window
    // moves out from under its cover would leave it parked forever.
    if (hostOnDesktop(el as HostCanvas)) return false;
  }
  return any;
}

/**
 * Mirror a window's current layout visibility onto its host canvas.
 *
 * Host `display` is what `paintScreenHost` consults. Window classes
 * (`.yore-ws-hidden`, `.minimized`) update in the same turn as a cube
 * face capture; the MutationObserver that normally copies them onto the
 * host has not run yet. Callers that need the composite to match the
 * selected desktop must flush this before painting.
 */
function syncWindowHostVisibility(host: HostCanvas) {
  const win = host._cbHostChild;
  if (!win) return;
  host._cbOpaque = undefined;
  const minimized = win.classList.contains("minimized");
  // A live consumer keeps a minimized window laid out. Publish the marker
  // before projecting its inline display and reading the resulting box.
  const live = (host._cbLive ?? 0) > 0 && !win.hidden && !hostOnDesktop(host);
  // Compare before write: this runs inside the observer watching `class`, and
  // a no-op toggle may still queue a mutation record — the paint → mutation
  // → paint loop PR #978 removed.
  if (win.classList.contains(HOST_LIVE_CLASS) !== live) {
    win.classList.toggle(HOST_LIVE_CLASS, live);
  }
  const display = syncWindowDisplay(win);
  dbg2(
    "syncVisibility",
    winId(win),
    JSON.stringify({
      minimized,
      display,
      alpha: targetAlpha(win),
      skip: !!host._cbSkipPaint,
    }),
  );
  if (live && display !== "none") {
    // In layout so it can rasterize, but not on the desktop: the screen
    // composite skips it by window class, and nothing can hit it.
    host.style.display = "block";
    host.style.visibility = "";
    host.style.pointerEvents = "none";
    void host.offsetWidth;
    void win.offsetWidth;
    notePresented(host);
    return;
  }
  if (minimized || display === "none" || win.hidden) {
    host.style.display = "none";
    host.style.visibility = "";
    host.style.pointerEvents = "none";
    notePresented(host);
    return;
  }
  if (host._cbSkipPaint) {
    host.style.display = "block";
    host.style.pointerEvents = host._cbSkipInteractive ? "auto" : "none";
  } else {
    host.style.display = "block";
    host.style.visibility = "";
    host.style.pointerEvents = "auto";
  }
  // display:none → block has no box until layout. Face capture waits
  // one frame after this; incoming windows still need a real box so
  // the following onpaint can rasterize them. Reveal (skip + hide:false)
  // hits the same hole: a just-unminimized host is still display:none
  // until this observer runs, and screenRect() is 0×0 without the reflow.
  void host.offsetWidth;
  void host._cbHostChild?.offsetWidth;
  notePresented(host);
}

/** Wake descendant canvases on the hidden → presented edge. */
function notePresented(host: HostCanvas) {
  const presented = hostPresented(host);
  const was = host._cbPresented === true;
  host._cbPresented = presented;
  if (!presented || was || !host._cbHostChild) return;
  // While nobody was looking the host skipped its paints, so its bitmap may be
  // stale — a still window would otherwise show old content until its next
  // own damage.
  requestHostPaint(host);
  eachDescendantCanvas(host._cbHostChild, (canvas) =>
    canvas.dispatchEvent(new Event(HOST_PRESENTED_EVENT)),
  );
}

/**
 * Every pixel of the window's frame rect is drawn fully opaque. Derived, never
 * measured (no pixel readback at runtime), and conservative — measured on real
 * windows before writing this: an active Filer/Calc/Text bitmap is alpha 255
 * throughout; every INACTIVE window composites at 0.92 and bakes alpha into
 * its bitmap; Terminal, Brush and Clock can have holes where their canvases
 * sit: `paintDescendantCanvases` draws each canvas with its own alpha, and
 * the first frame after a canvas appears clears its box. So: full composite
 * alpha, an opaque solid background,
 * square corners, no filter beyond `opacity(1)`, no mask/clip/transform, and no
 * descendant canvas at all.
 */
function hostOpaque(host: HostCanvas, alpha: number): boolean {
  if (alpha !== 1) return false;
  if (host._cbOpaque !== undefined) return host._cbOpaque;
  const win = host._cbHostChild;
  let opaque = false;
  if (win) {
    const cs = getComputedStyle(win);
    const color = cs.backgroundColor;
    const solid = color.startsWith("rgb(") || /^rgba\([^)]*,\s*1\)$/.test(color);
    const square = cs.borderRadius.split(" ").every((r) => parseFloat(r) === 0);
    // Hosted windows carry `filter: opacity(…)` (their presence alpha); only the
    // settled `opacity(1)` is harmless. Blur, drop-shadow or a partial opacity
    // all change coverage.
    const unfiltered = !cs.filter || cs.filter === "none" || cs.filter === "opacity(1)";
    const plain =
      unfiltered &&
      (cs.maskImage === "none" || !cs.maskImage) &&
      (cs.clipPath === "none" || !cs.clipPath) &&
      (cs.transform === "none" || cs.transform === IDENTITY_TRANSFORM);
    // Each canvas is drawn with its own alpha (and its box is cleared for the
    // frame it first appears), so it counts as a hole unless it has promised to
    // be opaque. Conservative: opaque DOM beneath a transparent canvas would
    // cover it, but that is not proven here.
    let holes = 0;
    if (solid && square && plain) {
      eachDescendantCanvas(win, (canvas) => {
        if (!_declaredOpaque.has(canvas)) holes++;
      });
    }
    opaque = solid && square && plain && holes === 0;
  }
  host._cbOpaque = opaque;
  return opaque;
}

/** Canvases whose owner promised fully opaque pixels (`Canvas.opaque()`). */
const _declaredOpaque = new WeakSet<HTMLCanvasElement>();

export function setCanvasDeclaredOpaque(canvas: HTMLCanvasElement, opaque: boolean): void {
  if (_declaredOpaque.has(canvas) === opaque) return;
  if (opaque) _declaredOpaque.add(canvas);
  else _declaredOpaque.delete(canvas);
  const host = hostOfDescendant(canvas);
  if (host) host._cbOpaque = undefined;
  _occlusionSignature = "";
  if (_screenHost) requestHostPaint(_screenHost);
}

let _occlusionSignature = "";

/**
 * Decide which drawn windows nobody can see, from what the composite just
 * drew. Runs inside the screen composite because every change that can cover
 * or uncover a window already causes one: a drag, a raise, a focus change (and
 * the fade it starts), minimize, close. Skipped when nothing in the signature
 * moved, so a Teapot committing 60 times a second pays for string building only.
 */
function updateOcclusion(drawn: readonly { host: HostCanvas; alpha: number }[]) {
  const rects = drawn.map(({ host }) => hostLayoutRect(host));
  const signature = drawn
    .map(({ host, alpha }, i) => {
      const r = itemAt(rects, i);
      return `${host.style.zIndex}:${String(r?.left)},${String(r?.top)},${String(r?.width)},${String(r?.height)}:${String(alpha)}:${String(host._cbPaintGen ?? 0)}`;
    })
    .join("|");
  if (signature === _occlusionSignature) return;
  _occlusionSignature = signature;
  const entries: OcclusionEntry[] = drawn.map(({ host, alpha }, i) => ({
    rect: rects[i] ?? { left: 0, top: 0, width: 0, height: 0 },
    opaque: hostOpaque(host, alpha),
  }));
  const flags = occludedFlags(entries);
  const seen = new Set<HostCanvas>();
  drawn.forEach(({ host }, i) => {
    seen.add(host);
    setOccluded(host, flags.at(i) === true);
  });
  // A window the composite did not draw (mid-effect, fading out) is never
  // called occluded: fail toward presented.
  eachWindowHost((host) => {
    if (!seen.has(host)) setOccluded(host, false);
  });
}

function setOccluded(host: HostCanvas, occluded: boolean) {
  if ((host._cbOccluded === true) === occluded) return;
  host._cbOccluded = occluded;
  dbg("occluded", winId(host._cbHostChild), occluded);
  notePresented(host);
}

function eachWindowHost(fn: (host: HostCanvas) => void) {
  const root = _screenHost ?? document;
  for (const el of root.querySelectorAll(`.${WIN_HOST_CLASS}`)) {
    fn(el as HostCanvas);
  }
}

/** Apply window-host display from the current window classes immediately. */
function flushWindowHostVisibility() {
  eachWindowHost(syncWindowHostVisibility);
}

/**
 * `backing` sizes the host's backing store just before it draws (the
 * taskbar host, whose size follows the viewport — see paintScreenHost for
 * why that must not happen in a resize handler). It is applied only when the
 * paint goes ahead, so a frozen or hidden host keeps its bitmap.
 */
function paintWindowHost(host: HostCanvas, backing?: { width: number; height: number } | null) {
  const win = host._cbHostChild;
  // drawElementImage only accepts immediate children of this canvas. A
  // `win.remove()` that forgot to drop the host leaves an orphaned canvas
  // whose onpaint still fires — bail before the API throws.
  if (!win) return;
  if (win.parentElement !== host || !win.isConnected) return;
  dbg2("paintWindowHost", winId(win), "opacity:", getComputedStyle(win).opacity);
  // `_cbSkipPaint` omits the host from the screen composite. The host is
  // still a `<canvas>`, so it CSS-paints its own bitmap unless we hide
  // the canvas element. A visibility:hidden HOST blanks drawElementImage
  // of a hidden tree; a visibility:visible WINDOW child is still
  // rasterizable (CSS: visible descendants of a hidden box paint).
  if (host._cbFreezeBitmap) return;
  if (host.style.display === "none") return;
  if (host.style.visibility === "hidden" && win.style.visibility !== "visible") return;
  if (win.style.visibility === "hidden" || !hostPresented(host)) return;
  const ctx = host.getContext("2d") as DrawElementCtx | null;
  if (!ctx) return;
  if (backing) syncBackingStore(host, backing.width, backing.height);
  // Identity context — any scaling lives in drawChild's coordinates.
  ctx.reset();
  try {
    drawChild(ctx, win, 0, 0);
    // The snapshot cannot draw a descendant <canvas> correctly; draw each one
    // ourselves over the DOM beneath it (see paintDescendantCanvases).
    paintDescendantCanvases(ctx, host, win);
    host._cbPaintRetry = 0;
    host._cbOpaque = undefined;
    host._cbPaintGen = (host._cbPaintGen ?? 0) + 1;
    if (host._cbPainted) for (const fn of host._cbPainted) fn();
  } catch (err) {
    const message = (err as Error).message;
    // A live off-desktop window that re-entered layout this frame has no
    // paint record yet. Ask again after the next rendering update; bounded so
    // a window that never paints cannot spin. On-desktop hosts keep the
    // original behaviour below (warn, no retry).
    if (
      !hostOnDesktop(host) &&
      TRANSIENT_PAINT_FAILURE.test(message) &&
      (host._cbPaintRetry ?? 0) < 3
    ) {
      host._cbPaintRetry = (host._cbPaintRetry ?? 0) + 1;
      requestAnimationFrame(() => {
        requestHostPaint(host);
      });
      return;
    }
    hostPaintFailed(host._cbHostKind ?? "window", win, err);
  }
}

function eachDescendantCanvas(root: ParentNode, visit: (canvas: HTMLCanvasElement) => void) {
  if (root instanceof Element && root.shadowRoot) eachDescendantCanvas(root.shadowRoot, visit);
  for (const child of root.children) {
    if (child instanceof HTMLCanvasElement) visit(child);
    eachDescendantCanvas(child, visit);
  }
}

function parentOrHost(el: Element, stop: Element): Element | null {
  if (el === stop) return null;
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/** Viewport CSS box of an overflow clip: the padding edge minus classic
 *  scrollbars (`clientLeft`/`clientTop` + `clientWidth`/`clientHeight`, so a
 *  left-side RTL scrollbar is outside the punch). `overflow: visible` is a
 *  no-op; axes clip independently so a single-axis scrollport still constrains. */
function overflowClientRect(el: Element): BlitRect | null {
  const cs = getComputedStyle(el);
  const clipX = cs.overflowX !== "visible";
  const clipY = cs.overflowY !== "visible";
  if (!clipX && !clipY) return null;
  const box = el.getBoundingClientRect();
  const host = el as HTMLElement;
  return overflowClientBlitRect(
    { x: box.left, y: box.top, w: box.width, h: box.height },
    host.offsetWidth,
    host.offsetHeight,
    host.clientLeft,
    host.clientTop,
    el.clientWidth,
    el.clientHeight,
    clipX,
    clipY,
  );
}

function canvasOverflowClip(canvas: HTMLElement, root: HTMLElement): BlitRect | null {
  const box = canvas.getBoundingClientRect();
  let visible: BlitRect | null = { x: box.left, y: box.top, w: box.width, h: box.height };
  let node: Element | null = canvas;
  while ((node = parentOrHost(node, root))) {
    const clip = overflowClientRect(node);
    if (clip) {
      visible = intersectBlitRect(visible, clip);
      if (!visible) return null;
    }
    if (node === root) break;
  }
  return visible;
}

/**
 * The inline style that removes a canvas from its window's DOM snapshot while
 * leaving layout, hit-testing, computed opacity and the canvas's own bitmap
 * untouched. Owned by the compositor: set only on canvases inside a hosted
 * window, removed when they leave it or the host goes away, so nothing changes
 * when hosts are off.
 */
const SNAPSHOT_HIDE_MASK = "linear-gradient(transparent, transparent)";
/** The canvas's own inline `mask-image` before we replaced it. */
const _maskBefore = new WeakMap<HTMLCanvasElement, string>();

/** Returns whether the mask was applied now (false: already masked, e.g. a
 *  canvas that moved in from another host, which the paint record omits). */
function hideFromSnapshot(canvas: HTMLCanvasElement): boolean {
  if (canvas.style.maskImage === SNAPSHOT_HIDE_MASK) return false;
  _maskBefore.set(canvas, canvas.style.maskImage);
  canvas.style.maskImage = SNAPSHOT_HIDE_MASK;
  return true;
}

function showInSnapshot(canvas: HTMLCanvasElement) {
  if (canvas.style.maskImage !== SNAPSHOT_HIDE_MASK) return;
  canvas.style.maskImage = _maskBefore.get(canvas) ?? "";
  _maskBefore.delete(canvas);
}

/** Unmask a canvas this host hid, unless it has moved into another hosted
 *  window: that host owns the mask now and would never re-hide it. */
function releaseHiddenCanvas(host: HostCanvas, canvas: HTMLCanvasElement) {
  const other = canvas.isConnected ? hostOfDescendant(canvas) : null;
  if (!other || other === host) showInSnapshot(canvas);
}

function releaseSnapshotHidden(host: HostCanvas) {
  if (!host._cbSnapshotHidden) return;
  for (const canvas of host._cbSnapshotHidden) releaseHiddenCanvas(host, canvas);
  host._cbSnapshotHidden = undefined;
}

/** The canvas's alpha as the DOM would have composited it: its own computed
 *  opacity times each ancestor's below the window root (the root's opacity
 *  is the host alpha, applied by the screen composite). */
function canvasCompositeAlpha(canvas: HTMLElement, root: HTMLElement): number {
  const opacities: number[] = [];
  for (let node: Element | null = canvas; node && node !== root; node = parentOrHost(node, root)) {
    opacities.push(parseFloat(getComputedStyle(node).opacity));
  }
  return compositedOpacity(opacities);
}

/**
 * Draw every descendant canvas of a hosted window over the window's DOM
 * snapshot, in DOM order, with its composited alpha.
 *
 * Chrome 153's drawElementImage does not draw a descendant canvas at its CSS
 * box: it paints the bitmap at one bitmap pixel per device pixel, from the
 * origin of the canvas's paint layer, clipped to the box
 * (docs/repros/html-canvas-descendant-geometry.html). Only a canvas whose
 * backing is exactly box x dpr AND sits at its layer origin comes out right.
 * So the compositor hides every descendant canvas from the snapshot with an
 * inline mask and draws the bitmap itself (source-over). Nothing is cleared:
 * DOM beneath a canvas survives and shows through its transparent pixels.
 *
 * Known limitation: the blit lands on top of the whole snapshot, so DOM that
 * CSS stacks ABOVE a canvas is covered wherever that canvas has non-transparent
 * pixels (docs/repros/html-canvas-interleaved.html). Ancestor transforms,
 * filters, masks, clip-paths and rounded clips are not applied to the blit
 * either; overflow clips are. Delete this pass once the geometry repro draws
 * every row at its box.
 */
function paintDescendantCanvases(ctx: DrawElementCtx, host: HostCanvas, root: HTMLElement) {
  const canvases: HTMLCanvasElement[] = [];
  eachDescendantCanvas(root, (canvas) => canvases.push(canvas));
  const hidden = host._cbSnapshotHidden ?? new Set<HTMLCanvasElement>();
  const plan = snapshotHidePlan(hidden, canvases);
  for (const canvas of plan.release) {
    hidden.delete(canvas);
    releaseHiddenCanvas(host, canvas);
  }
  // A canvas masked during THIS paint is still in the paint record Chromium
  // captured before onpaint, mis-drawn. Clear its box for this one frame; the
  // style change makes Chromium record and paint the host once more (measured:
  // exactly one follow-up paint, none while idle). A canvas that arrived
  // already masked is absent from the record, so the DOM under it is kept.
  const fresh = new Set<HTMLCanvasElement>();
  for (const canvas of plan.hide) {
    if (hideFromSnapshot(canvas)) fresh.add(canvas);
    hidden.add(canvas);
  }
  host._cbSnapshotHidden = hidden.size ? hidden : undefined;

  const dpr = dprNow();
  const origin = host.getBoundingClientRect();
  // getBoundingClientRect is the unclipped border box. An overflow:auto
  // ancestor (Brush's paper wrap) must constrain the blit or the paper paints
  // over that wrap's scrollbars and every sibling below it (palette,
  // statusbar). Clip to each overflow client box, then to the host.
  const hostClip: BlitRect = { x: 0, y: 0, w: host.width, h: host.height };
  const blits: Array<{
    canvas: HTMLCanvasElement;
    alpha: number;
    smooth: boolean;
    bg: string | null;
    box: CanvasBlit;
    image: CanvasBlit | null;
  }> = [];
  for (const canvas of canvases) {
    if (!canvas.width || !canvas.height) continue;
    const cs = getComputedStyle(canvas);
    if (cs.visibility !== "visible") continue;
    const box = canvas.getBoundingClientRect();
    const dest = snapBlitRect({
      x: (box.left - origin.left) * dpr,
      y: (box.top - origin.top) * dpr,
      w: box.width * dpr,
      h: box.height * dpr,
    });
    if (!(dest.w > 0) || !(dest.h > 0)) continue;
    const overflow = canvasOverflowClip(canvas, root);
    if (!overflow) continue;
    // Snapped like `dest`: the overflow walk starts from the canvas's own
    // unsnapped box, and intersecting with that would undo the dest snap.
    const overflowHost = snapBlitRect({
      x: (overflow.x - origin.left) * dpr,
      y: (overflow.y - origin.top) * dpr,
      w: overflow.w * dpr,
      h: overflow.h * dpr,
    });
    const clips = [overflowHost, hostClip];
    // The box is where the canvas's background and mask sit; object-fit
    // places the bitmap inside it (Remote Desktop's letterboxed viewer).
    const boxBlit = clipHostedCanvasBlit(dest, clips, canvas.width, canvas.height);
    if (!boxBlit) continue;
    const image = snapBlitRect(objectFitRect(dest, canvas.width, canvas.height, cs.objectFit, dpr));
    const blit = clipHostedCanvasBlit(image, [dest, ...clips], canvas.width, canvas.height);
    if (fresh.has(canvas)) ctx.clearRect(boxBlit.dx, boxBlit.dy, boxBlit.dw, boxBlit.dh);
    const alpha = canvasCompositeAlpha(canvas, root);
    if (!(alpha > 0)) continue;
    const smooth = cs.imageRendering !== "pixelated" && cs.imageRendering !== "crisp-edges";
    // The snapshot mask hides the canvas element's own CSS background along
    // with its bitmap (Amp's viz tints its canvas `accent(0.05)`), so paint it
    // back under the bitmap, as CSS would.
    const bg = cssColorPaints(cs.backgroundColor) ? cs.backgroundColor : null;
    blits.push({ canvas, alpha, smooth, bg, box: boxBlit, image: blit });
  }
  for (const b of blits) {
    ctx.save();
    ctx.globalAlpha = b.alpha;
    ctx.imageSmoothingEnabled = b.smooth;
    if (b.bg) {
      ctx.fillStyle = b.bg;
      ctx.fillRect(b.box.dx, b.box.dy, b.box.dw, b.box.dh);
    }
    const i = b.image;
    if (i) ctx.drawImage(b.canvas, i.sx, i.sy, i.sw, i.sh, i.dx, i.dy, i.dw, i.dh);
    ctx.restore();
  }
}

/**
 * How opaque this window WANTS to be, 0…1.
 *
 * Under hosts the window element itself stays at `opacity: 1` and the frame
 * publishes its presence alpha (window-presence.ts) in
 * `--yore-presence-alpha`. A dialog sheet pins `--yore-win-alpha` while its
 * genie draws the arrival; the pin wins. A window with neither is opaque.
 */
function targetAlpha(win: HTMLElement) {
  const style = win.style;
  for (const name of ["--yore-win-alpha", "--yore-presence-alpha"]) {
    const v = style.getPropertyValue(name).trim();
    const n = v === "" ? Number.NaN : parseFloat(v);
    if (Number.isFinite(n)) return Math.min(1, Math.max(0, n));
  }
  return 1;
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
 * here, with `globalAlpha` on the screen blit (cube faces). Live view is
 * the html-in-canvas raster of the window element — CSS `opacity` on that
 * node freezes, so the frame projects `filter: opacity(...)` directly for
 * its inactive live view (window-host-filter.ts).
 */
function stepHostAlpha(host: HostCanvas, win: HTMLElement, now: number) {
  const target = targetAlpha(win);
  if (target !== host._cbAlphaTarget) {
    dbg("alpha target", winId(win), host._cbAlphaTarget ?? "(new)", "→", target);
    host._cbAlphaFrom = host._cbAlpha ?? 0;
    host._cbAlphaStart = now;
    host._cbAlphaDuration = presenceDuration({ alpha: target, tilt: target === 0 ? 1 : 0 });
    host._cbAlphaTarget = target;
  }
  const next = presenceSample(
    { alpha: host._cbAlphaFrom ?? 0, tilt: 0 },
    { alpha: target, tilt: 0 },
    now - (host._cbAlphaStart ?? now),
    host._cbAlphaDuration ?? 0,
  ).alpha;
  host._cbAlpha = next;
  return next;
}

function authorPx(el: HTMLElement, prop: string): number | null {
  const v = el.style.getPropertyValue(prop);
  if (v === "" || v === "auto" || v.includes("%") || v.includes("calc")) return null;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

function childDrawOrigin(child: HTMLElement): { x: number; y: number } {
  // Inside a layoutsubtree canvas, offsetLeft/Top are always 0 even for
  // position:absolute children — layout offsets don't propagate. Author
  // left/top (pinned in pinDesktopLayers / setFrame) are the draw origin.
  //
  // The taskbar docks with bottom/right. Those insets don't produce a used
  // box inside the canvas, and getComputedStyle top/left can report 0 for
  // that child. Resolve the missing start inset from the authored dock so
  // the bar paints on the cube face with the desktop — do not rewrite the
  // toolkit's styles (a post-copy stamp of #yore-taskbar is the same class
  // of mistake).
  const left = authorPx(child, "left");
  const top = authorPx(child, "top");
  const right = authorPx(child, "right");
  const bottom = authorPx(child, "bottom");
  if ((bottom != null && top == null) || (right != null && left == null)) {
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const w = child.offsetWidth || authorPx(child, "width") || 0;
    const h = child.offsetHeight || authorPx(child, "height") || 0;
    const cs = getComputedStyle(child);
    const cl = parseFloat(cs.left);
    const ct = parseFloat(cs.top);
    return {
      x: left ?? (right != null ? vw - right - w : Number.isFinite(cl) ? cl : 0),
      y: top ?? (bottom != null ? vh - bottom - h : Number.isFinite(ct) ? ct : 0),
    };
  }

  // Read COMPUTED left/top, not the inline style. CSS transitions (show-
  // desktop float, sheet parent-slide) assign the end value to style.left
  // immediately and interpolate only the used/computed value — painting
  // from style.left snapped every float to its destination on the first
  // requestPaint. Hit-testing for wallpaper layers is separate (pointer-
  // events under [data-html-canvas-hosts]).
  const cs = getComputedStyle(child);
  const computedLeft = parseFloat(cs.left);
  const computedTop = parseFloat(cs.top);
  if (Number.isFinite(computedLeft) && Number.isFinite(computedTop)) {
    return { x: computedLeft, y: computedTop };
  }
  if (left != null && top != null) return { x: left, y: top };
  return { x: child.offsetLeft || 0, y: child.offsetTop || 0 };
}

/** Hosts currently interpolating CSS left/top/width/height — keep painting. */
const _transitioningFrames = new Set<HTMLElement>();
let _transitionPaintRaf = 0;

function isFrameBoxTransition(e: TransitionEvent): boolean {
  return (
    e.propertyName === "left" ||
    e.propertyName === "top" ||
    e.propertyName === "width" ||
    e.propertyName === "height"
  );
}

function pruneTransitioningFrames() {
  for (const el of _transitioningFrames) {
    if (!el.isConnected) _transitioningFrames.delete(el);
  }
}

function pumpTransitionPaints() {
  _transitionPaintRaf = 0;
  pruneTransitioningFrames();
  if (!_screenHost || _transitioningFrames.size === 0) return;
  for (const el of _transitioningFrames) {
    if (!(el instanceof HTMLCanvasElement)) continue;
    const box = el.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) syncBackingStore(el, box.width, box.height);
    requestHostPaint(el as HostCanvas);
  }
  requestHostPaint(_screenHost);
  _transitionPaintRaf = requestAnimationFrame(pumpTransitionPaints);
}

/**
 * CSS left/top/width/height transitions on a frame box don't dirty the
 * layoutsubtree canvas on their own — without a per-frame requestPaint the
 * bitmap stays on the pre-transition frame (or snaps once via setFrame).
 * Watch the host and pump paints (and backing-store size) for the duration.
 */
function watchFrameTransitions(el: HTMLElement) {
  const onRun = (e: TransitionEvent) => {
    if (e.target !== el) return;
    if (!isFrameBoxTransition(e)) return;
    _transitioningFrames.add(el);
    if (!_transitionPaintRaf) _transitionPaintRaf = requestAnimationFrame(pumpTransitionPaints);
  };
  const onDone = (e: TransitionEvent) => {
    if (e.target !== el) return;
    if (!isFrameBoxTransition(e)) return;
    _transitioningFrames.delete(el);
    if (el instanceof HTMLCanvasElement) {
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) syncBackingStore(el, box.width, box.height);
      requestHostPaint(el as HostCanvas);
    }
    if (_screenHost) requestHostPaint(_screenHost);
  };
  el.addEventListener("transitionrun", onRun);
  el.addEventListener("transitionstart", onRun);
  el.addEventListener("transitionend", onDone);
  el.addEventListener("transitioncancel", onDone);
}

type ParsedShadow = { color: string; dx: number; dy: number; blur: number; spread: number };

/** CSS lists the topmost shadow first; canvas draws later calls on top. */
export function paintShadowsInCssOrder<T>(shadows: readonly T[], paint: (shadow: T) => void): void {
  for (let i = shadows.length - 1; i >= 0; i--) {
    const shadow = shadows[i];
    if (shadow === undefined) throw new RangeError(`Shadow index ${String(i)} is out of range`);
    paint(shadow);
  }
}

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
    const [dx, dy] = lengths;
    if (dx === undefined || dy === undefined) continue;
    out.push({
      color,
      dx,
      dy,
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

export type ShadowPad = { left: number; top: number; right: number; bottom: number };

/** Extra CSS pixels a snapshot needs so an outer drop shadow isn't clipped. */
export function shadowPad(shadow: Pick<WindowShadow, "dx" | "dy" | "blur" | "spread">): ShadowPad {
  const halo = Math.max(0, shadow.blur) + Math.max(0, shadow.spread);
  return {
    left: Math.max(0, Math.ceil(-shadow.dx + halo)),
    top: Math.max(0, Math.ceil(-shadow.dy + halo)),
    right: Math.max(0, Math.ceil(shadow.dx + halo)),
    bottom: Math.max(0, Math.ceil(shadow.dy + halo)),
  };
}

export function expandRectForShadow<
  T extends { left: number; top: number; width: number; height: number },
>(rect: T, shadow: Pick<WindowShadow, "dx" | "dy" | "blur" | "spread">): T {
  const pad = shadowPad(shadow);
  return {
    ...rect,
    left: rect.left - pad.left,
    top: rect.top - pad.top,
    width: rect.width + pad.left + pad.right,
    height: rect.height + pad.top + pad.bottom,
  };
}

export function windowShadow(win: HTMLElement): WindowShadow | null {
  const s = itemAt(parseBoxShadows(getComputedStyle(win).boxShadow), 0);
  if (!s) return null;
  // Computed shadow colors are always rgb()/rgba() in Chrome.
  const n = s.color.match(/-?[\d.]+/g)?.map(Number);
  if (!n || n.length < 3) return null;
  const [red, green, blue, alpha] = n;
  if (red === undefined || green === undefined || blue === undefined) return null;
  return {
    dx: s.dx,
    dy: s.dy,
    blur: s.blur,
    spread: s.spread,
    rgba: [red / 255, green / 255, blue / 255, alpha ?? 1],
  };
}

/**
 * Draw a hosted window's CSS drop shadow into the desktop composite.
 *
 * A window host canvas is exactly its window's border box, so a `box-shadow`
 * — which paints OUTSIDE that box — is clipped away entirely: hosted windows
 * lost their shadow. Rather than inflate every host (frame geometry lives on
 * the host, so padding it would shift every rect the WM and the effects read),
 * the screen composite reproduces the shadow behind each window. The hard
 * shadows are filled, offset rects; blur and spread map onto canvas shadow
 * parameters.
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
  logShadowChange(win, shadows);
  if (!shadows.length) return;
  const dpr = dprNow();
  const w = host.offsetWidth || parseFloat(host.style.width) || 0;
  const h = host.offsetHeight || parseFloat(host.style.height) || 0;
  if (!(w > 0) || !(h > 0)) return;
  paintShadowsInCssOrder(shadows, (s) => {
    const sx = (x + s.dx - s.spread) * dpr;
    const sy = (y + s.dy - s.spread) * dpr;
    const sw = (w + s.spread * 2) * dpr;
    const sh = (h + s.spread * 2) * dpr;
    if (!(sw > 0) || !(sh > 0)) return;
    fillOuterShadow(ctx, s.color, s.blur * dpr, sx, sy, sw, sh, x * dpr, y * dpr, w * dpr, h * dpr);
  });
}

/**
 * CSS clips a drop shadow to OUTSIDE the border box. Without this the
 * fill sits under the window, and since a window isn't fully opaque
 * (inactive windows render at .92) it darkened the whole surface.
 * Even-odd across shadow-rect + window-rect = the visible sliver only.
 */
function fillOuterShadow(
  ctx: CanvasRenderingContext2D,
  color: string,
  blur: number,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  winX: number,
  winY: number,
  winW: number,
  winH: number,
) {
  ctx.save();
  const cut = new Path2D();
  cut.rect(sx, sy, sw, sh);
  cut.rect(winX, winY, winW, winH);
  ctx.clip(cut, "evenodd");
  ctx.fillStyle = color;
  if (blur > 0) {
    // Canvas blur is a Gaussian around the shape; CSS's blur radius is
    // conventionally ~the same number, so pass it through.
    ctx.shadowColor = color;
    ctx.shadowBlur = blur;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  }
  ctx.fillRect(sx, sy, sw, sh);
  ctx.restore();
}

/**
 * Bake the composite-drawn drop shadow into a host snapshot so an effect
 * overlay (fade / reveal / burn / dust) carries the same chrome the desktop
 * paints. A skipped host is omitted from `paintWindowShadow`, so without
 * this the shadow pops in only when the live window returns.
 */
export function stampHostShadow(
  source: HTMLCanvasElement,
  rect: CaptureRect,
  shadow: WindowShadow | null,
): { canvas: HTMLCanvasElement; rect: CaptureRect } {
  if (!shadow || !shadowEnabled()) return { canvas: source, rect };
  const pad = shadowPad(shadow);
  if (pad.left + pad.top + pad.right + pad.bottom === 0) return { canvas: source, rect };
  const dpr = source.width / (rect.width || 1);
  if (!(dpr > 0)) return { canvas: source, rect };
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(source.width + (pad.left + pad.right) * dpr));
  out.height = Math.max(1, Math.round(source.height + (pad.top + pad.bottom) * dpr));
  const ctx = out.getContext("2d");
  if (!ctx) return { canvas: source, rect };
  const winX = pad.left * dpr;
  const winY = pad.top * dpr;
  const sx = (pad.left + shadow.dx - shadow.spread) * dpr;
  const sy = (pad.top + shadow.dy - shadow.spread) * dpr;
  const sw = (rect.width + shadow.spread * 2) * dpr;
  const sh = (rect.height + shadow.spread * 2) * dpr;
  const [r, g, b, a] = shadow.rgba;
  fillOuterShadow(
    ctx,
    `rgba(${String(r * 255)}, ${String(g * 255)}, ${String(b * 255)}, ${String(a)})`,
    shadow.blur * dpr,
    sx,
    sy,
    sw,
    sh,
    winX,
    winY,
    source.width,
    source.height,
  );
  ctx.drawImage(source, winX, winY);
  return { canvas: out, rect: expandRectForShadow(rect, shadow) };
}

/** Draw the desktop: every layer and window host, back to front. */
export function paintScreenHost(host: HostCanvas) {
  if (host._cbSkipPaint) return;
  const ctx = host.getContext("2d") as DrawElementCtx | null;
  if (!ctx) return;
  // Size the backing store HERE, in the paint that redraws it, never in the
  // window's `resize` handler. A width/height write clears the bitmap, and a
  // clear made in `resize` reaches the screen as a blank frame before this
  // paint's drawing does: during a browser-window resize every few frames
  // showed only the page background (measured with CDP screencast over real
  // window-bounds changes: 3-5 blank frames per 40 resizes, none once the
  // size moved here).
  syncBackingStore(host, window.innerWidth || 1, window.innerHeight || 1);
  // Identity context — the DPR lives in drawChild's coordinates (see there).
  ctx.reset();
  try {
    // Direct children only (API contract). Window hosts are lifted to
    // direct children of the screen (see wrapWindow) so hit-testing works.
    const children = [...host.children].filter((c): c is HTMLElement => c instanceof HTMLElement);
    // Back-to-front by z-index, NOT by DOM order. Raising a window rewrites
    // its host's z-index in place; the host node never moves (reparenting an
    // ancestor of the focused element would blur the window being raised).
    // Drawing in DOM order therefore left a raised window painting *under*
    // its neighbours while the DOM still hit-tested it on top — activating a
    // window did not bring it forward, yet it swallowed clicks through the
    // window covering it.
    const stacked = stackingOrder(
      children.filter(
        (child) => child.id !== "yore-taskbar" && !child.classList.contains(TASKBAR_HOST_CLASS),
      ),
      (child) => child.style.zIndex,
    );
    const now = performance.now();
    let fading = false;
    const drawn: { host: HostCanvas; alpha: number }[] = [];
    const layers: { el: HTMLElement; alpha: number }[] = [];
    for (const child of stacked) {
      // No box, so no paint record: a draw would throw. A sheet's dim is hidden
      // by its attribute while the window it lies on is minimized.
      if (child.hidden || child.style.display === "none") continue;
      // Saver art paints on #grid inside this host. A body-level backdrop
      // covers the host, so saver mode lifts the host and omits windows /
      // desktop chrome from the composite. Otherwise Lock/Preview is black.
      if (
        document.body.classList.contains("saver-active") &&
        (child.classList.contains(WIN_HOST_CLASS) ||
          child.id === "content" ||
          child.id === "yore-taskbar" ||
          child.classList.contains(TASKBAR_HOST_CLASS) ||
          child.tagName === "YORE-DESKTOP")
      )
        continue;
      let winChild: HTMLElement | undefined;
      let alpha = 1;
      if (child.classList.contains(WIN_HOST_CLASS)) {
        const host = child as HostCanvas;
        if (host._cbSkipPaint) {
          // An interactive skip (wobbly) still takes clicks, and drawChild is
          // what moves a host's hit-test transform. Skipping it outright left
          // the window clickable only where the drag STARTED until the wobble
          // settled — the window looked put down but ignored clicks for
          // seconds. Draw it invisibly, in stacking order, to keep hit-testing
          // on the frame's real box.
          if (host._cbSkipInteractive && host.style.display !== "none") {
            const { x, y } = childDrawOrigin(host);
            ctx.globalAlpha = 0;
            drawChild(ctx, host, x, y);
            ctx.globalAlpha = 1;
          }
          continue;
        }
        // Defence in depth for the ghost above: a host whose window is gone
        // has nothing to show but a stale bitmap.
        if (!host._cbHostChild?.isConnected) continue;
        winChild = host._cbHostChild;
        // Window classes are the source of truth. Host `display` lags them
        // by a MutationObserver tick — without this, a paint between the
        // class toggle and the observer still composites the outgoing
        // desktop onto a cube face.
        if (
          winChild.classList.contains("yore-ws-hidden") ||
          winChild.classList.contains("minimized") ||
          winChild.hidden
        )
          continue;
        alpha = stepHostAlpha(host, winChild, now);
        if (alpha !== targetAlpha(winChild)) fading = true;
        // A fully faded-out window (closing) has nothing to contribute.
        if (alpha <= 0) continue;
      }
      if (child.style.visibility === "hidden") continue;
      const { x, y } = childDrawOrigin(child);
      if (winChild) dbg2("screen draws", winId(winChild), { x, y, alpha: alpha.toFixed(2) });
      ctx.globalAlpha = alpha;
      try {
        if (winChild) paintWindowShadow(ctx, winChild, child, x, y);
        drawChild(ctx, child, x, y);
        // drawElementImage misses canvases nested in the desktop, including
        // Pro icons. Window hosts blit their descendants in paintWindowHost;
        // the desktop is drawn directly into the screen host.
        if (child.classList.contains("yore-desktop")) paintDescendantCanvases(ctx, host, child);
      } catch (err) {
        // Only this one is missing from the frame. Ending the frame here took
        // every window above it off the desktop as well.
        hostPaintFailed("screen", winChild ?? child, err);
        continue;
      } finally {
        ctx.globalAlpha = 1;
      }
      layers.push({ el: child, alpha });
      if (winChild) drawn.push({ host: child as HostCanvas, alpha });
    }
    placeCanvasPages(layers);
    paintTaskbarIntoScreen(ctx);
    updateOcclusion(drawn);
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
    hostPaintFailed("screen", host, err);
  }
}

let _fadeRaf = 0;

// ---- web pages the browser does not draw into a canvas ------------------
//
// A frame whose page has an origin of its own leaves its box empty in a
// canvas, sandboxed or from another site. Such a page is shown by a frame of
// its own on the body, right over the screen host and under everything else
// there (taskbar, menus, dialogs). Each composite puts it at its widget's box
// and cuts away what is drawn over that box. In a window's effects and its
// taskbar preview, which are made of the canvas, the box stays empty.

export interface CanvasPageShape {
  /** The page's whole box, in CSS pixels of the viewport. */
  readonly box: OcclusionRect;
  /** What of it is seen. */
  readonly parts: readonly OcclusionRect[];
  readonly alpha: number;
  /** It takes presses. */
  readonly pointer: boolean;
  readonly inert: boolean;
}

interface CanvasPage {
  readonly place: HTMLElement;
  /** Null while nothing of it is seen. */
  readonly shape: (shape: CanvasPageShape | null) => void;
}

const _canvasPages = new Set<CanvasPage>();
const _canvasShapes = new Map<CanvasPage, CanvasPageShape | null>();

/** The screen host's child that holds a node, across shadow roots. */
function canvasLayerOf(node: Node): HTMLElement | null {
  let current: Node | null = node;
  while (current) {
    const parent: Node | null =
      current instanceof ShadowRoot ? current.host : (current.parentNode ?? null);
    if (parent && parent === _screenHost) return current instanceof HTMLElement ? current : null;
    current = parent;
  }
  return null;
}

/** Whether a node is shown by being drawn into the desktop's canvas. */
export function canvasHolds(node: Node): boolean {
  return canvasLayerOf(node) !== null;
}

/** Something was changed that a page over the canvas follows and that no
 *  composite would come of, such as being inert. */
export function canvasPagesChanged(): void {
  if (_canvasPages.size && _screenHost) requestHostPaint(_screenHost);
}

/** Puts `frame` over the desktop's canvas and tells `shape` with each
 *  composite where `place` is seen. Returns the end of it.
 *
 *  Known limit: what the window itself draws over `place` (a box over a web
 *  view, a panel that slides out) lies under the frame, which also takes the
 *  presses there. A sheet hides the frame, and `place` is empty meanwhile. */
export function showCanvasPage(
  frame: HTMLElement,
  place: HTMLElement,
  shape: (shape: CanvasPageShape | null) => void,
): () => void {
  const page = { place, shape };
  frame.style.zIndex = "0";
  _screenHost?.after(frame);
  _canvasPages.add(page);
  canvasPagesChanged();
  return () => {
    _canvasPages.delete(page);
  };
}

/** Measured in the paint, told after it. Told inside a canvas's paint event,
 *  rolling a window up ended the browser's tab every time (Chrome 158). */
function placeCanvasPages(layers: readonly { el: HTMLElement; alpha: number }[]) {
  if (!_canvasPages.size) return;
  if (!_canvasShapes.size) setTimeout(tellCanvasPages);
  for (const page of _canvasPages) {
    const layer = canvasLayerOf(page.place);
    const at = layers.findIndex(({ el }) => el === layer);
    _canvasShapes.set(
      page,
      layer && at >= 0 ? canvasPageShape(page.place, layer, layers.slice(at)) : null,
    );
  }
}

function tellCanvasPages() {
  const shapes = [..._canvasShapes];
  _canvasShapes.clear();
  for (const [page, shape] of shapes) if (_canvasPages.has(page)) page.shape(shape);
}

/** `layers`: the one that holds the page, then what is drawn over it. */
function canvasPageShape(
  place: HTMLElement,
  layer: HTMLElement,
  layers: readonly { el: HTMLElement; alpha: number }[],
): CanvasPageShape | null {
  const style = getComputedStyle(place);
  const border = place.getBoundingClientRect();
  if (style.visibility !== "visible" || !place.clientWidth || !place.clientHeight) return null;
  const box = {
    left: border.left + place.clientLeft,
    top: border.top + place.clientTop,
    width: place.clientWidth,
    height: place.clientHeight,
  };
  const clip = canvasOverflowClip(place, layer);
  const seen =
    clip && intersectBlitRect(clip, { x: box.left, y: box.top, w: box.width, h: box.height });
  if (!seen) return null;
  const [own, ...over] = layers;
  const frame = layer.firstElementChild;
  // What the window's frame has beside its content: the corner to resize by
  // lies over the page.
  const beside = new Set(frame?.children);
  // A modal dialog makes the desktop inert as a whole.
  let inert = !!_screenHost?.inert;
  for (let node: Element | null = place; node; node = parentOrHost(node, layer)) {
    inert ||= node instanceof HTMLElement && node.inert;
    beside.delete(node);
  }
  return {
    box,
    parts: uncoveredParts(
      { left: seen.x, top: seen.y, width: seen.w, height: seen.h },
      [...beside, ...over.map(({ el }) => el)].map((el) => el.getBoundingClientRect()),
    ),
    alpha: canvasCompositeAlpha(place, layer) * (own?.alpha ?? 1),
    pointer: style.pointerEvents !== "none",
    inert,
  };
}

/** Cube faces still need the bar in the screen bitmap. The live host sits
 *  on the body at `--z-taskbar` so the Start menu (801) can slide out
 *  from behind it — a child of the z-0 screen canvas cannot. */
function paintTaskbarIntoScreen(ctx: DrawElementCtx) {
  const bar = _taskbarHost;
  if (!bar?.isConnected) return;
  if (document.body.classList.contains("saver-active")) return;
  if (bar.style.display === "none" || bar.style.visibility === "hidden") return;
  const { x, y } = childDrawOrigin(bar);
  const dpr = dprNow();
  if (bar.width && bar.height) ctx.drawImage(bar, x * dpr, y * dpr);
}

function taskbarStageZ(): number {
  return Z_LAYERS.taskbar;
}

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
  dbg("geometry seed", winId(win), JSON.stringify(seed));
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

  // A staged window can still be display:none on the first animation frame.
  // Keep observing its intrinsic box until each unauthored host dimension is
  // available; observing only the canvas traps it at its initial 1x1 bitmap.
  const adoptPendingSize = () => {
    if (!host.isConnected || win.parentElement !== host) return;
    const patch: { width?: number; height?: number } = {};
    if (!host.style.width && win.offsetWidth > 0) patch.width = win.offsetWidth;
    if (!host.style.height && win.offsetHeight > 0) patch.height = win.offsetHeight;
    if (patch.width || patch.height) {
      dbg("geometry realized", winId(win), JSON.stringify(patch));
      windowHandle(win).setFrame(patch);
    }
  };
  const contentSize = new ResizeObserver(adoptPendingSize);
  contentSize.observe(win);
  requestAnimationFrame(() => {
    if (!host.isConnected || win.parentElement !== host) return;
    dbg(
      "geometry pending",
      winId(win),
      JSON.stringify({
        width: win.offsetWidth,
        height: win.offsetHeight,
        visible: win.classList.contains("visible"),
        hostWidth: host.style.width,
        hostHeight: host.style.height,
      }),
    );
    adoptPendingSize();
    const r = host.getBoundingClientRect();
    syncBackingStore(host, Math.max(1, r.width), Math.max(1, r.height));
    requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  });

  const ro = new ResizeObserver((entries) => {
    const cr = itemAt(entries, 0)?.contentRect;
    // display:none (e.g. other-workspace .yore-ws-hidden) reports 0×0 —
    // resizing the backing store to 1×1 would wipe pixels needlessly.
    if (!cr || cr.width < 1 || cr.height < 1) return;
    syncBackingStore(host, Math.max(1, cr.width), Math.max(1, cr.height));
    requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  });
  ro.observe(host);
  host._cbRo = ro;

  // Minimize / off-desktop: drop the host from layout (display:none) so it
  // leaves the desktop composite. Keep the last bitmap for taskbar previews
  // and cube faces — do NOT keep painting while the window is visibility/
  // display hidden (that resets the canvas to a blank frame and is what
  // made restore "poof").
  //
  // Genie restore clears `.minimized` while `_cbSkipPaint` is still set.
  // Respect the skip: keep the host in layout, pointer-events off. Do NOT
  // force visibility:hidden here — sheet open needs a paintable host that
  // is only omitted from the screen composite (`hide: false`).
  const syncVisibility = () => {
    syncWindowHostVisibility(host);
    if (host.style.display !== "none" && !host._cbSkipPaint) requestHostPaint(host);
    if (_screenHost) requestHostPaint(_screenHost);
  };
  const mo = new MutationObserver(syncVisibility);
  mo.observe(win, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
  host._cbMo = mo;
  syncVisibility();

  host._cbGeomUnbind = () => {
    contentSize.disconnect();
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
export function wrapWindow(handle: WindowHandle): HostCanvas | null {
  const win = handle._platformElement();
  if (!hostsEnabled() || !win.isConnected) return null;
  // Modal frames stay live DOM inside `.yore-modal-host`. A layoutsubtree
  // wrap has to be a child of the screen canvas for hit-testing; lifting
  // the dialog there paints it under its own fullscreen backdrop. Wrapping
  // in place looks right but clicks fall through to the dim.
  if (win.closest(".yore-modal-host")) return null;
  const existing = windowHostOf(win);
  if (existing) {
    // A window mounted before the screen host existed was wrapped where it
    // stood, inside `#content`. installDesktopHost moves `#content` under
    // the screen host, but the screen composite paints its OWN window-host
    // children: a host left nested there never paints and is not hit-tested
    // (#2888: Filer opened during boot sat in the taskbar, invisible). Lift
    // it to the screen host like a host born there.
    if (_screenHost && existing.parentElement !== _screenHost) {
      _screenHost.appendChild(existing);
      requestHostPaint(existing);
      requestHostPaint(_screenHost);
    }
    return existing;
  }

  // Hosts can adopt a frame that was created before the screen canvas. Give
  // it the same flat, opaque raster setup as a frame born under hosts; its
  // visibility still comes from the shared presence target below.
  win.style.opacity = "1";
  win.style.transform = "none";
  win.style.transformOrigin = "0 0";
  if (!win.style.getPropertyValue("--yore-presence-alpha")) {
    const { alpha } = presenceTarget({
      visible: win.classList.contains("visible"),
      active: win.classList.contains("active"),
      dialog:
        win.classList.contains("yore-dialog") || win.classList.contains("yore-floating-dialog"),
    });
    win.style.setProperty("--yore-presence-alpha", String(alpha));
  }
  syncHostedWindowFilter(
    win,
    win.classList.contains("visible"),
    win.classList.contains("yore-dialog") || win.classList.contains("yore-floating-dialog"),
  );

  const parent = win.parentNode;
  if (!parent) return null;

  const host = document.createElement("canvas") as HostCanvas;
  host.className = WIN_HOST_CLASS;
  markDrawableHost(host);
  host._cbHostKind = "window";
  host._cbHostChild = win;

  const rect = win.getBoundingClientRect();
  // Prefer authored style sizes when present (pre-layout mounts). CSS-only
  // sizes (e.g. `.yore-dialog-resizable { width:600px }`) show up on
  // computed style even when GBC is still 0×0 (not `.visible` yet). Stamp
  // them onto the child BEFORE bindWindowGeometry so the host gets real CSS
  // width/height synchronously. Otherwise the host canvas keeps an empty
  // style size until a later rAF, and sheet genie capture copies a 0×0 /
  // default bitmap and the open warp falls back to a delayed pop-in.
  const computed = getComputedStyle(win);
  const cssW = parseFloat(win.style.width) || parseFloat(computed.width) || rect.width || 1;
  const cssH = parseFloat(win.style.height) || parseFloat(computed.height) || rect.height || 1;
  if (!win.style.width && cssW > 1) win.style.width = `${String(Math.ceil(cssW))}px`;
  if (!win.style.height && cssH > 1) win.style.height = `${String(Math.ceil(cssH))}px`;
  syncBackingStore(host, cssW, cssH);

  // Every window host is a layoutsubtree child of the screen. paintScreenHost
  // drawElementImage's them; `_cbSkipPaint` omits one from that composite
  // without hiding the tree (hiding blanks drawElementImage).
  //
  // Callers must wrap in the SAME task as the mount (sdk/system/windows/mount.ts). Until
  // a window is in its own host it is rasterized as part of its parent
  // (`#content`) at full opacity — under hosts the element's alpha lives on
  // the host composite, not on the element.
  markDrawable(host);
  markDrawable(win);
  if (_screenHost) {
    _screenHost.appendChild(host);
    host.appendChild(win);
  } else {
    parent.insertBefore(host, win);
    host.appendChild(win);
  }
  bindWindowGeometry(host, win);

  host.onpaint = () => {
    paintWindowHost(host);
  };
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
    console.warn(`[compositor] ${String(host._cbHostKind)} host: 2D context lost`);
  });
  host.addEventListener("contextrestored", () => {
    console.warn(`[compositor] ${String(host._cbHostKind)} host: 2D context restored — repainting`);
    requestHostPaint(host);
    if (_screenHost && _screenHost !== host) requestHostPaint(_screenHost);
  });
}

/** Unwire + drop a host canvas, and repaint the desktop without it. */
function tearDownHost(host: HostCanvas) {
  _transitioningFrames.delete(host);
  host.onpaint = null;
  host._cbSkipPaint = true;
  host._cbGeomUnbind?.();
  host._cbGeomUnbind = undefined;
  host._cbHostChild = undefined;
  releaseSnapshotHidden(host);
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

/** Resolve `.yore-desktop`'s pinned rectangle inside the screen host so desktop
 *  icons respect working-area insets (such as the top mobile taskbar) instead
 *  of sitting at `top: 0`. */
export function desktopLayerRect(
  vw: number,
  vh: number,
  workArea: DesktopRect | null,
  dock: { readonly edge: "top" | "bottom" | "left" | "right"; readonly thickness: number } | null,
): DesktopRect {
  if (workArea && workArea.width > 0 && workArea.height > 0) {
    const left = Math.max(0, Math.min(vw, workArea.left));
    const top = Math.max(0, Math.min(vh, workArea.top));
    return {
      left,
      top,
      width: Math.max(1, Math.min(vw - left, workArea.width)),
      height: Math.max(1, Math.min(vh - top, workArea.height)),
    };
  }
  if (dock && dock.thickness > 0) {
    const t = dock.thickness;
    if (dock.edge === "top") return { left: 0, top: t, width: vw, height: Math.max(1, vh - t) };
    if (dock.edge === "bottom") return { left: 0, top: 0, width: vw, height: Math.max(1, vh - t) };
    if (dock.edge === "left") return { left: t, top: 0, width: Math.max(1, vw - t), height: vh };
    return { left: 0, top: 0, width: Math.max(1, vw - t), height: vh };
  }
  return { left: 0, top: 0, width: vw, height: vh };
}

/**
 * `position:fixed` / `inset:0` layers collapse or mis-anchor inside a
 * layoutsubtree canvas (the canvas is the containing block). Pin full-bleed
 * layers to absolute viewport boxes so drawElementImage sees non-zero boxes.
 */
function pinDesktopLayers(host: HostCanvas) {
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  for (const id of ["grid", "content"]) {
    const el = host.querySelector<HTMLElement>(`#${id}`);
    if (!el) continue;
    el.style.position = "absolute";
    el.style.left = "0";
    el.style.top = "0";
    el.style.right = "auto";
    el.style.bottom = "auto";
    el.style.width = `${String(vw)}px`;
    el.style.height = `${String(vh)}px`;
  }
  const desktop = host.querySelector<HTMLElement>(".yore-desktop");
  if (desktop) {
    const rect = desktopLayerRect(vw, vh, desktopWorkArea(), _taskbarDock);
    desktop.style.position = "absolute";
    desktop.style.left = `${String(rect.left)}px`;
    desktop.style.top = `${String(rect.top)}px`;
    desktop.style.right = "auto";
    desktop.style.bottom = "auto";
    desktop.style.width = `${String(rect.width)}px`;
    desktop.style.height = `${String(rect.height)}px`;
  }
  applyTaskbarHostFrame();
}

/**
 * Promote `#yore-screen` from a `display:contents` div into a fullscreen
 * layoutsubtree canvas that permanently hosts the desktop layers. No-op when
 * hosts are disabled or already installed. Call AFTER taskbar/desktop init
 * so layer styles exist for pinDesktopLayers().
 */
export function installDesktopHost(): HostCanvas | null {
  installFrameClockDebug(); // flag-gated; with or without hosts
  if (!hostsEnabled()) return null;
  if (_screenHost?.isConnected) return _screenHost;

  const screen = document.getElementById("yore-screen");
  if (!screen) return null;

  const host = document.createElement("canvas") as HostCanvas;
  host.id = "yore-screen";
  host.className = SCREEN_HOST_CLASS;
  markDrawableHost(host);
  host._cbHostKind = "screen";

  // The retained background mounts through the desktop UI environment onto
  // body. Include it in the same composite as the desktop and windows:
  // leaving it beside this z=0 host covers the entire composite with wallpaper.
  const background = document.getElementById("grid");
  if (background && !screen.contains(background)) {
    markDrawable(background);
    host.appendChild(background);
  }
  while (screen.firstChild) {
    const child = screen.firstChild;
    if (child instanceof Element) markDrawable(child);
    host.appendChild(child);
  }
  screen.replaceWith(host);

  // The backing store follows the viewport in paintScreenHost; a resize only
  // re-pins the layers and asks for that paint.
  const syncSize = () => {
    pinDesktopLayers(host);
    requestHostPaint(host);
  };
  host.style.cssText =
    // layoutsubtree children are hit-tested; the canvas bitmap is what paints.
    "position:fixed;inset:0;width:100vw;height:100vh;display:block;margin:0;padding:0;border:0;z-index:0;pointer-events:auto";
  document.documentElement.dataset.htmlCanvasHosts = "1";
  syncBackingStore(host, window.innerWidth || 1, window.innerHeight || 1);
  syncSize();
  window.addEventListener("resize", syncSize);
  window.visualViewport?.addEventListener("resize", syncSize);

  host.onpaint = (ev) => {
    if (screenPaintIsOffDesktopOnly(ev)) return;
    _screenPaintRequested = false;
    paintScreenHost(host);
    for (const listener of desktopPaintListeners) listener();
  };
  watchContextLoss(host);
  _screenHost = host;

  const content = host.querySelector("#content");
  if (content) {
    for (const win of content.querySelectorAll(".yore-window")) {
      wrapWindow(windowHandle(win));
    }
  }

  adoptTaskbar(host);
  requestHostPaint(host);
  return host;
}

/** Dock the hosted taskbar. The bar fills a nested canvas; this places that
 *  canvas on the desktop face so cube capture includes it with the windows. */
export function setHostedTaskbarDock(
  edge: "top" | "bottom" | "left" | "right",
  thickness: number,
): void {
  if (!Number.isFinite(thickness) || thickness < 1) return;
  _taskbarDock = { edge, thickness };
  if (_screenHost?.isConnected) pinDesktopLayers(_screenHost);
  else applyTaskbarHostFrame();
}

/** The docked taskbar's box in the current viewport. */
function taskbarHostFrame(): { left: number; top: number; width: number; height: number } | null {
  const dock = _taskbarDock;
  if (!dock) return null;
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  const t = dock.thickness;
  return dock.edge === "top"
    ? { left: 0, top: 0, width: vw, height: t }
    : dock.edge === "bottom"
      ? { left: 0, top: vh - t, width: vw, height: t }
      : dock.edge === "left"
        ? { left: 0, top: 0, width: t, height: vh }
        : { left: vw - t, top: 0, width: t, height: vh };
}

function applyTaskbarHostFrame() {
  const host = _taskbarHost;
  const frame = taskbarHostFrame();
  if (!host?.isConnected || !frame) return;
  host.style.position = "fixed";
  host.style.zIndex = String(taskbarStageZ());
  host.style.left = `${String(frame.left)}px`;
  host.style.top = `${String(frame.top)}px`;
  host.style.width = `${String(frame.width)}px`;
  host.style.height = `${String(frame.height)}px`;
  requestHostPaint(host);
  if (_screenHost) requestHostPaint(_screenHost);
}

/** Host the taskbar in its own layoutsubtree canvas on the body at
 *  `--z-taskbar` (above the Start menu at 801). The screen composite
 *  still blits that canvas so cube faces carry the bar. */
function adoptTaskbar(host: HostCanvas) {
  const bar = document.getElementById("yore-taskbar");
  if (!bar || _taskbarHost?.contains(bar)) return;

  const barHost = document.createElement("canvas") as HostCanvas;
  barHost.className = TASKBAR_HOST_CLASS;
  markDrawableHost(barHost);
  barHost._cbHostKind = "taskbar";
  barHost._cbHostChild = bar;
  document.body.appendChild(barHost);
  markDrawable(bar);
  barHost.appendChild(bar);
  _taskbarHost = barHost;
  if (!_taskbarDock) {
    const thickness = bar.offsetHeight > 0 && bar.offsetHeight < 80 ? bar.offsetHeight : 28;
    _taskbarDock = { edge: "bottom", thickness };
  }
  applyTaskbarHostFrame();
  const frame = taskbarHostFrame();
  if (frame) syncBackingStore(barHost, frame.width, frame.height);

  // The frame follows the viewport; its backing store is sized in the paint.
  barHost.onpaint = () => {
    paintWindowHost(barHost, taskbarHostFrame());
  };
  watchContextLoss(barHost);

  const mo = new MutationObserver(() => {
    requestHostPaint(barHost);
    requestHostPaint(host);
  });
  mo.observe(bar, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "hidden", "aria-pressed", "aria-expanded", "data-active"],
  });
}

/** Raise or restore the screen host for a saver takeover. No-op when hosts
 *  are off — the document CSS lift of `#grid` is enough in that mode. */
export function setScreenHostSaverMode(active: boolean): void {
  if (!_screenHost?.isConnected) return;
  if (active) {
    _screenHost.style.zIndex = String(Z_LAYERS.saver + 1);
  } else {
    _screenHost.style.zIndex = "0";
  }
  requestHostPaint(_screenHost);
}

/**
 * Omit a window host from the desktop composite (genie in flight).
 *
 * `hide` (default true) sets `visibility:hidden` on the host canvas so its
 * own CSS bitmap cannot flash. The window child is forced `visible` so
 * `paintWindowHost` can still `drawElementImage` it. Pass `hide: false`
 * only when the skipped host must remain a CSS-visible box (wobbly).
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
    // Sync now, not on the MutationObserver turn: a just-unminimized
    // window's host is still display:none, and reveal snapshots it in
    // this task. Skip with hide:false needs a laid-out, paintable box.
    syncWindowHostVisibility(host);
    host.style.pointerEvents = opts.interactive ? "auto" : "none";
    if (hide) {
      host.style.visibility = "hidden";
      win.style.visibility = "visible";
    } else host.style.visibility = "";
  } else if (host.style.display !== "none") {
    host.style.visibility = "";
    if (win.style.visibility === "visible") win.style.removeProperty("visibility");
    host.style.pointerEvents = "auto";
  }
  if (_screenHost) requestHostPaint(_screenHost);
}

/**
 * Put a just-shown window host into layout, size its backing store, and
 * paint it NOW. `requestPaint` on a nested host whose parent has skipped
 * it often never fires `onpaint` — a window that mounted minimized then
 * has no bitmap, and reveal copies a transparent canvas.
 */
export function primeWindowHost(win: HTMLElement): boolean {
  const host = windowHostOf(win);
  if (!host) return false;
  syncWindowHostVisibility(host);
  const r = hostLayoutRect(host);
  if (!(r.width > 0) || !(r.height > 0)) {
    dbg("prime skip (no box)", winId(win));
    return false;
  }
  syncBackingStore(host, r.width, r.height);
  try {
    host.onpaint?.();
  } catch (err) {
    dbg("prime onpaint failed", winId(win), err);
    requestHostPaint(host);
    return false;
  }
  dbg("prime", winId(win), r.width, r.height, "backing", host.width, host.height);
  return true;
}

/** Pin the composite fade so an effect handoff does not restart from 0. */
export function setWindowHostAlpha(win: HTMLElement, alpha: number): void {
  const host = windowHostOf(win);
  if (!host) return;
  const value = Math.min(1, Math.max(0, alpha));
  host._cbAlpha = value;
  host._cbAlphaFrom = value;
  host._cbAlphaStart = performance.now();
  host._cbAlphaDuration = 0;
  host._cbAlphaTarget = value;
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

/** Walk matching light and open-shadow descendants of a capture clone. */
function visitCaptureClone(
  source: Element,
  clone: Element,
  visit: (from: Element, to: Element) => void,
): void {
  visit(source, clone);
  const sourceShadow = source.shadowRoot;
  if (sourceShadow) {
    const cloneShadow = clone.shadowRoot ?? clone.attachShadow({ mode: "open" });
    if (!cloneShadow.hasChildNodes()) {
      cloneShadow.adoptedStyleSheets = sourceShadow.adoptedStyleSheets;
      for (const child of sourceShadow.childNodes) cloneShadow.appendChild(child.cloneNode(true));
    }
    const shadowChildren = [...sourceShadow.children];
    const clonedShadowChildren = [...cloneShadow.children];
    shadowChildren.forEach((child, index) => {
      const partner = itemAt(clonedShadowChildren, index);
      if (partner) visitCaptureClone(child, partner, visit);
    });
  }
  const children = [...source.children];
  const clonedChildren = [...clone.children];
  children.forEach((child, index) => {
    const partner = itemAt(clonedChildren, index);
    if (partner) visitCaptureClone(child, partner, visit);
  });
}

function staticCaptureLeafKey(
  element: HTMLElement,
  rect: DOMRect,
  width: number,
  height: number,
): string | null {
  if (
    element.childNodes.length ||
    !["DIV", "SPAN"].includes(element.tagName) ||
    element.isContentEditable ||
    element.getAnimations({ subtree: true }).some((animation) => animation.playState === "running")
  )
    return null;
  const style = getComputedStyle(element);
  return [
    width,
    height,
    rect.left,
    rect.top,
    rect.width,
    rect.height,
    style.background,
    style.border,
    style.borderRadius,
    style.boxShadow,
    style.filter,
    style.transform,
    style.opacity,
  ].join("|");
}

/** Snapshot the visible body layers as well as the hosted desktop. Chromium's
 * drawElementImage can only rasterize a canvas's own descendants, while menus
 * and dialogs deliberately live beside the screen host so they keep their
 * normal focus, hit testing, and taskbar stacking. An inert capture canvas
 * gives each layer a temporary descendant without moving the live element. */
export async function snapshotDesktopComposite(): Promise<HTMLCanvasElement | null> {
  const screen = _screenHost;
  if (!screen?.isConnected || !screen.width || !screen.height) return null;
  const isScreenConnected = () => screen.isConnected;
  const result = copyCanvas(screen);
  const bodyChildren = [...document.body.children];
  const screenOrder = bodyChildren.indexOf(screen);
  const layers = bodyChildren
    .filter(overlayCandidate)
    .map((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const parsedZ = Number.parseInt(style.zIndex, 10);
      const z = Number.isFinite(parsedZ) ? parsedZ : 0;
      return { element, order: bodyChildren.indexOf(element), rect, z };
    })
    .filter(
      ({ element, order, rect, z }) =>
        (z > 0 || (z === 0 && order > screenOrder)) &&
        element.isConnected &&
        rect.width > 0 &&
        rect.height > 0 &&
        getComputedStyle(element).visibility !== "hidden" &&
        getComputedStyle(element).display !== "none" &&
        Number(getComputedStyle(element).opacity) > 0,
    )
    .sort((a, b) => a.z - b.z || a.order - b.order);
  if (!layers.length) return result;

  const revisionBeforePaint = captureOverlayRevision;
  for (const element of captureLeafCache.keys())
    if (!element.isConnected) captureLeafCache.delete(element);
  const leafKeys = layers.map(({ element, rect }) =>
    element instanceof HTMLCanvasElement
      ? null
      : staticCaptureLeafKey(element, rect, screen.width, screen.height),
  );
  const reused = layers.map(({ element }, index) => {
    const cached = captureLeafCache.get(element);
    return !!(
      leafKeys[index] &&
      cached &&
      cached.revision === captureOverlayRevision &&
      cached.key === leafKeys[index]
    );
  });
  const needsMirror = layers.some(
    ({ element }, index) => !(element instanceof HTMLCanvasElement) && !reused[index],
  );
  // A dynamic layer requires two paint turns. Re-clone all DOM layers in that
  // case so a mutation during those awaits cannot retire a cache entry that
  // this snapshot planned to reuse.
  if (needsMirror) reused.fill(false);
  const mirror = needsMirror ? (document.createElement("canvas") as HostCanvas) : null;
  if (mirror) {
    mirror.className = CAPTURE_MIRROR_CLASS;
    markDrawableHost(mirror);
    mirror.width = screen.width;
    mirror.height = screen.height;
    mirror.style.cssText =
      "position:fixed;inset:0;width:100vw;height:100vh;display:block;margin:0;padding:0;border:0;z-index:-1;pointer-events:none";
  }
  const clones = layers.map(({ element }, index) => {
    if (element instanceof HTMLCanvasElement || reused[index]) return null;
    const clone = element.cloneNode(true) as HTMLElement;
    // cloneNode omits ordinary shadow roots. They contain the whole visible
    // body-level context menu, tooltip, and some modal surfaces.
    visitCaptureClone(element, clone, () => {});
    if (!mirror) throw new Error("Capture clone requires its mirror canvas");
    // Chrome 158 only records a paint snapshot for descendants that already
    // carry `drawable` during the rendering update, so mark before the
    // two-frame wait below rather than right before drawElementImage.
    markDrawable(clone);
    mirror.appendChild(clone);
    return clone;
  });
  if (mirror) document.body.appendChild(mirror);
  try {
    layers.forEach(({ element, rect }, index) => {
      const clone = clones[index];
      if (!clone) return;
      // An inset-sized fixed overlay uses the viewport as its containing
      // block in the live body. Chromium gives that same clone a zero-size
      // containing block under layoutsubtree; pin the original border box.
      const cloneRect = clone.getBoundingClientRect();
      if (!cloneRect.width && rect.width) {
        clone.style.boxSizing = "border-box";
        clone.style.width = `${String(rect.width)}px`;
      }
      if (!cloneRect.height && rect.height) {
        clone.style.boxSizing = "border-box";
        clone.style.height = `${String(rect.height)}px`;
      }
      visitCaptureClone(element, clone, (source, target) => {
        if (source.scrollLeft) target.scrollLeft = source.scrollLeft;
        if (source.scrollTop) target.scrollTop = source.scrollTop;
        if (source instanceof HTMLCanvasElement && target instanceof HTMLCanvasElement) {
          target.width = source.width;
          target.height = source.height;
          if (source.width && source.height) target.getContext("2d")?.drawImage(source, 0, 0);
        }
        // Clone markup omits live native form values.
        if (source instanceof HTMLInputElement && target instanceof HTMLInputElement) {
          target.value = source.value;
          target.checked = source.checked;
        } else if (source instanceof HTMLTextAreaElement && target instanceof HTMLTextAreaElement) {
          target.value = source.value;
        } else if (source instanceof HTMLSelectElement && target instanceof HTMLSelectElement) {
          target.selectedIndex = source.selectedIndex;
        }
      });
    });
    // The html-in-canvas implementation needs a committed paint record for
    // each cloned subtree; a same-turn draw throws or returns empty pixels.
    if (mirror) {
      await nextFrame();
      await nextFrame();
    }
    if (!isScreenConnected()) return null;
    const ctx = result.getContext("2d") as DrawElementCtx | null;
    const mirrorCtx = mirror?.getContext("2d") as DrawElementCtx | null | undefined;
    if (!ctx || (mirror && !mirrorCtx)) return result;
    const dpr = dprNow();
    let taskbarRestored = false;
    for (let i = 0; i < layers.length; i++) {
      const { element, rect, z } = checkedInvariant(layers[i], "required layers[i]");
      if (!taskbarRestored && z >= taskbarStageZ()) {
        // The screen bitmap already contains the taskbar. Repaint it after
        // lower body layers, which live behind it in the actual DOM stack.
        paintTaskbarIntoScreen(ctx);
        taskbarRestored = true;
      }
      try {
        if (element instanceof HTMLCanvasElement) {
          // Body-level transition/effect canvases retain their bitmap in the
          // live element; cloneNode would create a blank backing store.
          ctx.save();
          ctx.globalAlpha = Number(getComputedStyle(element).opacity);
          ctx.drawImage(
            element,
            rect.left * dpr,
            rect.top * dpr,
            rect.width * dpr,
            rect.height * dpr,
          );
          ctx.restore();
        } else if (reused[i]) {
          const cached = captureLeafCache.get(element);
          if (!cached) throw new Error("Capture leaf was retired before reuse");
          ctx.drawImage(cached.canvas, 0, 0);
        } else {
          const clone = clones.at(i);
          if (!mirror || !mirrorCtx || !clone)
            throw new Error("Capture layer has no mirrored surface");
          mirrorCtx.clearRect(0, 0, mirror.width, mirror.height);
          mirrorCtx.drawElementImage(clone, rect.left * dpr, rect.top * dpr);
          ctx.drawImage(mirror, 0, 0);
          const key = leafKeys[i];
          if (key && captureOverlayRevision === revisionBeforePaint) {
            const image = copyCanvas(mirror);
            captureLeafCache.set(element, {
              canvas: image,
              revision: captureOverlayRevision,
              key,
            });
            if (captureLeafCache.size > 4) {
              const oldest = captureLeafCache.keys().next();
              if (!oldest.done) captureLeafCache.delete(oldest.value);
            }
          }
        }
      } catch (error) {
        console.warn("[compositor] body layer capture failed:", error);
      }
    }
    if (!taskbarRestored) paintTaskbarIntoScreen(ctx);
    return result;
  } finally {
    mirror?.remove();
  }
}

/** Snapshot the live desktop host bitmap (cube face). Null if not hosted.
 *
 * Window-host `display` lags `.yore-ws-hidden` by a MutationObserver
 * tick, and the screen composite only lands in `onpaint`. Flush
 * visibility, then wait one frame so the incoming desktop is what
 * actually gets copied — a same-turn copy is the outgoing face twice.
 *
 * The taskbar lives in this same host (see adoptTaskbar), so the copy
 * already includes that desktop's bar. */
export async function captureDesktopHost(
  opts: { settleBar?: boolean } = {},
): Promise<HTMLCanvasElement | null> {
  if (!_screenHost?.isConnected) return null;
  flushWindowHostVisibility();
  eachWindowHost((host) => {
    if (host.style.display === "none") return;
    requestHostPaint(host);
  });
  if (_taskbarHost) requestHostPaint(_taskbarHost);
  requestHostPaint(_screenHost);
  await nextFrame();
  // Incoming faces remount task buttons in the same turn as the workspace
  // emit. One more host paint after that layout has landed so the bar on
  // the face already matches the live bar the cube will reveal.
  if (opts.settleBar) {
    if (_taskbarHost) requestHostPaint(_taskbarHost);
    requestHostPaint(_screenHost);
    await nextFrame();
  }
  return copyCanvas(_screenHost);
}

type CaptureRect = { left: number; top: number; width: number; height: number };
type CaptureOpts = {
  rect?: CaptureRect;
  dpr?: number;
  /** When false, copy the host bitmap without requestPaint. Default true. */
  fresh?: boolean;
  /**
   * Bake the desktop-composite drop shadow into the snapshot. Fade / reveal
   * skip the host (so `paintWindowShadow` does not run) and must carry the
   * sliver themselves; genie / morph leave this off.
   */
  shadow?: boolean;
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
export async function captureElement(el: HTMLElement | null | undefined, opts: CaptureOpts = {}) {
  if (!hostsEnabled() || !el || !el.isConnected) return null;

  const host = windowHostOf(el);
  if (!host) return null;

  if (opts.fresh !== false) {
    // A window nobody can see (occluded) skips its paints; an effect that
    // captures it — Show Desktop's genie — still wants current pixels, so the
    // capture is a consumer for its one frame.
    // Only an occluded window: one on another desktop or minimized has no
    // layout to paint, and painting it would reset the bitmap being copied.
    const release = !hostPresented(host) && hostOnDesktop(host) ? retainWindowLive(el) : null;
    requestHostPaint(host);
    // One frame so onpaint can land if a resize just happened.
    await nextFrame();
    if (release) {
      // `paint` runs AFTER animation-frame callbacks, so the hold must outlive
      // this frame's callbacks or the paint it asked for still sees nobody.
      await nextFrame();
      release();
    }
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
  if (opts.shadow) {
    const stamped = stampHostShadow(canvas, rect, windowShadow(win));
    return { canvas: stamped.canvas, rect: stamped.rect, dpr: opts.dpr || dprNow() };
  }
  return { canvas, rect, dpr: opts.dpr || dprNow() };
}

/**
 * Native compositor operations consumed by renderer-owned window effects.
 * The effect modules receive only an interned WindowHandle; this binding is
 * the single platform-internal point that resolves it to the live host.
 */
export const windowEffectsCompositor: WindowEffectsCompositor = {
  hostsEnabled,
  screenHost,
  windowHost: (handle) => windowHostOf(handle._platformElement()),
  skip: (handle, skipped, options) => {
    setWindowHostSkipped(handle._platformElement(), skipped, options);
  },
  shadow: (handle) => windowShadow(handle._platformElement()),
  onHostPainted: (handle, fn) => onWindowHostPainted(handle._platformElement(), fn),
  animationDuration: (baseMs) => animationDuration(baseMs),
};
