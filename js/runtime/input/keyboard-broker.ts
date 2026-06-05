// Keyboard broker — AGNOSTIC capture-phase keyboard POLICY (js/runtime). Owns the
// named handler stack + per-window routing + the active-window-first dispatch
// ordering (v1 js/keyboard.js + window-shortcuts.js semantics). It consumes the
// platform's keyboard SOURCE (activePlatform().input.onKeyDown — the one
// document-level capture listener that projects the raw host KeyboardEvent into a
// frozen inert KeyEvent before any handler sees it, and preventDefaults host-side
// when a handler consumes). No DOM here: the stack/dispatch is pure policy; the
// host listener + inert projection live in the platform source.
//
// Returning `true` from a handler consumes the event. App windows get per-window
// routing: a handler registered via pushWindowHandler(instanceKey, fn) is
// delivered to the ACTIVE window's handler before the global stack.
//
// Debug: `globalThis.__kbStack?.()` lists active handlers top-→-bottom.
import { activePlatform } from "/js/platform/contract/index.ts";
import type { KeyEvent } from "/js/platform/contract/input.ts";

interface KbHandler {
  name: string;
  handler: (e: KeyEvent) => boolean;
}
interface WindowHandler {
  instanceKey: string;
  handler: (e: KeyEvent) => boolean;
}

// Global handler stack (top of stack = last element = highest priority).
const stack: KbHandler[] = [];
// Per-window handlers, keyed by instanceKey. At most one active handler per
// window; a new pushWindowHandler replaces the previous one.
const windowHandlers = new Map<string, WindowHandler>();
// The active window's instanceKey getter — injected at install time by the host
// (the window-manager). A host-realm closure; never crosses into a compartment.
let _getActiveKey: (() => string | null) | null = null;

/** Push a named global handler onto the broker stack. Returns an unregister fn. */
export function pushHandler(name: string, handler: (e: KeyEvent) => boolean): () => void {
  const entry: KbHandler = { name, handler };
  stack.push(entry);
  return (): void => {
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** Register a key handler scoped to a window (served first when that window is
 *  active). Replaces any prior handler for that window. Returns an unregister fn. */
export function pushWindowHandler(
  instanceKey: string,
  handler: (e: KeyEvent) => boolean,
): () => void {
  const entry: WindowHandler = { instanceKey, handler };
  windowHandlers.set(instanceKey, entry);
  return (): void => {
    if (windowHandlers.get(instanceKey) === entry) windowHandlers.delete(instanceKey);
  };
}

/** True when there is a currently active/focused window. */
export function hasActiveWindow(): boolean {
  return (_getActiveKey?.() ?? null) !== null;
}

/** Remove a window's key handler (called when the window closes). No-op if unknown. */
export function removeWindowHandler(instanceKey: string): void {
  windowHandlers.delete(instanceKey);
}

// Dispatch one inert KeyEvent through the stack; returns true if consumed (the
// platform source preventDefaults host-side when this returns true). Active-window
// handler first (focus-priority), then the global stack top-down.
function dispatch(ke: KeyEvent): boolean {
  const activeKey = _getActiveKey?.() ?? null;
  if (activeKey) {
    const wh = windowHandlers.get(activeKey);
    if (wh) {
      try {
        if (wh.handler(ke) === true) return true;
      } catch (err) {
        console.error(`[keyboard-broker] window handler "${activeKey}" threw:`, err);
      }
    }
  }
  for (let i = stack.length - 1; i >= 0; i--) {
    try {
      if (stack[i].handler(ke) === true) return true;
    } catch (err) {
      console.error(`[keyboard-broker] handler "${stack[i].name}" threw:`, err);
    }
  }
  return false;
}

let installed = false;

/** Subscribe the broker to the platform's keyboard source (idempotent).
 *  `getActiveWindowKey` is a live-getter from the window-manager. */
export function installKeyboardBroker(getActiveWindowKey: () => string | null): void {
  _getActiveKey = getActiveWindowKey;
  if (installed) return;
  installed = true;
  activePlatform().input.onKeyDown(dispatch);
  // Debug hook: globalThis.__kbStack() lists active handlers top-to-bottom.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  (globalThis as Record<string, unknown>).__kbStack = (): string[] => [...stack].reverse().map((s) => s.name);
}
