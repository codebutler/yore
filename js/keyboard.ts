// Global keyboard event broker. One window-level capture-phase listener
// dispatches to a stack of handlers — top of stack gets first crack. Handlers
// return true to consume the event (preventDefault + stop further handlers).
//
// Why a broker:
//   Every game, menu, and Amp used to register their own keydown
//   listener on `window`, then guess at coordination ("if snake is active,
//   don't handle space"). That doesn't scale — every new component had to
//   know about every other component. With the broker, opening a transient
//   thing (context menu, modal) just pushes onto the stack and naturally
//   wins. Closing pops. Order of events follows visibility, not registration.
//
// Usage:
//   const off = pushHandler('desktop-menu', (e) => {
//     if (e.key === 'Escape') { closeMenu(); return true; }
//   });
//   // …later, when the thing closes:
//   off();
//
// ── This broker is the single Escape arbiter — no native <dialog> involved ──
// There is no native <dialog> anywhere in the codebase (epic #420 dialogs
// PR2 deleted the last showModal() call), so there's no browser-native
// dialog-close algorithm to race against or suppress with preventDefault().
// This stack IS the entire Escape story. Layers push in the order they open,
// so LIFO naturally mirrors visual stacking: a menu/popover/listbox pushes at open
// time; js/dialog.js's alert/confirm/prompt/custom pushes its "yore-dialog"
// handler once the dialog finishes mounting; js/window-manager/dialog-host.js's
// `hostModal` pushes its "modal-host" handler at mount too, but registered
// AFTER dialog.js's own push so it sits UNDER it on the stack (the modal
// host's dismiss is the fallback, not the first responder); plain app-level
// handlers (a game's pause menu) sit at the bottom since they're always
// already open before anything transient stacks on top. So a menu opened
// from inside an open modal dialog pops the menu on the first Esc and the
// dialog on the second — see sdk/gui/floating-layer.ts for the paired z-band
// contract.

import type { KeySample } from "../sdk/platform/dom.ts";
import { registerKeyboardBroker } from "../sdk/platform/keyboard.ts";

type KeyHandler = (e: KeyboardEvent) => boolean | void;

const stack: { name: string; handler: KeyHandler }[] = [];

// Push a handler onto the stack. Returns an unregister function — call it
// when the component closes. The optional `name` is for debugging only
// (visible in window.__kbStack()).
export function pushHandler(name: string, handler: KeyHandler) {
  const entry = { name, handler };
  stack.push(entry);
  return () => {
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
  };
}

// True when the focused element is something the user is typing into and
// global shortcuts should yield. Handlers that bind plain letters/space
// should early-bail when this is true.
//
// Must inspect composedPath()[0], not e.target: app bodies render inside a
// shadow root, so by the time the event reaches this window-level listener
// the target has been RETARGETED to the shadow host (yore-window/yore-body) and
// an input/textarea/contenteditable inside the app — including the
// terminal's contenteditable screen — would look like a non-text element
// (typing `?` in the terminal used to open the shortcuts overlay).
// Accepts real events AND the synthetic `{ key, … }` objects several
// callers feed through the broker — anything without composedPath/target
// simply reports false, same as before the TS conversion.
export function isTextInput(e: KeyboardEvent): boolean;
export function isTextInput(e: KeySample): boolean;
export function isTextInput(e: unknown): boolean;
export function isTextInput(e: unknown) {
  // KeySample already has inText built in
  if ("inText" in (e as Partial<KeySample>)) {
    return (e as KeySample).inText;
  }

  const ev = e as Partial<Event>;
  const t = ev.composedPath?.()[0] ?? ev.target;
  if (!(t instanceof Element)) return false;
  if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return true;
  if (t instanceof HTMLElement && t.isContentEditable) return true;
  return false;
}

// Single global listener in the capture phase so we run BEFORE any direct
// window/document listeners other modules may still have. Walks the stack
// top-down; first handler returning true consumes.
window.addEventListener(
  "keydown",
  (e) => {
    for (let i = stack.length - 1; i >= 0; i--) {
      let consumed = false;
      try {
        consumed = stack[i].handler(e) === true;
      } catch (err) {
        console.error('[keyboard] handler "' + stack[i].name + '" threw:', err);
      }
      if (consumed) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
    }
  },
  true,
);

// Debug hook — `window.__kbStack()` in DevTools lists currently-active
// handlers from top (first to receive) to bottom.
if (typeof window !== "undefined") {
  (window as unknown as { __kbStack: () => string[] }).__kbStack = () =>
    stack.map((s) => s.name).reverse();
}

registerKeyboardBroker((name, handler) =>
  pushHandler(name, (event) =>
    handler({
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
    }),
  ),
);
