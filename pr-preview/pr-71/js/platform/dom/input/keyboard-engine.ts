// Keyboard engine (DOM target) — capture-phase global keyboard broker.
//
// Ports v1 js/keyboard.js semantics: a single document-level capture-phase
// keydown listener dispatches to a stack of named handlers, top-of-stack first,
// where returning `true` consumes the event (preventDefault +
// stopImmediatePropagation). App windows get per-window routing: a handler
// registered via pushWindowHandler(instanceKey, fn) is delivered to the ACTIVE
// window's handler before the global stack.
//
// The pc-os/keyboard facade delegates here via activePlatform().input. HOST
// realm (DOM allowed). The broker installs ONE document.addEventListener at
// installKeyboardBroker() call-time (idempotent).
//
// SES SAFETY — inert-data contract (preserved verbatim from the facade):
// The broker NEVER passes the raw host KeyboardEvent into app handlers. It
// projects the event into a frozen KeyEvent plain-data object exposing only safe
// scalar fields. The raw event is kept host-side; if a handler returns `true`
// the broker (host-side) calls e.preventDefault() + e.stopImmediatePropagation().
// This closes the e.target.ownerDocument.defaultView escape hatch.
//
// Debug: `globalThis.__kbStack?.()` lists active handlers top-→-bottom.
import type { KeyEvent } from "/js/platform/contract/input.ts";

// Project a live KeyboardEvent into an inert frozen KeyEvent. Called host-side
// in dispatch() — the raw event never leaves this module.
function projectEvent(e: KeyboardEvent): KeyEvent {
  return Object.freeze({
    key: e.key,
    code: e.code,
    keyCode: e.keyCode,
    ctrlKey: e.ctrlKey,
    altKey: e.altKey,
    shiftKey: e.shiftKey,
    metaKey: e.metaKey,
    repeat: e.repeat,
    isComposing: e.isComposing,
  });
}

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

// Per-window handlers, keyed by instanceKey. Each window can have at most one
// active key handler; a new pushWindowHandler replaces the previous one.
const windowHandlers = new Map<string, WindowHandler>();

// The active window's instanceKey getter — injected at install time by the host
// (the window-manager). It is a host-realm closure; it never crosses into a SES
// compartment.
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

/** True when the focused element is a text input where the user is typing.
 *  Reads document.activeElement host-side. */
export function isTextInput(_e?: KeyEvent): boolean {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const doc = (globalThis as Record<string, unknown>)["document"] as Record<string, unknown> | undefined;
  if (!doc) return false;
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const HE = (globalThis as Record<string, unknown>)["HTMLElement"] as (new (...args: unknown[]) => object) | undefined;
  const t = doc["activeElement"];
  if (!HE || !(t instanceof HE)) return false;
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const el = t as Record<string, unknown>;
  const tag = el["tagName"];
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el["isContentEditable"]) return true;
  return false;
}

// ── Internal dispatch ─────────────────────────────────────────────────────────

function dispatch(e: KeyboardEvent): void {
  // Project the raw host event into an inert frozen KeyEvent BEFORE calling any
  // handler. App code only ever sees plain data and cannot reach e.target /
  // e.view / ownerDocument.defaultView. The raw `e` stays host-side; we call
  // e.preventDefault() + e.stopImmediatePropagation() here if a handler returns
  // true — the handler itself never touches the DOM.
  const ke = projectEvent(e);

  // 1. Active-window handler first (focus-priority, like v1 window-shortcuts.js).
  const activeKey = _getActiveKey?.() ?? null;
  if (activeKey) {
    const wh = windowHandlers.get(activeKey);
    if (wh) {
      let consumed = false;
      try {
        consumed = wh.handler(ke) === true;
      } catch (err) {
        console.error(`[keyboard-engine] window handler "${activeKey}" threw:`, err);
      }
      if (consumed) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
    }
  }

  // 2. Global stack, top-down (last pushed = first served).
  for (let i = stack.length - 1; i >= 0; i--) {
    let consumed = false;
    try {
      consumed = stack[i].handler(ke) === true;
    } catch (err) {
      console.error(`[keyboard-engine] handler "${stack[i].name}" threw:`, err);
    }
    if (consumed) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
  }
}

// ── Host-realm installation (called once by boot, NOT at module load) ─────────

interface KeyboardHost {
  document?: {
    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ): void;
  };
  __kbStack?: () => string[];
}
// oxlint-disable-next-line typescript/consistent-type-assertions
const host = globalThis as KeyboardHost;

let installed = false;

/** Install the single capture-phase document keydown listener. Idempotent.
 *  `getActiveWindowKey` is a live-getter from the window-manager that the
 *  host-realm boot wires in; it must never cross into a SES compartment. */
export function installKeyboardBroker(getActiveWindowKey: () => string | null): void {
  _getActiveKey = getActiveWindowKey;
  if (installed) return;
  installed = true;

  host.document?.addEventListener("keydown", (evt: Event) => {
    if (evt instanceof KeyboardEvent) dispatch(evt);
  }, true);

  // Debug hook: window.__kbStack() lists active handlers top-to-bottom in DevTools.
  host.__kbStack = (): string[] => [...stack].reverse().map((s) => s.name);
}

/** Remove a window's key handler without going through the unregister fn. Safe
 *  to call with an unknown key (no-op). */
export function removeWindowHandler(instanceKey: string): void {
  windowHandlers.delete(instanceKey);
}
