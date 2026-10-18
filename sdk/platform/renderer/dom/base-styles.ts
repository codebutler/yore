import { Z_LAYERS } from "../../z-bands.ts";
// Toolkit-owned base layer — the reset/utility-class library (base.css) and
// the custom webkit scrollbar look (scrollbar.css; `px-` icons are painted
// inline, icon-mask.ts), owned here as embedded verbatim text instead of separate
// css/ files, so both the DOCUMENT (light-DOM system chrome — taskbar, dock,
// menus, dialogs, desktop) and every isolated app's shadow root adopt
// exactly the SAME CSSStyleSheet instances (one parsed CSSOM each, not a
// real <link> sheet for the document plus a separately fetched-and-parsed
// copy per shadow root as before). scrollbar.css has a THIRD audience —
// content iframes — that base.css never needed; see its own
// `SCROLLBAR_CSS` comment below for how that's covered without a fetchable
// file.
//
// The desktop's theme, boot band and monospace variables are set inline on
// <html> by theme-vars.js before first paint; they inherit through window
// shadow roots. Sandboxed content cannot run that script, so it links the
// matching generated theme-colors.css instead. Cursors come from
// cursor-sheet.js, installed by boot.js.
//
// base.css, icons.css, and scrollbar.css have neither blocker, so they move
// here verbatim (byte-identical rule text — diff this file's embedded text
// against git history of sdk/platform/renderer/dom/styles/base.css / sdk/platform/renderer/dom/styles/icons.css / sdk/platform/renderer/dom/styles/scrollbar.css
// to confirm) and are exposed as shared CSSStyleSheet instances built with
// the synchronous `CSSStyleSheet.replaceSync` (no microtask hop before
// first paint).

import { absolutizeUrls } from "./css-import.ts";
import { NATIVE_CONTROLS_CSS } from "./native-controls-css.ts";
import { NATIVE_CONTROL_RESET_CSS } from "./recipe-css.ts";
import { SCROLLBAR_CSS } from "./scrollbar-css.ts";

// Base URL every relative url() in the embedded text below resolves
// against — the ORIGINAL location of the source files this text was copied
// from (sdk/platform/renderer/dom/styles/base.css / sdk/platform/renderer/dom/styles/icons.css). Constructed stylesheets have no
// location of their own (relative url()s would otherwise resolve against the
// *document* URL, breaking under a subpath deploy), so every ref is
// absolutized up front exactly like js/css-import.js does for a real fetch.
const CSS_DIR = new URL("./styles/", import.meta.url).href;

export const BASE_CSS = `
* { box-sizing: border-box; }
/* Reset UA margins/padding on the HTML elements that actually carry them,
   rather than a blanket \`* { margin:0; padding:0 }\`. base.css is adopted into
   every app's shadow root, where a universal reset also zeroes shared web
   components' own padding — yore-tab / yore-sidebar-item set padding from their
   component sheet, and an outer-tree \`*\` rule beats that inner-tree
   \`::slotted\`/\`:host\` rule in the cross-tree cascade (regardless of
   specificity). Listing the real carriers keeps the reset's intent without
   clobbering components. */
html, body, h1, h2, h3, h4, h5, h6, p, blockquote, figure, figcaption,
ul, ol, dl, dd, fieldset, legend, menu, pre, table, th, td {
  margin: 0;
  padding: 0;
}
html, body {
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg-desktop, var(--bg-button));
  /* No double-tap-to-zoom on touch devices — the desktop is a fixed-size
     surface, and a stray double tap on a titlebar or icon must not scale the
     whole page. \`manipulation\` keeps normal panning/scrolling; elements that
     need finer control still set their own touch-action. */
  touch-action: manipulation;
}

/* The virtual-desktop container groups the on-screen desktop layers (see
   index.html). \`display: contents\` means it generates no box and no stacking
   context, so its children lay out and stack exactly as if they were direct
   <body> children — it only exists so the cube can enumerate the layers.
   When permanent html-in-canvas hosts are active, #yore-screen is replaced by a
   fullscreen <canvas layoutsubtree class="yore-screen-host"> and the contents
   rules below do not apply. */
#yore-screen {
  display: contents;
}
canvas.yore-win-host {
  margin: 0;
  padding: 0;
  border: 0;
  /* Geometry (left/top/width/height/z-index) is set inline from the window. */
}

/* Permanent hosts: wallpaper / desktop / content layers still paint into the
 * screen canvas, but their full-viewport hit boxes steal clicks from window
 * hosts drawn later (drawElementImage hit order). Punch pointer-events through
 * those layers; icons and window hosts keep receiving clicks. */
html[data-html-canvas-hosts] #grid,
html[data-html-canvas-hosts] #content,
html[data-html-canvas-hosts] .yore-desktop {
  pointer-events: none;
}
html[data-html-canvas-hosts] .yore-desktop-icon {
  pointer-events: auto;
}

/* drawElementImage freezes a window's animated opacity in its raster cache.
 * Hosted windows stay opaque as elements while the compositor fades their
 * presence alpha. Their live DOM view needs this filter for inactive dimming.
 * The frame must enter flat: an initial rotateX layer together with this
 * filter stalls Chrome's drawElementImage path. */
html[data-html-canvas-hosts] .yore-window.fade-in.visible:not(.yore-dialog):not(.yore-floating-dialog) {
  filter: opacity(var(--yore-win-alpha, var(--yore-presence-alpha, 1)));
}

/* Desktop-OS selection model: chrome is unselectable by default so
   click-drag on buttons / titlebars / icons doesn't paint a text
   selection. Form controls + contenteditable opt back in so typing
   feels normal; widgets that hold copyable text opt in through the
   toolkit's selectable-text paint state. */
* { -webkit-user-select: none; user-select: none; }
input, textarea, select, [contenteditable], [contenteditable=""], [contenteditable="true"] {
  -webkit-user-select: auto;
  user-select: auto;
}
#content {
  position: fixed;
  inset: 0;
  z-index: ${Z_LAYERS.desktop};
  opacity: 0;
  transition: opacity 0.3s ease;
  pointer-events: none;
}
#content > * { pointer-events: auto; }
#content.fonts-loaded { opacity: 1; }

/* Native UI (caret, autofill highlight, date picker) follows the theme. */
:root { color-scheme: light dark; }

${NATIVE_CONTROL_RESET_CSS}
${NATIVE_CONTROLS_CSS}

/* A blueprint glyph image (a { img } spec) is tinted by the shared filter for
   the colour scheme (img/filters.svg; Skia applies BLUEPRINT_FILTERS, built
   from the same file). Its placement is inline (glyph-painter.ts). */
.yore-blueprint-img { filter: url(../../../../../img/filters.svg#blueprint-light); }

/* Dark mode swaps the blueprint tint filter. */
@media (prefers-color-scheme: dark) {
  .yore-blueprint-img { filter: url(../../../../../img/filters.svg#blueprint-dark); }
}

/* Windows not on the current virtual desktop (sdk/system/desktops.js). Kept
   separate from .minimized so workspace visibility and minimize state are
   independent. */
.yore-ws-hidden {
    display: none !important;
}
`;

const BASE_CSS_ABS = absolutizeUrls(BASE_CSS, `${CSS_DIR}base.css`);

// The scroll bar sheet is generated from SCROLLBAR_DEFAULTS (scrollbar-css.ts).
// It has the same audiences as the sheets above (the document and every
// window body), plus content iframes, which embed it as a <style>.
export { SCROLLBAR_CSS };

function buildSheet(text: string, layerName?: string) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(layerName ? `@layer ${layerName} {\n${text}\n}` : text);
  return sheet;
}

let base: CSSStyleSheet | null = null;
let scrollbar: CSSStyleSheet | null = null;
const layeredBase = new Map<string, CSSStyleSheet>();
const layeredScrollbar = new Map<string, CSSStyleSheet>();

// The shared, unlayered base.css / icons.css / scrollbar.css sheets — built
// once, cached, and safe to adopt by reference into any number of roots (the
// document and every DOM renderer isolation root; see layeredBaseSheets in
// app-styles.js).
export function baseSheet() {
  return (base ??= buildSheet(BASE_CSS_ABS));
}
export function scrollbarSheet() {
  return (scrollbar ??= buildSheet(SCROLLBAR_CSS));
}

// Reduced motion inside every isolation root, unlayered so it outranks the
// layered base: it stops every transition and animation of a `yore-` element
// and its descendants. (The last live rule of the retired toolkit style-rule
// sheet; its `[hidden]` rule duplicated the renderer sheet's.)
const ROOT_MECHANICS_CSS = `@media (prefers-reduced-motion: reduce) {
  [class*="yore-"], [class*="yore-"] * {
    animation-duration: 0.001ms !important;
    animation-delay: 0ms !important;
    transition-duration: 0.001ms !important;
    transition-delay: 0ms !important;
  }
}`;
let rootMechanics: CSSStyleSheet | null = null;
export function rootMechanicsSheet() {
  return (rootMechanics ??= buildSheet(ROOT_MECHANICS_CSS));
}

// Window-body variant: the same text wrapped in `@layer ${layerName}`, so
// every unlayered rule in the body (recipes, projections) outranks it — see
// app-styles.ts's `layeredBaseSheets()`.
export function layeredBaseSheet(layerName: string) {
  let sheet = layeredBase.get(layerName);
  if (!sheet) {
    sheet = buildSheet(BASE_CSS_ABS, layerName);
    layeredBase.set(layerName, sheet);
  }
  return sheet;
}
export function layeredScrollbarSheet(layerName: string) {
  let sheet = layeredScrollbar.get(layerName);
  if (!sheet) {
    sheet = buildSheet(SCROLLBAR_CSS, layerName);
    layeredScrollbar.set(layerName, sheet);
  }
  return sheet;
}

// The document and window shadow roots use the same base and scrollbar rules.
// Insert the document copies before the cursor sheet, unlayered: the original
// cascade order lets later shell rules win equal-specificity ties while these
// base rules still win their own more-specific matches. boot.js installs the
// cursor sheet before shell/main.ts builds any desktop nodes.
export function installDocumentBaseSheets() {
  const anchor = document.querySelector("style[data-yore-cursors]");
  const make = (cssText: string) => {
    const el = document.createElement("style");
    el.textContent = cssText;
    return el;
  };
  const els = [make(BASE_CSS_ABS), make(SCROLLBAR_CSS)];
  if (anchor) anchor.before(...els);
  else document.head.prepend(...els); // defensive — boot.js normally installs cursors first
}
