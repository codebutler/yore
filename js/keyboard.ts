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
// time; sdk/system/dialog.js's alert/confirm/prompt/custom pushes its "yore-dialog"
// handler once the dialog finishes mounting; the platform renderer's
// `hostModal` pushes its "modal-host" handler at mount too, but registered
// AFTER dialog.js's own push so it sits UNDER it on the stack (the modal
// host's dismiss is the fallback, not the first responder); plain app-level
// handlers (a game's pause menu) sit at the bottom since they're always
// already open before anything transient stacks on top. So a menu opened
// from inside an open modal dialog pops the menu on the first Esc and the
// dialog on the second — see sdk/gui/internal/floating-layer.ts for the paired z-band
// contract.

import type { KeySample } from "../sdk/platform/input.ts";
import { desktopEnvironment } from "../sdk/system/environment/internal/ui-environment.ts";
import { registerKeyboardBroker } from "../sdk/platform/keyboard.ts";
import type { KeyboardRegistrationOptions } from "../sdk/platform/keyboard.ts";
import { setDevHook } from "../sdk/platform/dev-hooks.ts";

type KeyHandler = (e: KeySample) => boolean | void;

const stack: { name: string; handler: KeyHandler }[] = [];

// Push a handler onto the stack. Returns an unregister function — call it
// when the component closes. The optional `name` is for debugging only
// (visible in window.__kbStack()).
export function pushHandler(
  name: string,
  handler: KeyHandler,
  options?: KeyboardRegistrationOptions,
) {
  const entry = { name, handler };
  const unregister = desktopEnvironment().services.keyboard.push(
    name,
    (event) => {
      if (event.kind !== "down") return;
      try {
        return handler(event);
      } catch (error) {
        console.error(`[keyboard] handler "${name}" threw:`, error);
      }
    },
    options,
  );
  stack.push(entry);
  return () => {
    unregister();
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
  };
}

// True when the focused surface is something the user is typing into and
// global shortcuts should yield. The platform input host resolves this across
// shadow roots before handing the closed sample to program code.
export function isTextInput(e: KeySample): boolean {
  return e.inText;
}

// Debug hook — `window.__kbStack()` in DevTools lists currently-active
// handlers from top (first to receive) to bottom. The browser-facing property
// is installed by the typed platform dev-hook registry.
setDevHook("__kbStack", () => stack.map((s) => s.name).reverse());

registerKeyboardBroker(pushHandler);
