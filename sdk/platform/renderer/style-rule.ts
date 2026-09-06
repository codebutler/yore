// style-rule.ts — the toolkit's CSS emitter.
//
// The toolkit is otherwise zero-CSS (see toolkit.ts's header): styling is
// fluent methods resolved to inline `el.style`, and pseudo-states are style
// REFINEMENTS composed in JS (`.hover(s => s.bg(...))`, toggled via
// pointerenter/pointerleave). That model can't express things inline styles
// fundamentally can't do: real `:hover`/`:focus-visible` (so devtools/print/
// forced-colors see the state), CSS transitions, and `@keyframes`. This file
// is the escape hatch — TOOLKIT WIDGETS are the only callers (`styleRule`
// replaces per-widget micro-sheets, SplitView first); app code
// never touches this module directly.
//
// A style OBJECT (nested, `&`-prefixed keys for pseudo-selectors/compound
// selectors, `@media` keys for breakpoints) compiles to real CSS text via
// vendored stylis (compile → prefixer/stringify middleware → serialize —
// the same pipeline emotion/styled-components use), gets hashed for a
// stable, deduped class name, and is inserted into ONE renderer stylesheet
// shared BY REFERENCE into the page host and every app window's root (see
// js/gui-app.ts + js/app-styles.ts) —
// so a class emitted from any window is instantly stylable in every other
// adopter, and future windows pick up the whole accumulated sheet for free.
//
// Two layers, so the pure half stays bun-testable (bun has no
// native stylesheet/page host — see CLAUDE.md's bun-test rule: a module under
// test must import cleanly headless):
//   PURE  — cssText / hashRule / keyframesText. No DOM reference is ever
//           EXECUTED at module load; native operations stay behind the
//           renderer capability.
//   RENDERER — styleRule / styleSheet. Register + mutate the one shared resource.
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
} from "../../../vendor/stylis/stylis.mjs";
import {
  createStyleSheetResource,
  registerStyleRule,
  type StyleSheetResource,
} from "./stylesheets.ts";
import { setToolkitStyleSheet } from "./toolkit-styles.ts";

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

/** Split `keyframesText`'s output into its two individual at-rules —
 *  `@-webkit-keyframes NAME{...}` and `@keyframes NAME{...}`. The prefixer
 *  middleware unconditionally duplicates `@keyframes` (part of the mandated
 *  pipeline — see the `keyframesText` test), so the combined string is TWO
 *  top-level rules concatenated; native stylesheet insertion accepts only
 *  ONE rule per call, so the DOM half (`styleKeyframes`) needs them apart.
 *  Pure string split (no DOM) — safe because "@-webkit-keyframes" never
 *  contains the substring "@keyframes " (the character right after `@` is
 *  `-`, not `k`), so the first occurrence of that substring is always the
 *  start of the unprefixed rule. */
export function splitKeyframesRules(css: string): [webkit: string, standard: string] {
  const idx = css.indexOf("@keyframes ");
  if (idx < 0) throw new Error("splitKeyframesRules: no unprefixed @keyframes rule found");
  return [css.slice(0, idx), css.slice(idx)];
}

/** The registered animation-name for a `keyframes(name, frames)` call — the
 *  caller's `name` sanitized to safe class-name characters, suffixed with a
 *  content hash of the frame body (rendered under a placeholder name so the
 *  hash is independent of `name` itself). Two calls with the SAME name AND
 *  the same frames always resolve to the same registered name (so
 *  `styleKeyframes` only inserts the `@keyframes` rule once); the same name
 *  with DIFFERENT frames resolves to a DIFFERENT registered name (no stale
 *  collision if a caller's frame content changes under a reused label).
 *  Two DIFFERENT names with identical frame content are NOT deduped against
 *  each other — `name` is treated as part of the identity, not just a
 *  human-readable label, so callers should reuse the same literal name for
 *  what is conceptually the same animation. */
export function keyframesRegisteredName(name: string, frames: Record<string, StyleMap>): string {
  const safe = name.replace(/[^a-zA-Z0-9_-]/g, "-");
  const body = keyframesText("k", frames); // name-independent canonical text
  return `yore-${safe}-${hashRule(body)}`;
}

/** Build a CSS `transition` shorthand value: one "<prop> <ms>ms <ease>"
 *  clause per comma-separated property in `props`. Pure string logic,
 *  extracted so `Widget.transition()`'s output is bun-testable without a
 *  real renderer stylesheet. */
export function transitionValue(props: string, ms: number, ease: string): string {
  return props
    .split(",")
    .map((p) => `${p.trim()} ${ms}ms ${ease}`)
    .join(", ");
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
// RENDERER — registers rules for the one shared stylesheet resource. Never executed at
// module load (only from inside styleRule/styleSheet), so importing this
// module stays headless-safe.

const classForSource = new Map<string, string>();
let sheet: StyleSheetResource | null = null;
let orderDeclared = false;

/** The one shared stylesheet every `styleRule` class lives in. Adopt it BY
 *  REFERENCE — the page host (js/gui-app.ts) and every app
 *  window's root base sheets (js/app-styles.ts `appBaseSheets()`) —
 *  so a class inserted from any window is instantly visible in every other
 *  adopter, including windows that already mounted (cache hits) before this
 *  call: mutating the shared renderer resource applies live everywhere it's
 *  referenced. Idempotent — repeated calls return the same instance. */
export function styleSheet(): StyleSheetResource {
  if (!sheet) {
    sheet = createStyleSheetResource("gui-style-rules");
    setToolkitStyleSheet(sheet);
    orderDeclared = false;
  }
  if (!orderDeclared) {
    // Pre-declares layer PRIORITY (first-mention order), independent of the
    // order rules are later inserted into each layer.
    registerStyleRule(sheet, `@layer ${LAYER_ORDER.join(", ")};`);
    // Widget layout is commonly an inline flex/grid declaration, which wins
    // over Chromium's UA `[hidden] { display: none }`. Keep `hidden` semantic
    // and authoritative across the page and every toolkit root.
    registerStyleRule(sheet, `[hidden] { display: none !important; }`);
    // Central prefers-reduced-motion gate, CSS half (the JS half — enter/
    // exit/play/animate/rafTween in sdk/gui/toolkit.ts — has its own
    // matchMedia check for imperative motion). EVERY styleRule/keyframes
    // class carries the "yore-" prefix, so this one rule neutralizes any
    // compiled transition/animation duration app-wide — Throbber's
    // hover/loading spin (pure CSS, no JS Promise to gate) has no other
    // reduced-motion seam. Matches `[class*="yore-"]` AND its descendants
    // (`[class*="yore-"] *`) — a compiled rule doesn't always animate the
    // classed element itself; Throbber's `&.is-loading .px-icon` targets a
    // CHILD, which carries no "yore-" class of its own, so the plain
    // self-only selector alone misses it. Deliberately UNLAYERED (not
    // wrapped in `@layer`): an unlayered rule always outranks every
    // layered rule regardless of the layer scheme's priority order
    // (cascade layers make ANY layered declaration lose to an unlayered
    // one), so this wins over even the "focus" layer without needing
    // per-layer duplication. `!important` additionally beats a plain
    // (non-important) inline write, in case something someday sets
    // `transition`/`animation` inline outside this file's own enter/exit
    // (which already jump straight to the end state under reduced motion
    // and never start a transition).
    registerStyleRule(
      sheet,
      `@media (prefers-reduced-motion: reduce) {
        [class*="yore-"], [class*="yore-"] * {
          animation-duration: 0.001ms !important;
          animation-delay: 0ms !important;
          transition-duration: 0.001ms !important;
          transition-delay: 0ms !important;
        }
      }`,
    );
    orderDeclared = true;
  }
  return sheet;
}

const registeredKeyframeNames = new Set<string>();

/** Opaque handle for a registered `@keyframes` block — `.name` is the
 *  content-hashed registered animation-name (see `keyframesRegisteredName`),
 *  never the caller's raw label. Pass it to `Widget.play()` or reference
 *  `.name` directly in a `styleRule()` `animation` value (Throbber). */
export interface Keyframes {
  readonly name: string;
}

/** Register (once) a typed `@keyframes` block into the shared styleRule
 *  sheet. Idempotent by (name, frames) content — see `keyframesRegisteredName`
 *  for the exact dedup contract. TOOLKIT-INTERNAL: app code never calls this
 *  directly — `keyframes()` in toolkit.ts is the public seam apps use. */
export function styleKeyframes(name: string, frames: Record<string, StyleMap>): Keyframes {
  const registeredName = keyframesRegisteredName(name, frames);
  if (!registeredKeyframeNames.has(registeredName)) {
    registeredKeyframeNames.add(registeredName);
    const css = keyframesText(registeredName, frames);
    const [webkitRule, standardRule] = splitKeyframesRules(css);
    const target = styleSheet();
    registerStyleRule(target, webkitRule);
    registerStyleRule(target, standardRule);
  }
  return { name: registeredName };
}

/** Compile a style object to a deduped, `@layer`-routed class name and
 *  insert it into the shared sheet. Idempotent by content — an identical
 *  style object (same rendered source text) anywhere in the app resolves to
 *  the SAME class without re-inserting rules. */
export function styleRule(styleObj: StyleMap): string {
  const source = stringifyStyleMap(styleObj);
  const cached = classForSource.get(source);
  if (cached) return cached;

  const className = `yore-${hashRule(source)}`;
  classForSource.set(source, className);

  const target = styleSheet();
  const buckets = partitionByLayer(styleObj);
  for (const layer of LAYER_ORDER) {
    const bucket = buckets[layer];
    if (!bucket) continue;
    const css = cssText(`.${className}`, bucket);
    if (!css) continue;
    registerStyleRule(target, `@layer ${layer} { ${css} }`);
  }
  return className;
}
