// style-rule.ts — the toolkit's CSS emitter.
//
// The toolkit is otherwise zero-CSS (see toolkit.ts's header): styling is
// fluent methods resolved to inline `el.style`, and pseudo-states are style
// REFINEMENTS composed in JS (`.hover(s => s.bg(...))`, toggled via
// pointerenter/pointerleave). That model can't express things inline styles
// fundamentally can't do: real `:hover`/`:focus-visible` (so devtools/print/
// forced-colors see the state), CSS transitions, and `@keyframes`. This file
// is the escape hatch — TOOLKIT WIDGETS are the only callers (`styleRule`
// replaces the per-widget `rootCss` micro-sheets, SplitView first); app code
// never touches this module directly.
//
// A style OBJECT (nested, `&`-prefixed keys for pseudo-selectors/compound
// selectors, `@media` keys for breakpoints) compiles to real CSS text via
// vendored stylis (compile → prefixer/stringify middleware → serialize —
// the same pipeline emotion/styled-components use), gets hashed for a
// stable, deduped class name, and is inserted into ONE constructable
// stylesheet shared BY REFERENCE into `document.adoptedStyleSheets` and
// every app window's shadow root (see js/gui-app.ts + js/app-styles.js) —
// so a class emitted from any window is instantly stylable in every other
// adopter, and future windows pick up the whole accumulated sheet for free.
//
// Two layers, so the pure half stays bun-testable (bun has no
// CSSStyleSheet/document — see CLAUDE.md's bun-test rule: a module under
// test must import cleanly headless):
//   PURE  — cssText / hashRule / keyframesText. No DOM reference is ever
//           EXECUTED at module load; `CSSStyleSheet`/`document` only appear
//           inside functions the pure tests never call.
//   DOM   — styleRule / styleSheet. Construct + mutate the one shared sheet.
//
// Layer scheme (mandatory — later toolkit work depends on this priority
// order being fixed from the start): a rule's declarations are routed into
// named CSS `@layer`s so a hover rule always beats a plain one, a press rule
// always beats hover, etc., REGARDLESS of source order (cascade layers make
// priority a function of layer declaration order, not rule position) —
//   base < groupHover < hover < press < selected < focusWithin < focus
// Plain (non-nested) properties go in `base`. A nested `&`-key is routed by
// matching a marker substring against the ordered table below (first match
// wins); anything that matches no marker (structural nesting like
// `&::before` or `&.some-class`) stays in `base` since it isn't a stateful
// pseudo-class. `@media`-keyed blocks stay in `base` too (they wrap
// declarations, not a state).

import {
  compile,
  serialize,
  stringify,
  middleware,
  prefixer,
} from "../../vendor/stylis/stylis.mjs";

// ---------------------------------------------------------------------------
// PURE — no DOM reference is ever *executed* here; safe to `bun test`.

export type StyleValue = string | number;
export interface StyleMap {
  [key: string]: StyleValue | StyleMap;
}

export type Layer =
  | "base"
  | "groupHover"
  | "hover"
  | "press"
  | "selected"
  | "focusWithin"
  | "focus";

// Fixed priority order — lowest to highest. The `@layer` statement declaring
// this order is inserted once, before any rule, so priority never depends on
// insertion order of the rules themselves.
export const LAYER_ORDER: readonly Layer[] = [
  "base",
  "groupHover",
  "hover",
  "press",
  "selected",
  "focusWithin",
  "focus",
];

// First-match-wins marker table. Checked against the nested key's own text
// (e.g. `"&:hover"`, `"&.is-selected"`, `"&:where(.group):hover &"`).
const LAYER_MARKERS: readonly [string, Layer][] = [
  [".group:hover", "groupHover"],
  [":hover", "hover"],
  [":active", "press"],
  [".is-selected", "selected"],
  ["[data-selected", "selected"],
  [":focus-within", "focusWithin"],
  [":focus-visible", "focus"],
  [":focus", "focus"],
];

function layerForKey(key: string): Layer {
  for (const [marker, layer] of LAYER_MARKERS) {
    if (key.includes(marker)) return layer;
  }
  return "base";
}

// camelCase → kebab-case for convenience (`borderLeft` → `border-left`).
// Keys that already look like CSS (contain `-`), custom properties (`--foo`),
// or nesting/at-rule keys (`&...`, `@...`) pass through untouched.
function cssPropName(key: string): string {
  if (key.startsWith("--") || key.startsWith("&") || key.startsWith("@") || key.includes("-")) {
    return key;
  }
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

// Recursively render a style object into stylis SOURCE text (declarations +
// literal `&`/`@media` nesting) — stylis's `compile()` resolves the nesting
// itself, so this stays a dumb, order-preserving stringify.
function stringifyStyleMap(obj: StyleMap): string {
  let out = "";
  for (const [key, value] of Object.entries(obj)) {
    if (value !== null && typeof value === "object") {
      out += `${key}{${stringifyStyleMap(value)}}`;
    } else {
      out += `${cssPropName(key)}:${value};`;
    }
  }
  return out;
}

const compileMiddleware = middleware([prefixer, stringify]);

/** Serialize a (possibly nested, `&`/`@media`-bearing) style object into
 *  flat CSS text scoped under `selector` — the pure half of the pipeline,
 *  used directly by tests and internally by `styleRule` per @layer bucket. */
export function cssText(selector: string, styleObj: StyleMap): string {
  const source = `${selector}{${stringifyStyleMap(styleObj)}}`;
  return serialize(compile(source), compileMiddleware);
}

/** Stable short hash (djb2, base36) of arbitrary text — used to derive a
 *  deterministic class name from a style object's rendered source text, so
 *  the identical style anywhere in the app always maps to the identical
 *  class (dedup) without a global counter. */
export function hashRule(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 33) ^ text.charCodeAt(i);
  }
  // >>> 0 folds the signed 32-bit result into an unsigned base for base36.
  return (hash >>> 0).toString(36);
}

/** Serialize a typed `@keyframes` block: `frames` maps a keyframe selector
 *  ("0%", "50%", "100%", "from", "to") to its style object — never a raw CSS
 *  string, so keyframe content goes through the same object-authoring path
 *  as everything else. */
export function keyframesText(name: string, frames: Record<string, StyleMap>): string {
  let body = "";
  for (const [step, styleObj] of Object.entries(frames)) {
    body += `${step}{${stringifyStyleMap(styleObj)}}`;
  }
  const source = `@keyframes ${name}{${body}}`;
  return serialize(compile(source), compileMiddleware);
}

// Split a style object's top-level keys into per-layer buckets. Plain
// (non-nested) properties collect into `base`; each nested `&`/`@media` key
// is routed by `layerForKey` (at-rule keys always resolve to `base`).
function partitionByLayer(styleObj: StyleMap): Partial<Record<Layer, StyleMap>> {
  const buckets: Partial<Record<Layer, StyleMap>> = {};
  const baseProps: StyleMap = {};
  for (const [key, value] of Object.entries(styleObj)) {
    const isNesting = key.startsWith("&") || key.startsWith("@");
    if (!isNesting) {
      baseProps[key] = value as StyleValue;
      continue;
    }
    const layer = key.startsWith("@") ? "base" : layerForKey(key);
    const bucket = (buckets[layer] ??= {});
    bucket[key] = value;
  }
  if (Object.keys(baseProps).length) {
    buckets.base = { ...baseProps, ...buckets.base };
  }
  return buckets;
}

// ---------------------------------------------------------------------------
// DOM — constructs/mutates the one shared CSSStyleSheet. Never executed at
// module load (only from inside styleRule/styleSheet), so importing this
// module stays headless-safe.

const classForSource = new Map<string, string>();
let sheet: CSSStyleSheet | null = null;
let orderDeclared = false;

/** The one shared stylesheet every `styleRule` class lives in. Adopt it BY
 *  REFERENCE — `document.adoptedStyleSheets` (js/gui-app.ts) and every app
 *  window's shadow root base sheets (js/app-styles.js `appBaseSheets()`) —
 *  so a class inserted from any window is instantly visible in every other
 *  adopter, including windows that already mounted (cache hits) before this
 *  call: mutating an adopted CSSStyleSheet applies live everywhere it's
 *  referenced. Idempotent — repeated calls return the same instance. */
export function styleSheet(): CSSStyleSheet {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    orderDeclared = false;
  }
  if (!orderDeclared) {
    // Pre-declares layer PRIORITY (first-mention order), independent of the
    // order rules are later inserted into each layer.
    sheet.insertRule(`@layer ${LAYER_ORDER.join(", ")};`, sheet.cssRules.length);
    orderDeclared = true;
  }
  return sheet;
}

/** Compile a style object to a deduped, `@layer`-routed class name and
 *  insert it into the shared sheet. Idempotent by content — an identical
 *  style object (same rendered source text) anywhere in the app resolves to
 *  the SAME class without re-inserting rules. */
export function styleRule(styleObj: StyleMap): string {
  const source = stringifyStyleMap(styleObj);
  const cached = classForSource.get(source);
  if (cached) return cached;

  const className = `tk-${hashRule(source)}`;
  classForSource.set(source, className);

  const target = styleSheet();
  const buckets = partitionByLayer(styleObj);
  for (const layer of LAYER_ORDER) {
    const bucket = buckets[layer];
    if (!bucket) continue;
    const css = cssText(`.${className}`, bucket);
    if (!css) continue;
    target.insertRule(`@layer ${layer} { ${css} }`, target.cssRules.length);
  }
  return className;
}
