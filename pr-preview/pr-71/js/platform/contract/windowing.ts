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

/** Per-window DOM mechanics: geometry, z-order, scrim, animation, drag bridge. */
export interface WindowingHost {
  register(key: string, el: HTMLElement): void;
  unregister(key: string): void;
  /** The realized frame for a window, or null — the one place el is handed back
   *  out (host-realm callers only; the WM policy struct never holds it). */
  hostEl(key: string): HTMLElement | null;
  setZ(key: string, z: number): void;
  setActive(key: string, active: boolean): void;
  clearActive(key: string): void;
  hasAttention(key: string): boolean;
  setAttention(key: string): void;
  clearAttention(key: string): void;
  setDisplay(key: string, value: string): void;
  setOpacity(key: string, value: string): void;
  setBoxShadow(key: string, value: string): void;
  readGeometry(key: string): Geometry | null;
  /** The window's LIVE laid-out rect (getBoundingClientRect → inert numbers), or
   *  null when not registered. Placement measures an anchor window through this. */
  measure(key: string): WindowRect | null;
  applyGeometry(key: string, geo: Partial<Geometry>): void;
  slideWindowTo(key: string, pos: { left: number; top: number }, durationMs: number): void;
  setGripVisible(key: string, visible: boolean): void;
  isConnected(key: string): boolean;
  offsetLeft(key: string): number;
  offsetTop(key: string): number;
  pushScrim(id: string, parentKey: string | null, z: number, onDismiss?: () => void): void;
  popScrim(id: string): void;
  installDragBridge(b: DragBridge, doc: Document): void;
  isAnimating(key: string): boolean;
  minimizeToTaskbar(key: string, onComplete: () => void): void;
  restoreFromTaskbar(key: string): void;
  /** Test/reset hook — clears the registry, scrims, in-flight drag + anim. */
  _resetForTest(): void;
}
