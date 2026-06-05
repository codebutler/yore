// Windowing host contract — the per-window DOM mechanics a platform target
// provides, keyed by instanceKey. The window-manager DECISION logic (focus/z/
// modality/clusters, realm-agnostic) calls the active platform's WindowingHost;
// the DOM impl is js/platform/dom/windowing/. Type-only (DOM-banned at value
// level; the HTMLElement/Document refs are erased type references). These payload
// types are DEFINED here (the contract owns its vocabulary; the DOM impl imports
// them — the arrow points dom → contract, never back).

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

/**
 * The residual windowing SERVICE — the SHARED, not-per-window host concerns: the
 * key→el registry (so the drag hit-test / scrim / hostEl callers can resolve a
 * frame), the modal scrim, the document drag hit-test, and the sheet slide.
 * Per-window control (z/active/geometry/measure/minimize/…) is NOT here — it
 * lives on the WindowHandle a realized Window yields. Type-only (DOM-banned at
 * value level; HTMLElement/Document refs are erased type references).
 */
export interface WindowingHost {
  register(key: string, el: HTMLElement): void;
  unregister(key: string): void;
  /** The realized frame for a window, or null — the one place el is handed back
   *  out (host-realm callers only; the WM policy struct never holds it). */
  hostEl(key: string): HTMLElement | null;
  /** Slide a window's left/top to `pos` over durationMs (sheet → parent). */
  slideWindowTo(key: string, pos: { left: number; top: number }, durationMs: number): void;
  pushScrim(id: string, parentKey: string | null, z: number, onDismiss?: () => void): void;
  popScrim(id: string): void;
  installDragBridge(b: DragBridge): void;
  /** Test/reset hook — clears the registry, scrims, in-flight drag. */
  _resetForTest(): void;
}
