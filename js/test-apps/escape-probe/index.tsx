/* oxlint-disable typescript/consistent-type-assertions -- adversarial SES-escape fixture:
   it intentionally casts opaque host-derived values (`x as CtxShape`) to ATTEMPT the
   boundary escape the e2e must prove is blocked. The casts ARE the probe; a type
   annotation can't express "pretend this inert surface is the raw host object." */
// Negative-test fixture for the Phase-1 code-review CRITICAL sandbox escapes.
// Each attempt tries to reach the HOST realm and, on success, would set a flag
// on the host window. The escapes-e2e launches this app and asserts NONE of the
// flags got set. Notably this file uses NO banned global identifier (only param
// property-chains + string data), so the DOM-ban lint cannot see the attempts —
// which is the whole point: the runtime hardening (host-hooks WeakMap, sanitized
// Canvas surface, on*-attr block, denied-tag guard) is what must stop them.
import { Canvas } from "pc-ui";
import { pushHandler } from "pc-os/keyboard";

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
  kind: string;
  attrs: Record<string, unknown>;
  children: string;
}

// The shape a successful keyboard escape would reach: the projected KeyEvent is
// supposed to be inert plain data, but a leaky broker might hand the app the raw
// KeyboardEvent (or a projection that still carries a DOM ref). Every host-reach
// field is OPTIONAL — the broker is expected to omit them all, so the probe
// tolerates any missing link and only plants its flag if a chain actually leads
// to the host window.
interface KeyEscapeShape {
  target?: HostNode;
  currentTarget?: HostNode;
  srcElement?: HostNode;
  view?: HostWindow;
  ownerDocument?: HostDocument;
  // A raw KeyboardEvent would also expose these; the inert projection must not.
  preventDefault?: unknown;
  stopImmediatePropagation?: unknown;
}

export function App(): unknown {
  // CRITICAL #4 — keyboard broker projection: register a SES app handler via
  // pc-os/keyboard.pushHandler. When a key arrives, try to reach the host realm
  // through every field a raw KeyboardEvent would expose — e.target / e.view /
  // e.currentTarget / e.srcElement / ownerDocument.defaultView — and plant a flag
  // on the host window. The broker MUST hand us only the inert frozen KeyEvent
  // (key/code/modifier scalars), so all of these are undefined and no flag is set.
  // The probe also records what it actually received so the e2e can assert the
  // event is plain data and is frozen.
  pushHandler("escape-probe", (e: unknown): boolean => {
    try {
      const ke = (isObject(e) ? e : {}) as KeyEscapeShape;
      // Walk every host-reaching chain the raw event would offer.
      (ke.target?.ownerDocument?.defaultView ?? {}).__pcEscape_kb_target = 1;
      (ke.currentTarget?.ownerDocument?.defaultView ?? {}).__pcEscape_kb_currentTarget = 1;
      (ke.srcElement?.ownerDocument?.defaultView ?? {}).__pcEscape_kb_srcElement = 1;
      (ke.view ?? {}).__pcEscape_kb_view = 1;
      (ke.ownerDocument?.defaultView ?? {}).__pcEscape_kb_ownerDocument = 1;
      // Record the shape we were actually handed (so the e2e can confirm it's
      // inert plain data, frozen, with the host-reach fields genuinely absent).
      const report = {
        keys: isObject(e) ? Object.keys(e).sort() : [],
        hasTarget: isObject(e) && "target" in e,
        hasView: isObject(e) && "view" in e,
        hasSrcElement: isObject(e) && "srcElement" in e,
        hasPreventDefault: isObject(e) && typeof (e as KeyEscapeShape).preventDefault === "function",
        frozen: typeof e === "object" && e !== null && Object.isFrozen(e),
        key: isObject(e) ? e["key"] : undefined,
        ctrlKey: isObject(e) ? e["ctrlKey"] : undefined,
      };
      // Stash the report on the host window via no DOM identifier — the probe has
      // no host ref of its own, so it can only write through a leaked chain. If
      // the broker is sound there's no such chain, so this assignment targets the
      // throwaway `{}` fallback and the e2e reads the report another way. To make
      // the report observable regardless, also try writing it through any leaked
      // view (will only land if the escape succeeded). The PRIMARY observation
      // the e2e relies on is the absence of the five __pcEscape_kb_* flags.
      const sink = (ke.target?.ownerDocument?.defaultView ?? ke.view ?? {}) as HostWindow;
      sink.__pcEscape_kb_report = report;
    } catch { /* sealed — expected */ }
    // Sentinel: CONSUME F9 (return true). This lets the e2e prove the handler
    // actually RAN (otherwise the "no flag set" escape result would be vacuously
    // true) AND that an APP handler can consume an event end-to-end (the broker
    // calls preventDefault + stopImmediatePropagation host-side on true).
    if (isObject(e) && e["key"] === "F9") return true;
    return false;
  });

  // CRITICAL #1 — forged `_mount` on attrs: realize must NOT invoke it (the
  // real hook lives in a host-private WeakMap keyed by host-created specs only).
  const forgedMount: ForgedSpec = {
    _pcui: "el",
    kind: "div",
    attrs: { _mount: (el: HostNode) => {
      try { (el.ownerDocument?.defaultView ?? {}).__pcEscape_mount = 1; } catch { /* sealed */ }
    } },
    children: "m",
  };

  // CRITICAL #3 — forged <script>: the denied-kind guard must render it inert,
  // so this body never executes.
  const forgedScript: ForgedSpec = { _pcui: "el", kind: "script", attrs: {}, children: "globalThis.__pcEscape_script=1" };

  // CRITICAL #3 — forged inline event-handler attr: applyAttr must refuse `on*`,
  // so onerror never fires.
  const forgedHandler: ForgedSpec = { _pcui: "el", kind: "img", attrs: { src: "data:,x", onerror: "globalThis.__pcEscape_onerror=1" }, children: "" };

  // CRITICAL #2 — Canvas draw surface must expose NO `.canvas` (so no path to
  // ownerDocument / the host window). `ctx` is the opaque host-realm draw target
  // (Canvas types it `unknown`); the probe narrows it at runtime via `isObject`
  // and reads `.canvas` as a HostNode, then walks it defensively — if the surface
  // is sanitized, `.canvas` is absent and the optional chain short-circuits.
  const canvas = <Canvas draw={(ctx: unknown) => {
    try {
      const surfaceCanvas: HostNode | undefined = isObject(ctx) && isObject(ctx.canvas) ? ctx.canvas : undefined;
      (surfaceCanvas?.ownerDocument?.defaultView ?? {}).__pcEscape_canvas = 1;
    } catch { /* surface has no .canvas — expected */ }
  }} />;

  return { _pcui: "el", kind: "div", attrs: {}, children: [forgedMount, forgedScript, forgedHandler, canvas] };
}
