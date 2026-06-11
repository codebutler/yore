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

const stack = [];

// Push a handler onto the stack. Returns an unregister function — call it
// when the component closes. The optional `name` is for debugging only
// (visible in window.__kbStack()).
export function pushHandler(name, handler) {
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
// the target has been RETARGETED to the shadow host (cb-window/cb-body) and
// an input/textarea/contenteditable inside the app — including the
// terminal's contenteditable screen — would look like a non-text element
// (typing `?` in the terminal used to open the shortcuts overlay).
export function isTextInput(e) {
  const t = e.composedPath?.()[0] ?? e.target;
  if (!t || !t.tagName) return false;
  if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return true;
  if (t.isContentEditable) return true;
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
  /** @type {any} */ (window).__kbStack = () => stack.map((s) => s.name).reverse();
}
