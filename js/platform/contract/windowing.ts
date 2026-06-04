// Windowing host contract — the per-window DOM mechanics a platform target
// provides, keyed by instanceKey. The window-manager DECISION logic (focus/z/
// modality/clusters, realm-agnostic) calls the active platform's WindowingHost;
// the DOM impl is js/platform/dom/windowing/. Type-only (DOM-banned at value
// level; the HTMLElement/Document refs are erased type references).
import type { Geometry } from "/js/platform/dom/windowing/window-dom.ts";
import type { DragBridge } from "/js/platform/dom/windowing/windows.ts";

export type { Geometry } from "/js/platform/dom/windowing/window-dom.ts";
export type { DragBridge } from "/js/platform/dom/windowing/windows.ts";

/** Per-window DOM mechanics: geometry, z-order, scrim, animation, drag bridge. */
export interface WindowingHost {
  register(key: string, el: HTMLElement): void;
  unregister(key: string): void;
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
