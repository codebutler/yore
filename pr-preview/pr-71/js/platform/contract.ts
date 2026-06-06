// The PLATFORM CONTRACT — the entire abstract interface a platform target
// implements, in ONE file. A target (js/platform/<target>/) materializes the
// inert ElementSpec scene (js/ui) into host nodes and provides the irreducible
// host I/O the agnostic layer (js/runtime) can't do itself: render/mount,
// the pointer/keyboard/viewport SOURCE, and the document titlebar-drag hit-test.
// Type-only (DOM-banned at the value level like js/ui) apart from the
// setActivePlatform/activePlatform registry at the end — it carries no DOM code
// and names no DOM type: every cross-realm value is an opaque handle or a scalar.
//
// The DOM target's impl is js/platform/dom/. `realize`, the per-mount surface,
// the kind→native map, and the style scope are PRIVATE to the target; the
// contract exposes only ops that take inert specs + return opaque handles. Spec
// inputs are `unknown` (the untrusted value an app returns across the SES
// membrane); the authoring type is WidgetTree (js/ui).
import type { ElementSpec } from "/js/ui/primitives.ts";
import type { DrawSurface, BoxHandle } from "/js/ui/types.ts";

// ════════════════════════════════════════════════════════════════════════════
// Renderer — materialize specs into host nodes + the mount seams.
// ════════════════════════════════════════════════════════════════════════════

/**
 * The leaf node-ops a platform target provides to the agnostic reconciler — the
 * five primitive mutations realize() performs on materialized nodes. The DOM
 * target's impl (js/platform/dom/renderer/) maps these to document.createElement
 * / createTextNode / setAttribute("class") / appendChild / applyElementSpec; a
 * non-DOM backend supplies its own. The reconciler itself (realize + child
 * reconciliation) is parameterized over this interface and touches no DOM.
 */
export interface NodeOps<N> {
  /** Create an element node for `tag` (the reconciler has already vetted it). */
  createElement(tag: string): N;
  /** Create a text/leaf node carrying `value` (also used for reactive-slot markers). */
  createText(value: string): N;
  /** Set the resolved style/class handle on a node. */
  setClass(node: N, cls: string): void;
  /** Append `child` as the last child of `parent`. */
  appendChild(parent: N, child: N): void;
  /** Apply the inert spec's native attrs / events / host extras to a freshly created node. */
  applyElementSpec(node: N, spec: ElementSpec): void;
}

/**
 * A body-level floating layer (menu / dialog / toast). The agnostic layer drives
 * it through opaque box handles — `box` is the positioned wrapper (placement +
 * click-outside containment), `contentBox` the styled child (data-state / maxHeight
 * mutations). Never the realized nodes, so the float surface stays node-free.
 */
export interface FloatHandle {
  box: BoxHandle;
  contentBox: BoxHandle;
  dispose: () => void;
}

/**
 * The opaque handle a full-window visual (wallpaper / screensaver) mount yields —
 * the agnostic layer's only reference to the host drawing surface. Returns plain
 * numbers / inert DrawSurface / void; never the host canvas or its 2D context, so
 * a compartment draw callback cannot walk `ctx.canvas.ownerDocument.defaultView`
 * to reach the host realm. (DOM impl closes over an HTMLCanvasElement; a native
 * backend wraps its own surface.)
 */
export interface VisualHandle {
  /** Backing-store dimensions in device pixels. */
  size(): { w: number; h: number };
  /**
   * Project the host 2D surface into a frozen inert DrawSurface and invoke `fn`
   * for one paint. `scale` (optional) applies an absolute transform first (DPR),
   * so the callback draws in CSS pixels. No host ctx ever crosses out.
   */
  draw(fn: (s: DrawSurface) => void, opts?: { scale?: number }): void;
  /** Subscribe to backing-store resizes (device px); returns an unsubscribe fn. */
  onResize(cb: (size: { w: number; h: number }) => void): () => void;
}

/**
 * The opaque handle a host-chrome mount (taskbar / start-menu / desktop) yields.
 * The chrome compartment emits an inert spec; the platform realizes it into a
 * body-level layer and hands back this handle — the agnostic boot never touches
 * the realized node. `mountIntoSlot` realizes a second spec into a named slot of
 * this chrome's tree (the taskbar's clock compartment fills `[data-clock-slot]`).
 */
export interface ChromeHandle {
  /** Realize `spec` and replace the `slotSelector` placeholder in this chrome's
   *  tree with it. `slotSelector` is a plain data-attr selector string — no node
   *  crosses; the platform owns the find + replace. */
  mountIntoSlot(slotSelector: string, spec: unknown): void;
  /** Remove this chrome layer from the document. */
  dispose(): void;
}

/**
 * A mounted window host. Every floating/positioned window (an app window, a
 * dialog) mounts into one of these; `dispose` tears down the mount + removes the
 * host. `focusWithin` focuses the first element matching a plain CSS selector
 * inside the mount (dialog initial focus) — the agnostic layer never touches the
 * realized shadow/node. No DOM type crosses this handle: it speaks only in plain
 * selector strings, booleans, and void.
 */
export interface WindowHostHandle {
  /** Focus (and optionally select) the first element matching `selector` within
   *  the mount; returns whether one was found. Plain string in, boolean out. */
  focusWithin(selector: string, opts?: { select?: boolean }): boolean;
  dispose: () => void;
}

/**
 * The rendering seam — agnostic mount ops that take inert specs + return opaque
 * handles, never a raw node/surface. The DOM impl is js/platform/dom/renderer/
 * (realize + applyElementSpec + the Solid universal-renderer node-ops +
 * emotion/shadow scoping — all PRIVATE to the target; only these ops are exposed).
 */
export interface Renderer {
  /** Mount a body-level floater (menu/toast/popover) at stacking index `z`. The
   *  caller supplies `z` from the WM (the single z-authority — popupZ()); the
   *  primitive holds no z opinion. */
  mountInBody(spec: unknown, z: number): FloatHandle;
  /** Mount a host-chrome compartment's inert spec as a body-level layer (taskbar /
   *  start-menu / desktop). Realizes against the global style scope + appends to
   *  the body internally, returning a ChromeHandle — the agnostic boot never sees
   *  the realized node. */
  mountChrome(spec: unknown): ChromeHandle;
  /**
   * Mount `specThunk`'s widget tree into a FRESH body-level shadow host — the
   * shared window backend primitive (an app window, a dialog, a menu all mount
   * through this). Resolves once the reset sheet is adopted + the tree mounted.
   * Callers own positioning/z/measure/dismiss; this holds no opinion about them.
   */
  mountWindowHost(specThunk: () => unknown): Promise<WindowHostHandle>;
  // ── Full-window visual mount (wallpaper / screensaver) ─────────────────────
  // A visual is a full-window surface mounted at a background/saver z-band — a
  // specialization of the mount-at-z host-I/O. Mutually exclusive (starting one
  // stops the prior). The DOM impl (js/platform/dom/surfaces/) owns the canvas +
  // grid-hide + DPR resize + the host→inert DrawSurface projection (the same
  // sanitizer the windowed Canvas primitive uses); the VisualHandle is the only
  // reference handed back, so no host canvas/ctx crosses out.
  // (FUTURE: express as mountInBody(a Canvas spec) + js/runtime mutual-exclusion
  // policy, once the visual draw-loop is driven by the Canvas primitive.)
  /** Start a visual; returns an opaque VisualHandle. `stopFn` runs if displaced. */
  startVisual(id: string, kind: "wallpaper" | "saver", stopFn: () => void): VisualHandle;
  /** Stop the active visual (restores the default background). */
  stopVisual(): void;
  /** The active visual's id, or null. */
  currentVisualId(): string | null;
}

// ════════════════════════════════════════════════════════════════════════════
// Input — the host pointer / keyboard / viewport SOURCE.
// ════════════════════════════════════════════════════════════════════════════

// ── Viewport ──────────────────────────────────────────────────────────────────

/** Viewport dimensions in CSS pixels. */
export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

// ── Pointer (drag) ──────────────────────────────────────────────────────────

/** Position + motion snapshot during a drag operation. All fields are numbers. */
export interface DragPoint {
  /** Current pointer position (CSS px, viewport origin). */
  readonly x: number;
  readonly y: number;
  /** Delta from start position (CSS px). */
  readonly dx: number;
  readonly dy: number;
  /** Position where the gesture began. */
  readonly startX: number;
  readonly startY: number;
}

/** Options for {@link PointerSource.beginDrag}. */
export interface DragOpts {
  /** Numeric pointerId from the SynthEvent the chrome's onPointerDown received. */
  pointerId: number;
  /** Starting position from the SynthEvent (CSS px). */
  startX: number;
  startY: number;
  /** Movement threshold before the drag fires onStart. Default 3. */
  thresholdPx?: number;
  /**
   * Optional snap grid (CSS px). When set the reported x/y snap to the nearest
   * cell boundary (mirrors v1 snapCell / _ref wireMarquee snapping).
   */
  snapPx?: number;
  /**
   * Called once the threshold is exceeded — before the first onMove. Use to
   * initiate visual drag chrome. Not called if the gesture is cancelled before
   * the threshold.
   */
  onStart?(p: DragPoint): void;
  /** Called for every pointermove after the threshold. */
  onMove(p: DragPoint): void;
  /** Called on pointerup. `p` is the final position. */
  onEnd(p: DragPoint): void;
  /** Called on pointercancel — treat as if the drag never happened. */
  onCancel?(): void;
}

// ── Keyboard broker ───────────────────────────────────────────────────────────

/**
 * What app key handlers receive — plain frozen data, no DOM references. The
 * engine projects a raw KeyboardEvent into this shape before calling any
 * handler. The exposed fields mirror the KeyboardEvent properties apps need for
 * shortcut matching; nothing with .ownerDocument / .view / .target is included.
 * This is the ONLY shape that crosses the host→compartment seam for keyboard.
 */
export interface KeyEvent {
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
}

// ── The host input SOURCES ────────────────────────────────────────────────────
//
// The platform exposes the irreducible global pointer / keyboard / viewport
// SOURCES — nothing more. POLICY built on them lives ABOVE the platform in the
// agnostic layer: the keyboard broker's handler stack + per-window routing
// (js/runtime/input/keyboard-broker.ts), and the rubber-band marquee composed
// from beginDrag + the inert Marquee widget (js/ui) by its consumer (the
// desktop). There is deliberately NO `InputHost`/`WindowingHost` SERVICE — those
// abstractions are agnostic js/runtime policy, not platform interfaces.

/** The host viewport SOURCE — current size + resize subscription. */
export interface ViewportSource {
  /** Current viewport size (CSS px). */
  size(): ViewportSize;
  /** Register a resize callback; returns a cancel fn. `cb` gets a frozen size. */
  onResize(cb: (s: ViewportSize) => void): () => void;
}

/**
 * The host pointer SOURCE — the raw drag gesture (window-level pointermove/up)
 * plus the titlebar-drag hit-test. The hit-test is a POINTER concern: the
 * platform reads which window a titlebar pointer-down is over (a key→el registry
 * PRIVATE to the DOM impl, js/platform/dom/windowing/windows.ts) and routes the
 * drag DECISIONS back through the agnostic {@link DragBridge} — keyed by a plain
 * instanceKey string, so no el or event crosses. (This is the host floor the old
 * `WindowingHost` service wrapped; the WM POLICY itself is agnostic js/runtime.)
 */
export interface PointerSource {
  /** Begin a pointer drag session. Returns a cancel fn (tears down listeners). */
  beginDrag(opts: DragOpts): () => void;
  /** Wire the titlebar-drag hit-test → the agnostic WM's drag decisions. */
  installDragBridge(b: DragBridge): void;
  /** Drop a window from the drag-hit-test registry (on close), by instanceKey. */
  unregister(key: string): void;
  /** Test/reset hook — clears the registry + any in-flight drag. */
  _resetForTest(): void;
}

/** The host keyboard SOURCE — the capture-phase keydown stream + a text-input probe. */
export interface KeyboardSource {
  /** Subscribe to the global capture-phase keydown stream. Each event is projected
   *  to an inert KeyEvent and passed to `cb`; returning `true` consumes it
   *  (preventDefault host-side). Returns an unsubscribe fn. The agnostic broker
   *  calls this once. */
  onKeyDown(cb: (e: KeyEvent) => boolean): () => void;
  /** True when focus is in a text input where the user is typing (activeElement read). */
  isTextInput(e?: KeyEvent): boolean;
}

// ════════════════════════════════════════════════════════════════════════════
// Windowing — per-window control handle + the document titlebar-drag hit-test.
// ════════════════════════════════════════════════════════════════════════════

/** A window frame's inline geometry — captured for the maximize round-trip. */
export interface Geometry {
  left: string;
  top: string;
  width: string;
  height: string;
}

/**
 * A window's LIVE laid-out rect (viewport coordinates, plain numbers) — the
 * inert projection of getBoundingClientRect. Placement (menus/popovers) measures
 * a window's anchor through this, never by reaching for the el. No DOM type.
 */
export interface WindowRect {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

/**
 * The DECISIONS a titlebar drag routes back to the window manager — keyed by a
 * plain instanceKey string, never an el or event (so no host object crosses).
 */
export interface DragBridge {
  shouldDrag(key: string): boolean;
  onActivate(key: string): void;
  onMoved(key: string): void;
  /** Drag committed (pointerup) — the WM reads the window's final geometry and
   *  notifies the app's onGeometryChange. Keyed by string; no host object. */
  onDropped(key: string): void;
}

/**
 * The inert per-window control handle a realized Window yields (via the spec's
 * windowControllerRef). The window-manager POLICY holds these — one per
 * instanceKey — and drives the window through them, NEVER through a raw el.
 * Every method returns a struct (Geometry/WindowRect) or void, so no host node
 * crosses the realm boundary (the WindowHandle is to a window what BoxHandle is
 * to a box). The DOM impl closes over the realized frame element.
 */
export interface WindowHandle {
  setZ(z: number): void;
  setActive(active: boolean): void;
  clearActive(): void;
  hasAttention(): boolean;
  setAttention(): void;
  clearAttention(): void;
  setDisplay(value: string): void;
  setOpacity(value: string): void;
  setBoxShadow(value: string): void;
  readGeometry(): Geometry;
  /** The window's LIVE laid-out rect (getBoundingClientRect → inert numbers). */
  measure(): WindowRect;
  applyGeometry(geo: Partial<Geometry>): void;
  /** Animate left/top to `pos` over durationMs, then strip the transition. */
  slideTo(pos: { left: number; top: number }, durationMs: number): void;
  setGripVisible(visible: boolean): void;
  isConnected(): boolean;
  offsetLeft(): number;
  offsetTop(): number;
  /** The realized titlebar's height (a sheet rests just below its parent's). */
  titlebarHeight(): number;
  /** Set the window BODY inert (a sheet's modality — the titlebar stays live). */
  setBodyInert(inert: boolean): void;
  /** The sheet reveal transform/clip — translate up behind the parent titlebar by
   *  `hiddenPx` + clip that off the top; `null` clears (reveal complete). */
  setReveal(hiddenPx: number | null): void;
  /** Is a minimize/restore FLIP in flight? (re-entrancy guard). */
  isAnimating(): boolean;
  minimizeToTaskbar(onComplete: () => void): void;
  restoreFromTaskbar(): void;
  /** Remove the frame from the document (final close teardown). */
  remove(): void;
}

// ════════════════════════════════════════════════════════════════════════════
// Platform — the assembled target + the active-platform registry.
// ════════════════════════════════════════════════════════════════════════════

/**
 * Everything a platform TARGET provides: a renderer for the primitive set + the
 * irreducible host-I/O SOURCES (pointer / keyboard / viewport). That is ALL —
 * there is no `InputHost`/`WindowingHost`/`Menu`/`Dialog` SERVICE. Those
 * abstractions are agnostic js/runtime POLICY built on these primitives (the WM
 * in js/runtime/chrome-host/window-manager, the keyboard broker in
 * js/runtime/input, menus/toasts over renderer.mountInBody). Per-window control
 * is a WindowHandle the realized Window yields; the titlebar-drag hit-test rides
 * the pointer source; the modal scrim is an agnostic body-level float. Swapping
 * this one object for a sibling target's is the whole platform swap.
 */
export interface Platform {
  readonly renderer: Renderer;
  readonly pointer: PointerSource;
  readonly keyboard: KeyboardSource;
  readonly viewport: ViewportSource;
}

let active: Platform | null = null;

/** Register the active platform — called once at boot by the target's provider. */
export function setActivePlatform(platform: Platform): void {
  active = platform;
}

/**
 * The active platform's services. Throws if boot has not provided one yet —
 * a provide*Platform() call must run before any host rendering/mechanics.
 */
export function activePlatform(): Platform {
  if (!active) {
    throw new Error("[platform] no platform registered — call provideDomPlatform() at boot first");
  }
  return active;
}
