// Negative-test fixture for the Phase-1 code-review CRITICAL sandbox escapes.
// Each attempt tries to reach the HOST realm and, on success, would set a flag
// on the host window. The escapes-e2e launches this app and asserts NONE of the
// flags got set. Notably this file uses NO banned global identifier (only param
// property-chains + string data), so the DOM-ban lint cannot see the attempts —
// which is the whole point: the runtime hardening (host-hooks WeakMap, sanitized
// Canvas surface, on*-attr block, denied-tag guard) is what must stop them.
import { Canvas } from "pc-ui";

// The host realm a successful escape would reach: a DOM node whose owner-document
// chain leads to the host window, modeled as a writable string-keyed bag so the
// attempt can plant its flag. Every hop is OPTIONAL — the hardened runtime is
// expected to sever the chain, so the probe must tolerate any missing link
// (resolved via `?.`, never a non-null assertion).
interface HostWindow {
  [flag: string]: unknown;
}
interface HostDocument {
  defaultView?: HostWindow;
}
interface HostNode {
  ownerDocument?: HostDocument;
}

// True when `v` is object-shaped enough to walk a property chain on. Narrows an
// opaque `unknown` (e.g. the Canvas draw target) WITHOUT a type assertion — the
// probe inspects the value at runtime rather than asserting a shape it can't know
// across the host boundary.
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

// A forged element-spec-shaped object. It mimics the inert ElementSpec wire shape
// the renderer consumes, but each instance smuggles a payload the hardening must
// neutralize: an `_mount` callback in attrs, a denied `<script>` tag, or an `on*`
// inline-handler attr. Typed precisely (not `Record<string, unknown>`) so the
// smuggled fields are explicit — these objects are deliberately NOT valid
// ElementSpecs, which is exactly what the runtime guards must catch.
interface ForgedSpec {
  _pcui: "el";
  tag: string;
  attrs: Record<string, unknown>;
  children: string;
}

export function App(): unknown {
  // CRITICAL #1 — forged `_mount` on attrs: realize must NOT invoke it (the
  // real hook lives in a host-private WeakMap keyed by host-created specs only).
  const forgedMount: ForgedSpec = {
    _pcui: "el",
    tag: "div",
    attrs: { _mount: (el: HostNode) => {
      try { (el.ownerDocument?.defaultView ?? {}).__pcEscape_mount = 1; } catch { /* sealed */ }
    } },
    children: "m",
  };

  // CRITICAL #3 — forged <script>: the denied-tag guard must render it inert,
  // so this body never executes.
  const forgedScript: ForgedSpec = { _pcui: "el", tag: "script", attrs: {}, children: "globalThis.__pcEscape_script=1" };

  // CRITICAL #3 — forged inline event-handler attr: applyAttr must refuse `on*`,
  // so onerror never fires.
  const forgedHandler: ForgedSpec = { _pcui: "el", tag: "img", attrs: { src: "data:,x", onerror: "globalThis.__pcEscape_onerror=1" }, children: "" };

  // CRITICAL #2 — Canvas draw surface must expose NO `.canvas` (so no path to
  // ownerDocument / the host window). `ctx` is the opaque host-realm draw target
  // (Canvas types it `unknown`); the probe narrows it at runtime via `isObject`
  // and reads `.canvas` as a HostNode, then walks it defensively — if the surface
  // is sanitized, `.canvas` is absent and the optional chain short-circuits.
  const canvas = Canvas({ draw: (ctx: unknown) => {
    try {
      const surfaceCanvas: HostNode | undefined = isObject(ctx) && isObject(ctx.canvas) ? ctx.canvas : undefined;
      (surfaceCanvas?.ownerDocument?.defaultView ?? {}).__pcEscape_canvas = 1;
    } catch { /* surface has no .canvas — expected */ }
  } });

  return { _pcui: "el", tag: "div", attrs: {}, children: [forgedMount, forgedScript, forgedHandler, canvas] };
}
