// pc-os/keyboard — capture-phase global keyboard broker, exposed to app
// compartments via the SES module map. Ports v1 js/keyboard.js semantics:
// a single document-level capture-phase keydown listener dispatches to a stack
// of named handlers, top-of-stack first, where returning `true` consumes the
// event (preventDefault + stopImmediatePropagation).
//
// App windows get per-window routing: an app registers a handler via
// `pushWindowHandler(instanceKey, fn)` and the broker delivers keydown to the
// ACTIVE window's handler before the global stack. This satisfies v1's
// "focus-priority: topmost/active window first" contract without the app
// compartment ever touching the window-manager or the DOM.
//
// HOST REALM: the broker installs ONE document.addEventListener at
// `installKeyboardBroker()` call-time (idempotent). The module itself is
// importable headlessly (no DOM at load). Host APIs are reached via
// `globalThis.*` so the DOM-ban lint stays clean — same convention as
// pc-os/theme and pc-os/storage.
//
// SES SAFETY — inert-data contract:
// The broker NEVER passes the raw host KeyboardEvent into app compartment
// handlers. Instead it projects the event into a frozen KeyEvent plain-data
// object exposing only safe scalar fields (key, code, keyCode, ctrlKey,
// altKey, shiftKey, metaKey, repeat, isComposing). The raw event is kept
// host-side; if a handler returns `true` the broker (host-side) calls
// e.preventDefault() + e.stopImmediatePropagation() on it. This closes the
// e.target.ownerDocument.defaultView escape hatch that the raw event would
// otherwise provide.
//
// Usage (app compartment via require("pc-os/keyboard")):
//   const off = pushHandler("myapp", (e) => {
//     if (e.key === "Escape") { closeMenu(); return true; }
//   });
//   off(); // unregister when the component closes
//
//   // Inside a captureKeyboard window, register a window-scoped handler:
//   const off2 = pushWindowHandler(instanceKey, (e) => {
//     if (e.ctrlKey && e.key === "s") { save(); return true; }
//   });
//
// Host-realm callers (desktop-shell, window wiring) may call the same
// functions directly — the facade is a plain ES module, not SES-only.
//
// Debug: `globalThis.__kbStack?.()` lists active handlers top-→-bottom.

// ── Inert projection type ─────────────────────────────────────────────────────
// What app handlers receive — plain frozen data, no DOM references. The broker
// projects a raw KeyboardEvent into this shape before calling any handler.
// Exposed fields mirror the KeyboardEvent properties that apps legitimately
// need for shortcut matching; nothing with .ownerDocument / .view / .target is
// included. This is the ONLY type that crosses the host→compartment seam.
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

// The active window's instanceKey — written from the window-manager via
// `setActiveWindowKey` so the broker knows which window's handler to try first.
// We can't import window-manager directly here (it's host-realm; keyboard.ts
// is pc-os — shared between host-realm callers AND SES app compartments via the
// module map). Instead we accept a live-getter function injected at install time.
let _getActiveKey: (() => string | null) | null = null;

// ── Public API ────────────────────────────────────────────────────────────────

/** Push a named global handler onto the broker stack.
 *  Returns an unregister function — call it when the component closes.
 *  The optional `name` is for debugging only (`globalThis.__kbStack()`).
 *  The handler receives a KeyEvent (inert plain-data projection), NOT the raw
 *  KeyboardEvent — this enforces the SES isolation contract. */
export function pushHandler(name: string, handler: (e: KeyEvent) => boolean): () => void {
  const entry: KbHandler = { name, handler };
  stack.push(entry);
  return (): void => {
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** Register a key handler scoped to a specific window (identified by its
 *  instanceKey). The broker routes keydown to this handler FIRST when the
 *  given window is active. Replaces any prior handler for that window.
 *  Returns an unregister function.
 *  The handler receives a KeyEvent (inert plain-data projection), NOT the raw
 *  KeyboardEvent — this enforces the SES isolation contract. */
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

/** True when there is a currently active/focused window. Global shortcut
 *  handlers that operate on desktop state (arrow-key icon nav, etc.) should
 *  bail when this is true so they don't fire over an open app window.
 *  Safe from both host-realm and app-compartment call sites. */
export function hasActiveWindow(): boolean {
  return (_getActiveKey?.() ?? null) !== null;
}

/** True when the currently focused element is a text input where the user is
 *  typing. Global shortcut handlers that bind plain letters or space should
 *  bail early when this is true so they don't swallow editor keystrokes.
 *  Reads document.activeElement host-side (no DOM ref is needed from the
 *  caller — works with both host-realm and app-compartment call sites). */
export function isTextInput(_e?: KeyEvent): boolean {
  // Access host DOM via globalThis.* to satisfy the DOM-ban lint (same
  // convention as pc-os/theme and pc-os/storage).
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const doc = (globalThis as Record<string, unknown>)["document"] as Record<string, unknown> | undefined;
  if (!doc) return false;
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const HE = (globalThis as Record<string, unknown>)["HTMLElement"] as (new (...args: unknown[]) => object) | undefined;
  const t = doc["activeElement"];
  if (!HE || !(t instanceof HE)) return false;
  // At this point we know t is an HTMLElement; access props via bracket notation.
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
  // handler. This closes the SES escape: app code only ever sees plain data
  // (key, code, modifier flags) and cannot reach e.target / e.view /
  // e.srcElement / ownerDocument.defaultView. The raw `e` stays host-side;
  // we call e.preventDefault() + e.stopImmediatePropagation() here if a
  // handler returns true — the handler itself never touches the DOM.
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
        console.error(`[keyboard] window handler "${activeKey}" threw:`, err);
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
      console.error(`[keyboard] handler "${stack[i].name}" threw:`, err);
    }
    if (consumed) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
  }
}

// ── Host-realm installation (called once by boot, NOT at module load) ─────────

// Host-type access follows the globalThis.* convention so the DOM-ban lint
// stays clean (bare `document` is a lint-banned identifier in pc-os facades).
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

/** Install the single capture-phase document keydown listener.
 *  Idempotent — safe to call multiple times (only registers once).
 *  `getActiveWindowKey` is a live-getter from the window-manager that the
 *  host-realm boot wires in; it must never cross into a SES compartment. */
export function installKeyboardBroker(getActiveWindowKey: () => string | null): void {
  _getActiveKey = getActiveWindowKey;
  if (installed) return;
  installed = true;

  host.document?.addEventListener("keydown", (evt: Event) => {
    // The listener is registered with useCapture:true, so `evt` is a
    // KeyboardEvent. We receive it as Event here because EventListenerOrEventListenerObject
    // types the callback arg as Event; cast is required and correct.
    if (evt instanceof KeyboardEvent) dispatch(evt);
  }, true);

  // Debug hook: window.__kbStack() lists active handlers top-to-bottom in DevTools.
  host.__kbStack = (): string[] => [...stack].reverse().map((s) => s.name);
}

/** Remove a window's key handler without going through the unregister fn.
 *  Called by the window-manager when a window closes so stale entries don't
 *  accumulate. Safe to call with an unknown key (no-op). */
export function removeWindowHandler(instanceKey: string): void {
  windowHandlers.delete(instanceKey);
}
