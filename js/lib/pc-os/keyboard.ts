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

interface KbHandler {
  name: string;
  handler: (e: KeyboardEvent) => boolean;
}

interface WindowHandler {
  instanceKey: string;
  handler: (e: KeyboardEvent) => boolean;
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
 *  The optional `name` is for debugging only (`globalThis.__kbStack()`). */
export function pushHandler(name: string, handler: (e: KeyboardEvent) => boolean): () => void {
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
 *  Returns an unregister function. */
export function pushWindowHandler(
  instanceKey: string,
  handler: (e: KeyboardEvent) => boolean,
): () => void {
  const entry: WindowHandler = { instanceKey, handler };
  windowHandlers.set(instanceKey, entry);
  return (): void => {
    if (windowHandlers.get(instanceKey) === entry) windowHandlers.delete(instanceKey);
  };
}

/** True when the focused element is a text input where the user is typing.
 *  Global shortcut handlers that bind plain letters or space should bail early
 *  when this is true so they don't swallow editor keystrokes. */
export function isTextInput(e: KeyboardEvent): boolean {
  // Access HTMLElement via globalThis.* to satisfy the DOM-ban lint (the same
  // convention used by pc-os/theme and pc-os/storage for host-DOM access).
  // We avoid naming 'HTMLElement' in any type position — the linter flags bare
  // identifiers even in `typeof HTMLElement` type queries. Cast through unknown.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const HE = (globalThis as Record<string, unknown>)["HTMLElement"] as (new (...args: unknown[]) => object) | undefined;
  const t = e.target;
  if (!HE || !(t instanceof HE)) return false;
  // At this point we know t is an HTMLElement; access props via bracket notation.
  const el = t as Record<string, unknown>;
  const tag = el["tagName"];
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el["isContentEditable"]) return true;
  return false;
}

// ── Internal dispatch ─────────────────────────────────────────────────────────

function dispatch(e: KeyboardEvent): void {
  // 1. Active-window handler first (focus-priority, like v1 window-shortcuts.js).
  const activeKey = _getActiveKey?.() ?? null;
  if (activeKey) {
    const wh = windowHandlers.get(activeKey);
    if (wh) {
      let consumed = false;
      try {
        consumed = wh.handler(e) === true;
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
      consumed = stack[i].handler(e) === true;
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
