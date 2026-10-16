import { ICON_LAYOUT_DEFAULTS, MENU_CARET, MENU_CARET_TRAILING } from "../widget-defaults.ts";
import { ICON_ASSETS, LUMINANCE_ICONS } from "../icon-assets.ts";
// Toolkit-owned base layer — the reset/utility-class library (base.css), the
// .px-* glyph library (icons.css), and the custom webkit scrollbar look
// (scrollbar.css), owned here as embedded verbatim text instead of separate
// css/ files, so both the DOCUMENT (light-DOM system chrome — taskbar, dock,
// menus, dialogs, desktop) and every isolated app's shadow root adopt
// exactly the SAME CSSStyleSheet instances (one parsed CSSOM each, not a
// real <link> sheet for the document plus a separately fetched-and-parsed
// copy per shadow root as before). scrollbar.css has a THIRD audience —
// content iframes — that base.css/icons.css never needed; see its own
// `SCROLLBAR_CSS` comment below for how that's covered without a fetchable
// file.
//
// tokens.css and cursors.css are deliberately NOT here — see those files:
//   - cursors.css is located at runtime BY HREF: js/cursor-paths.js scans
//     `document.styleSheets` for a sheet whose `.href` ends
//     "sdk/platform/renderer/dom/styles/cursors.css" so it can rewrite the custom cursors' relative
//     url()s to absolute (subpath hosting — https://yore.computer/, PR previews).
//     A constructed/adopted stylesheet has no `.href`, so cursors.css is a
//     hard requirement to stay a real linked file.
//   - sdk/lib/markdown.js's rendered-markdown preview runs in a sandboxed
//     iframe (a separate document) and links tokens.css by a real
//     `<link rel="stylesheet" href="sdk/platform/renderer/dom/styles/tokens.css">` — that also requires
//     tokens.css to exist as a fetchable file at that URL, independent of
//     the main document's adoptedStyleSheets (which an iframe doesn't see).
//   - tokens.css's custom properties cross the shadow boundary for free via
//     inheritance (see app-styles.js), so it never needed shadow-adoption in
//     the first place — leaving it a plain render-blocking <link> costs
//     nothing and keeps every themed color available for the very first
//     paint, with no JS-timing dependency at all.
//
// base.css, icons.css, and scrollbar.css have neither blocker, so they move
// here verbatim (byte-identical rule text — diff this file's embedded text
// against git history of sdk/platform/renderer/dom/styles/base.css / sdk/platform/renderer/dom/styles/icons.css / sdk/platform/renderer/dom/styles/scrollbar.css
// to confirm) and are exposed as shared CSSStyleSheet instances built with
// the synchronous `CSSStyleSheet.replaceSync` (no microtask hop before
// first paint).

import { absolutizeUrls } from "./css-import.ts";
import { FRAME_INACTIVE_OPACITY } from "../frame-defaults.ts";
import { NATIVE_CONTROLS_CSS } from "./native-controls-css.ts";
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
canvas#yore-screen.yore-screen-host {
  display: block;
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  margin: 0;
  padding: 0;
  border: 0;
  z-index: 0;
  /* layoutsubtree children are hit-tested; the canvas bitmap is what paints. */
  pointer-events: auto;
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

/* Permanent hosts: the DESKTOP COMPOSITE runs window fades, not CSS.
 * drawElementImage caches an element's rasterization, and an opacity that
 * ANIMATES never invalidates that cache — a fading window rasterizes at one
 * frozen alpha for the whole transition and keeps it afterwards (measured on
 * Chrome 152; not even a forced repaint, a DOM mutation or transition:none
 * refreshes it). Windows therefore stay fully opaque as elements, and the
 * intended alpha rides --yore-win-alpha, which paintScreenHost applies with
 * globalAlpha and eases (sdk/platform/renderer/dom/compositor.ts stepHostAlpha). These mirror the
 * .fade-in rules in window-frame-renderer.ts — keep the two in step. */
/* The opacity/transform reset. Every selector window-frame-renderer.ts dims with is
 * repeated here so this always outranks it — a plain
 * bare html[…] .yore-window.fade-in loses to .yore-window.fade-in.visible:not(.active)
 * on class count, which left inactive windows baking their dimming into their bitmap
 * (dimmed twice, once frozen). */
html[data-html-canvas-hosts] .yore-window.fade-in,
html[data-html-canvas-hosts] .yore-window.fade-in.visible,
html[data-html-canvas-hosts] .yore-window.fade-in.visible:not(.active),
html[data-html-canvas-hosts] .yore-window.yore-dialog.fade-in.visible:not(.active),
html[data-html-canvas-hosts] .yore-window.yore-floating-dialog.fade-in.visible:not(.active) {
  opacity: 1;
  transform: none;
  transition: background 0.2s ease;
}
/* …and the intended alpha per state, which only this file declares. */
html[data-html-canvas-hosts] .yore-window.fade-in {
  --yore-win-alpha: 0;
}
html[data-html-canvas-hosts] .yore-window.fade-in.visible {
  --yore-win-alpha: 1;
  /* Live html-in-canvas rasters the window element. CSS opacity on that
   * node freezes in the paint cache (0.4 looks identical to 1; only
   * opacity:0 culls). filter:opacity does not — measured on the hosted
   * desktop. Cube faces still use --yore-win-alpha via globalAlpha. */
  filter: opacity(var(--yore-win-alpha));
}
html[data-html-canvas-hosts] .yore-window.fade-in.visible:not(.active) {
  --yore-win-alpha: ${FRAME_INACTIVE_OPACITY};
}
/* Dialogs and Run never get .active and must not read as inactive
 * (window-frame-renderer.ts forces their opacity back to 1 for the same reason). */
html[data-html-canvas-hosts] .yore-window.yore-dialog.fade-in.visible:not(.active),
html[data-html-canvas-hosts] .yore-window.yore-floating-dialog.fade-in.visible:not(.active) {
  --yore-win-alpha: 1;
  filter: none;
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
  z-index: var(--z-desktop);
  opacity: 0;
  transition: opacity 0.3s ease;
  pointer-events: none;
}
#content > * { pointer-events: auto; }
#content.fonts-loaded { opacity: 1; }

/* Native UI (caret, autofill highlight, date picker) follows the theme. */
:root { color-scheme: light dark; }

${NATIVE_CONTROLS_CSS}

/* A blueprint glyph image (a { img } spec) is tinted by the shared filter for
   the colour scheme (img/filters.svg; Skia applies BLUEPRINT_FILTERS, built
   from the same file). Its placement is inline (glyph-painter.ts). */
.yore-blueprint-img { filter: url(../../../../../img/filters.svg#blueprint-light); }

/* Dark mode swaps the blueprint tint filter. */
@media (prefers-color-scheme: dark) {
  .yore-blueprint-img { filter: url(../../../../../img/filters.svg#blueprint-dark); }
}

/* ── Mobile defaults ─────────────────────────────────────────────────
   Inputs/textareas/buttons are sized for a fingertip by default — the
   buddies sign-on input + button were the reference. Apps that want
   the desktop compact look on mobile can still override per-scope, but
   most should just inherit these. */
html.mobile input[type="text"],
html.mobile input[type="password"],
html.mobile input[type="email"],
html.mobile input[type="search"],
html.mobile input[type="number"],
html.mobile input[type="tel"],
html.mobile input[type="url"],
html.mobile input[type="date"],
html.mobile input[type="time"],
html.mobile input[type="datetime-local"],
html.mobile input[type="month"],
html.mobile input[type="week"],
html.mobile textarea,
html.mobile select {
  font-size: 18px;
  padding: 10px 12px;
  min-height: 44px;
}
html.mobile textarea {
  min-height: 88px;
}
html.mobile button {
  font-size: 16px;
  padding: 10px 18px;
  min-height: 44px;
  line-height: 1;
}

/* Windows not on the current virtual desktop (sdk/system/desktops.js). Kept
   separate from .minimized so workspace visibility and minimize state are
   independent. */
.yore-ws-hidden {
    display: none !important;
}
`;

const ICONS_CSS = `
/* Icon-set mask helper. An inline icon sized to 1em that picks up the
   surrounding text color via \`currentColor\`. Use:
       <span class="px-icon px-play"></span>
   To add a new icon, update icon-assets.ts and add its artwork asset.

   ── Conventions ──────────────────────────────────────────────────────
   1. Icons live in img/icons/<set>/ with their license terms visible.
   2. Source preference: Pixelarticons FIRST. Reach for HackerNoon only
      when Pixelarticons doesn't have the icon you need (brand glyphs,
      B/I/U formatting, etc.). This keeps the visual language coherent.
   3. Class naming: .px-<basename>. If the same name exists in both
      libraries, the Pixelarticons one wins and the HackerNoon variant
      gets a more specific suffix (-solid, -hn, etc.).
   4. Sizing: .px-icon defaults to 1em (ICON_LAYOUT_DEFAULTS); widgets
      size it through layout state.
   5. Color: never set fill directly; rely on currentColor inherited
      from the surrounding text context.

   ── Available sets ───────────────────────────────────────────────────
   - img/icons/pixelarticons/   Pixelarticons v2.1.0 by Gerrit Halfmann
                                 (https://pixelarticons.com). 24×24,
                                 outlined pixel-art.
   - img/icons/pixelarticons/v1/  Backports from Pixelarticons v1.8.2 —
                                 same author, dropped from v2 (media
                                 transport: pause/prev/next/volume-x).
   - img/icons/hackernoon/      Pixel Icon Library by HackerNoon
                                 (https://pixeliconlibrary.com). 24×24,
                                 solid + regular + brands + purcats.
   - img/icons/yore/              In-house sprites — anything we draw
                                 ourselves. Any new custom icon belongs
                                 here, never inside one of the vendored
                                 set folders. */

.px-icon {
  display: inline-block;
  width: ${ICON_LAYOUT_DEFAULTS.width.value}em;
  height: ${ICON_LAYOUT_DEFAULTS.height.value}em;
  vertical-align: -0.125em;
  background-color: currentColor;
  mask: var(--icon) center/contain no-repeat;
  -webkit-mask: var(--icon) center/contain no-repeat;
  flex: ${ICON_LAYOUT_DEFAULTS.grow} ${ICON_LAYOUT_DEFAULTS.shrink} auto;
}

.px-icon[data-pro-icon] {
  background-color: transparent;
}
.px-icon[data-pro-icon] > canvas {
  display: block;
  width: 100%;
  height: 100%;
}

/* Menu caret — an icon-only tool button whose press opens a menu
   (aria-haspopup, from ToolButton.menu()) draws a small down-arrow in its
   bottom-right corner (clear of the centred icon), in the button's own
   colour, so hover/disabled follow the button. The open menu holds the
   button down. data-yore-menu-caret="none" (a ⋯ glyph, which already says
   "menu") withholds it. */
[data-yore-recipe="tool-button"][aria-haspopup="menu"] { position: relative; }
[data-yore-recipe="tool-button"][aria-haspopup="menu"]:not([data-yore-menu-caret="none"]):has(> .px-icon)::after {
  content: "";
  position: absolute;
  right: ${MENU_CARET.right}px;
  bottom: ${MENU_CARET.bottom}px;
  width: ${MENU_CARET.width}px;
  height: ${MENU_CARET.height}px;
  background-color: currentColor;
  mask: url(../../../../../${ICON_ASSETS[MENU_CARET.icon]}) center/contain no-repeat;
  -webkit-mask: url(../../../../../${ICON_ASSETS[MENU_CARET.icon]}) center/contain no-repeat;
  pointer-events: none;
}
/* Trailing caret — a labeled button that picks a value from a menu
   (paint.menuCaret, ToolButton.dropdown()) draws the caret after its label,
   vertically centred in the right padding the widget reserves. */
[data-yore-menu-caret="trailing"] { position: relative; }
[data-yore-menu-caret="trailing"]::after {
  content: "";
  position: absolute;
  right: ${MENU_CARET_TRAILING.right}px;
  top: calc(50% - ${MENU_CARET_TRAILING.height / 2}px);
  width: ${MENU_CARET_TRAILING.width}px;
  height: ${MENU_CARET_TRAILING.height}px;
  background-color: currentColor;
  mask: url(../../../../../${ICON_ASSETS[MENU_CARET_TRAILING.icon]}) center/contain no-repeat;
  -webkit-mask: url(../../../../../${ICON_ASSETS[MENU_CARET_TRAILING.icon]}) center/contain no-repeat;
  pointer-events: none;
}

${Object.entries(ICON_ASSETS)
  .map(
    ([name, path]) =>
      `.px-${name} { --icon: ${path.endsWith(".picon") ? "none" : `url(../../../../../${path})`}; ${LUMINANCE_ICONS.has(name) ? "mask-mode: luminance; -webkit-mask-source-type: luminance;" : ""} }`,
  )
  .join("\n")}

`;

const BASE_CSS_ABS = absolutizeUrls(BASE_CSS, `${CSS_DIR}base.css`);
const ICONS_CSS_ABS = absolutizeUrls(ICONS_CSS, `${CSS_DIR}icons.css`);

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
let icons: CSSStyleSheet | null = null;
let scrollbar: CSSStyleSheet | null = null;
const layeredBase = new Map<string, CSSStyleSheet>();
const layeredIcons = new Map<string, CSSStyleSheet>();
const layeredScrollbar = new Map<string, CSSStyleSheet>();

// The shared, unlayered base.css / icons.css / scrollbar.css sheets — built
// once, cached, and safe to adopt by reference into any number of roots (the
// document and every DOM renderer isolation root; see layeredBaseSheets in
// app-styles.js).
export function baseSheet() {
  return (base ??= buildSheet(BASE_CSS_ABS));
}
export function iconsSheet() {
  return (icons ??= buildSheet(ICONS_CSS_ABS));
}
export function scrollbarSheet() {
  return (scrollbar ??= buildSheet(SCROLLBAR_CSS));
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
export function layeredIconsSheet(layerName: string) {
  let sheet = layeredIcons.get(layerName);
  if (!sheet) {
    sheet = buildSheet(ICONS_CSS_ABS, layerName);
    layeredIcons.set(layerName, sheet);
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

// Install base.css + icons.css + scrollbar.css into the DOCUMENT — as
// <style> elements inserted BEFORE the sdk/platform/renderer/dom/styles/main.css <link>, NOT via
// document.adoptedStyleSheets, and NOT wrapped in a cascade layer. Both of
// those tempting alternatives are provably wrong: base.css's cascade
// POSITION relative to the rest of sdk/platform/renderer/dom/styles/main.css's chain is load-bearing in
// BOTH directions, so the only correct document install is the one that
// reproduces the original order exactly (unlayered, sorted before every
// other document sheet). Cascade order follows a sheet's DOCUMENT POSITION,
// not its insertion time, so inserting before the main.css <link> at
// main.js-run time lands the rules in base.css's original slot even though
// main.css parsed first. The two dead ends, both caught empirically by the
// full-windows visual harness (scripts/visual/run.sh) against the pre-move
// rev — do not "simplify" back to either:
//
//   1. UNLAYERED document.adoptedStyleSheets: adopted sheets always sort
//      AFTER every <link>/@import sheet, so base.css WON every
//      equal-specificity tie it is supposed to LOSE by source order.
//      Four css/ files override base.css's `.yore-glyph` size vars with
//      equal-specificity rules (yore-start-menu, yore-properties,
//      yore-file-picker, yore-floating-dialog) — the harness flagged
//      sys-start-menu.png growing 224×340 → 224×508 (menu icons painted at
//      the 28px `.yore-glyph` default instead of the intended 16px
//      `.yore-start-icon` override). `.yore-desktop-glyph`'s override left this
//      list when sdk/platform/renderer/dom/styles/yore-desktop-icon.css itself became an adopted sheet
//      (shell-styles.ts, shell-migration epic #420 desktop phase D2) —
//      its tie against base.css's `.yore-glyph` still resolves the same way
//      (both sides are adopted sheets now; base.css's
//      installDocumentBaseSheets() runs first, at shell/main.js's very top, so
//      `.yore-desktop-glyph` still lands later in adoptedStyleSheets and
//      still wins — see shell-styles.ts's cascade-origin note).
//      `yore-properties` left the list too, when sdk/platform/renderer/dom/styles/yore-properties.css was
//      retired (shell-migration epic #420, picker-family PR-A5) — Info's
//      glyph never actually carried a `.yore-glyph` size override (the
//      classic file's own comment said so), so there was nothing to
//      preserve; properties-window.js's toolkit body just rides the
//      unmodified 28px `.yore-glyph` default.
//      `yore-quick-look` left the list too, when sdk/platform/renderer/dom/styles/yore-quick-look.css was
//      retired (shell-migration epic #420, picker-family PR-A7) — Quick
//      Look's HUD is now sdk/gui toolkit widgets on a Surface-based
//      backdrop; its header/detection-card glyph size vars are set inline
//      (`el.style.setProperty("--yore-glyph-icon", …)`) on the widget's own
//      element instead of via a css/ file, so there's no adopted-sheet tie
//      left to fight base.css's `.yore-glyph` default.
//
//   2. WRAPPED in `@layer` (so it always loses to unlayered rules): now
//      base.css also lost the fights it must WIN on SPECIFICITY —
//      yore-window.css's `yore-window { opacity: 0 }` (0-0-1, the fade-in
//      rest state) outranked base.css's layered `.fade-in.visible
//      { opacity: 1 }` (0-2-0), so every yore-window on the desktop
//      stayed permanently invisible (the harness shot 3 of 78 windows;
//      the rest reported "target not painted, opacity=0").
//
// icons.css originally sat near the END of main.css's chain (after the
// yore-*.css files); hoisting it up next to base.css is safe — verified: no
// other file in the chain declares an equal-specificity rule for any
// selector icons.css declares (all cross-file .px-* references are
// compound/higher-specificity selectors), so icons.css's relative order
// never decided a cascade fight.
//
// scrollbar.css joined the two above in the shell-migration epic #420
// close-out. Its original main.css slot sat right after cursors.css, ahead of every
// other yore-*.css file — hoisting it up here too is safe for the same reason
// icons.css's hoist was: verified (grep of every css/ file + sdk/gui/*.ts)
// that nothing else in the chain declares an equal-specificity rule for
// `::-webkit-scrollbar`/the semantic thin-scrollbar marker and descendants — the one
// compound near-miss, sdk/platform/renderer/dom/styles/yore-path-bar.css's
// `.yore-path-bar-crumb-scroll::-webkit-scrollbar`, out-specifies the bare
// pseudo-element regardless of source order, so it was never a real tie.
//
// Timing: main.js is a module script, so this runs after sdk/platform/renderer/dom/styles/main.css is
// already applied but before the app builds any DOM — the desktop is
// 100% JS-built, so nothing that uses base.css/icons.css/scrollbar.css
// classes can paint before this runs.
export function installDocumentBaseSheets() {
  const anchor = document.querySelector(
    'link[rel="stylesheet"][href$="sdk/platform/renderer/dom/styles/main.css"]',
  );
  const make = (cssText: string) => {
    const el = document.createElement("style");
    el.textContent = cssText;
    return el;
  };
  const els = [make(BASE_CSS_ABS), make(ICONS_CSS_ABS), make(SCROLLBAR_CSS)];
  if (anchor) anchor.before(...els);
  else document.head.prepend(...els); // defensive — index.html always links main.css
}
