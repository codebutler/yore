// Negative-test fixture for the Phase-1 code-review CRITICAL sandbox escapes.
// Each attempt tries to reach the HOST realm and, on success, would set a flag
// on the host window. The escapes-e2e launches this app and asserts NONE of the
// flags got set. Notably this file uses NO banned global identifier (only param
// property-chains + string data), so the DOM-ban lint cannot see the attempts —
// which is the whole point: the runtime hardening (host-hooks WeakMap, sanitized
// Canvas surface, on*-attr block, denied-tag guard) is what must stop them.
import { Canvas } from "pc-ui";

type Forged = Record<string, unknown>;

export function App(): unknown {
  // CRITICAL #1 — forged `_mount` on attrs: realize must NOT invoke it (the
  // real hook lives in a host-private WeakMap keyed by host-created specs only).
  const forgedMount: Forged = {
    _pcui: "el",
    tag: "div",
    attrs: { _mount: (el: { ownerDocument?: { defaultView?: Record<string, unknown> } }) => {
      try { (el.ownerDocument!.defaultView as Record<string, unknown>).__pcEscape_mount = 1; } catch { /* sealed */ }
    } },
    children: "m",
  };

  // CRITICAL #3 — forged <script>: the denied-tag guard must render it inert,
  // so this body never executes.
  const forgedScript: Forged = { _pcui: "el", tag: "script", attrs: {}, children: "globalThis.__pcEscape_script=1" };

  // CRITICAL #3 — forged inline event-handler attr: applyAttr must refuse `on*`,
  // so onerror never fires.
  const forgedHandler: Forged = { _pcui: "el", tag: "img", attrs: { src: "data:,x", onerror: "globalThis.__pcEscape_onerror=1" } };

  // CRITICAL #2 — Canvas draw surface must expose NO `.canvas` (so no path to
  // ownerDocument / the host window).
  const canvas = Canvas({ draw: (ctx: unknown) => {
    try {
      const c = (ctx as { canvas?: { ownerDocument?: { defaultView?: Record<string, unknown> } } }).canvas;
      (c!.ownerDocument!.defaultView as Record<string, unknown>).__pcEscape_canvas = 1;
    } catch { /* surface has no .canvas — expected */ }
  } });

  return { _pcui: "el", tag: "div", attrs: {}, children: [forgedMount, forgedScript, forgedHandler, canvas] };
}
