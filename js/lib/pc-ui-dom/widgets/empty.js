// Empty — pc-ui widget. The OS "nothing here yet" placeholder for empty
// lists / search-result panes / settings sections. Absorbed from the
// former <cb-empty> custom-element + css/cb-empty.css pair: the element
// tag survives as an inert marker so existing per-app CSS selectors
// (`cb-empty.glyphs-empty { … }`, `cb-empty.swap-empty { … }`) keep
// matching, but the chrome stamping + styling now live here.
//
// Public API:
//   Empty({
//     variant?: "default" | "overlay", // overlay = absolute-fill the parent
//     size?: "sm" | "md" | "lg",       // md is default
//     text?: any,                      // string or () => string (reactive)
//     hidden?: any,                    // hide the placeholder
//     ...passthroughs (className/ref/id/...)
//   }, ...children)                    // children render in place of `text`
//
// Variants:
//   default — inline italic placeholder, sits in flow.
//   overlay — absolute-positions to fill its (relative) parent and
//             centers the content. Today's `data-overlay` attribute.
//
// Direct DOM users (Internals' `el("cb-empty", "mon-empty", "…")`,
// Glyphs' `document.createElement("cb-empty")`) get the default chrome
// via the globally-injected CSS + the constructable sheet exposed by
// `emptySheet()` (adopted into every app shadow root by app-styles.js).
// Same dual-publish pattern as cb-window's chromeSheet.

import { h } from "../renderer.js";
import { injectGlobalCss } from "../inject-global.js";

// ── Global chrome CSS ───────────────────────────────────────────────
// Verbatim port of css/cb-empty.css, with :host rules rewritten to the
// `cb-empty` tag selector since there's no per-element shadow anymore.
// Selectors are kept attribute-shaped (`[data-overlay]`, `[hidden]`,
// `[data-size="lg"]`) so the widget can flip variants without touching
// class names, and apps can still target the tag from their own sheet.

const EMPTY_CSS = `
cb-empty {
  display: block;
  font-style: italic;
  color: rgb(var(--c-fg) / 0.55);
  text-align: center;
  padding: 18px 14px;
  font-size: 13px;
  pointer-events: none;
}

/* Size scale — md is the default (no attribute set). sm trims padding +
   font; lg bumps both for splash-style empty states. */
cb-empty[data-size="sm"] {
  padding: 10px 10px;
  font-size: 12px;
}
cb-empty[data-size="lg"] {
  padding: 28px 18px;
  font-size: 15px;
}

/* Overlay variant — sit on top of a sibling (typically a cb-table or a
   list) and center the message inside the available space. Parent must
   be \`position: relative\` (or any positioned value). */
cb-empty[data-overlay] {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
}

/* \`hidden\` rule sits last on purpose — equal specificity to
   [data-overlay], so source order decides the winner. */
cb-empty[hidden] { display: none; }
`;

// Inject globally so any light-DOM `<cb-empty>` gets the chrome (today
// no app builds outside a shadow, but the dual-publish keeps the rules
// reachable from anywhere a developer might surface the tag).
injectGlobalCss(EMPTY_CSS);

// Constructable sheet for shadow-root adoption — app-styles.js adopts
// this into every app's shadow root alongside the chromeSheet so the
// direct-createElement consumers (Internals, Glyphs) get the same
// styling inside their isolated app windows. Built lazily so headless
// `bun test` environments (no CSSStyleSheet constructor) don't pay the
// parse cost.
let _emptySheet = null;
export function emptySheet() {
  if (_emptySheet) return _emptySheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(EMPTY_CSS);
  } catch {
    sheet.replace(EMPTY_CSS).catch(() => {});
  }
  _emptySheet = sheet;
  return _emptySheet;
}

// ── Widget ───────────────────────────────────────────────────────────

/**
 * @param {{
 *   variant?: "default" | "overlay",
 *   size?: "sm" | "md" | "lg",
 *   text?: any,
 *   hidden?: any,
 *   overlay?: boolean,
 *   className?: any,
 *   class?: any,
 *   ref?: any,
 *   id?: any,
 * } | undefined} props
 */
export function Empty(props, ...children) {
  const {
    variant,
    size,
    text,
    hidden,
    overlay,
    className,
    class: classAlias,
    ref,
    ...rest
  } = props || {};
  // Back-compat: the original widget accepted `overlay: true` as a
  // shorthand. Map it through to the new variant axis so the API still
  // works without forcing every consumer to migrate at once.
  const isOverlay = variant === "overlay" || overlay === true;
  return h(
    "cb-empty",
    {
      class: className ?? classAlias,
      hidden,
      "data-overlay": isOverlay ? "1" : undefined,
      "data-size": size && size !== "md" ? size : undefined,
      text,
      ref,
      ...rest,
    },
    ...children,
  );
}
