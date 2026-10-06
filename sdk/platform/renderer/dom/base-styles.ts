import { SLIDER_DEFAULTS } from "../slider-defaults.ts";
import { PROGRESS_INDETERMINATE_RECIPE } from "../progress-defaults.ts";
import { CHECK_CONTROL_DEFAULTS } from "../check-control-defaults.ts";
import { GLYPH_DEFAULTS, GLYPH_BADGE_ASSETS, GLYPH_SYNC_PERIOD_MS } from "../glyph-layout.ts";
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

// Base URL every relative url() in the embedded text below resolves
// against — the ORIGINAL location of the source files this text was copied
// from (sdk/platform/renderer/dom/styles/base.css / sdk/platform/renderer/dom/styles/icons.css). Constructed stylesheets have no
// location of their own (relative url()s would otherwise resolve against the
// *document* URL, breaking under a subpath deploy), so every ref is
// absolutized up front exactly like js/css-import.js does for a real fetch.
const CSS_DIR = new URL("./styles/", import.meta.url).href;

const BASE_CSS = `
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
  /* Default UI typeface for everything in the desktop chrome. Form
     controls, buttons, etc. already declare 'VT323' explicitly; this
     baseline catches any app content that doesn't set its own font
     (e.g. Glyphs tile names, status bars) so apps don't fall through
     to the browser default. Apps that want a different typeface (Notes
     editor, Write's contenteditable, narrative #content paragraphs)
     override locally. */
  font-family: 'VT323', monospace;
  font-size: 14px;
  letter-spacing: 0.03em;
  color: rgb(var(--c-fg) / 0.9);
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
html[data-html-canvas-hosts] #vignette,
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
 * .fade-in rules in sdk/gui/window-surface.ts — keep the two in step. */
/* The opacity/transform reset. Every selector window-surface.ts dims with is
 * repeated here so this always outranks it — a plain
 * bare html[…] .yore-window.fade-in loses to .yore-window.fade-in.visible:not(.active)
 * on class count, which left inactive windows baking 0.92 into their bitmap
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
  --yore-win-alpha: 0.92;
}
/* Dialogs and Run never get .active and must not read as inactive
 * (window-surface.ts forces their opacity back to 1 for the same reason). */
html[data-html-canvas-hosts] .yore-window.yore-dialog.fade-in.visible:not(.active),
html[data-html-canvas-hosts] .yore-window.yore-floating-dialog.fade-in.visible:not(.active) {
  --yore-win-alpha: 1;
  filter: none;
}


/* Desktop-OS selection model: chrome is unselectable by default so
   click-drag on buttons / titlebars / icons doesn't paint a text
   selection. Form controls + contenteditable opt back in so typing
   feels normal. A handful of components are always-copyable display
   surfaces — .yore-statusbar (footers everywhere), .yore-notify (transient
   notification toasts), .yore-dialog-body (alert/confirm/prompt copy) — they
   opt back in here so individual call sites don't have to. Anything
   else with copyable text (chat logs, mail previews, internals panes)
   opts in via .yore-selectable. */
* { -webkit-user-select: none; user-select: none; }
input, textarea, select, [contenteditable], [contenteditable=""], [contenteditable="true"] {
  -webkit-user-select: auto;
  user-select: auto;
}
.yore-statusbar, .yore-statusbar *,
.yore-notify, .yore-notify *,
.yore-selectable, .yore-selectable * {
  -webkit-user-select: text;
  user-select: text;
}

canvas#grid { position: fixed; top: 0; left: 0; z-index: var(--z-background); }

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

#content p, #content h2 {
  border-radius: 0;
  padding: 10px 10px;
}
#content p {
  font-family: 'Cairo', sans-serif;
  font-size: 18px;
  font-weight: 400;
  line-height: 30px;
  margin-top: 10px;
  text-align: left;
  cursor: var(--cursor-text);
  color: rgb(var(--c-fg) / 0.65);
}
#content h2:hover { background: rgb(var(--c-accent) / 0.06); }

h2 {
  font-family: 'Cairo', sans-serif;
  font-size: 16px;
  font-weight: 500;
  letter-spacing: 0.15em;
  text-transform: uppercase;
  margin-top: 50px;
  cursor: var(--cursor-text);
  color: rgb(var(--c-fg) / 0.45);
}

/* The /dev/codebutler footer h1 lived here in the pre-taskbar layout.
   It's been replaced by the Start menu's "eric@codebutler:~ $" banner
   as the personal-branding surface. */

/* Form controls — global defaults so every app gets the same look.
   Apps can override with their own classes when they need to. We use
   color-scheme so native UI (caret, autofill highlight, datepicker)
   matches the theme too. */
:root { color-scheme: light dark; }

input[type="text"],
input[type="password"],
input[type="email"],
input[type="search"],
input[type="number"],
input[type="tel"],
input[type="url"],
input[type="date"],
input[type="time"],
input[type="datetime-local"],
input[type="month"],
input[type="week"],
textarea,
select {
  font-family: 'VT323', monospace;
  font-size: 14px;
  letter-spacing: 0.03em;
  color: rgb(var(--c-fg) / 0.9);
  background: var(--bg-input);
  border: 1px solid rgb(var(--c-accent) / 0.4);
  padding: 4px 6px;
  box-sizing: border-box;
}
/* Apps with body-text textareas (Stickies/Notes-style editors) opt into
   a different face themselves; the global default keeps VT323 in sync
   with the rest of the form chrome. */
input::placeholder, textarea::placeholder { color: rgb(var(--c-fg) / 0.4); }
input:focus, textarea:focus, select:focus {
  outline: 1px solid rgb(var(--c-accent) / 0.6);
  outline-offset: -1px;
}
input:disabled, textarea:disabled, select:disabled {
  opacity: 0.55;
  cursor: var(--cursor-not-allowed);
}

/* Checkbox + radio — the native UA box is replaced (appearance:none) with a
   square that matches the form chrome: bordered box on --bg-input, accent fill
   on check. Checkbox shows the pixelarticons check glyph (mask + accent), radio
   a centered accent dot. Applies everywhere via the adopted base sheet, so apps
   get the styled control for free. Margin zeroed (Chromium ships
   \`margin: 3px 3px 3px 4px\`); gaps to the label come from flex/layout. */
input[type="checkbox"], input[type="radio"] {
  appearance: none;
  -webkit-appearance: none;
  box-sizing: border-box;
  flex: 0 0 auto;
  width: ${CHECK_CONTROL_DEFAULTS.size}px;
  height: ${CHECK_CONTROL_DEFAULTS.size}px;
  margin: 0;
  vertical-align: -0.15em;
  display: inline-grid;
  place-content: center;
  border: 1px solid rgb(var(--c-accent) / ${CHECK_CONTROL_DEFAULTS.borderOpacity});
  background: var(--bg-input);
  cursor: var(--cursor-pointer);
}
input[type="radio"] { border-radius: 50%; }

input[type="checkbox"]::before, input[type="radio"]::before {
  content: "";
  transform: scale(0);
  transition: transform 60ms ease-out;
}
input[type="checkbox"]::before {
  width: ${CHECK_CONTROL_DEFAULTS.mark}px;
  height: ${CHECK_CONTROL_DEFAULTS.mark}px;
  background-color: rgb(var(--c-accent));
  mask: url(../../../../../img/icons/pixelarticons/check.svg) center/contain no-repeat;
  -webkit-mask: url(../../../../../img/icons/pixelarticons/check.svg) center/contain no-repeat;
}
input[type="radio"]::before {
  width: ${CHECK_CONTROL_DEFAULTS.radioDot}px;
  height: ${CHECK_CONTROL_DEFAULTS.radioDot}px;
  border-radius: 50%;
  background: rgb(var(--c-accent));
}
input[type="checkbox"]:checked, input[type="radio"]:checked {
  border-color: rgb(var(--c-accent) / ${CHECK_CONTROL_DEFAULTS.checkedBorderOpacity});
}
input[type="checkbox"]:checked::before, input[type="radio"]:checked::before {
  transform: scale(1);
}
input[type="checkbox"]:focus-visible, input[type="radio"]:focus-visible {
  outline: 1px solid rgb(var(--c-accent) / ${CHECK_CONTROL_DEFAULTS.focusOpacity});
  outline-offset: 1px;
}
/* Dim only an unchecked disabled control — a checked+disabled box (e.g. the XP
   "Use the following…" radios in the TCP/IP panel) must stay visibly selected. */
input[type="checkbox"]:disabled, input[type="radio"]:disabled {
  cursor: var(--cursor-not-allowed);
}
input[type="checkbox"]:disabled:not(:checked), input[type="radio"]:disabled:not(:checked) {
  opacity: ${CHECK_CONTROL_DEFAULTS.disabledOpacity};
}

/* Range slider — pixel-art look matching the rest of the form chrome.
   Reset native appearance, then style the track + thumb for both
   WebKit and Firefox. Square thumb, no rounding, hard accent fill on
   the track. Hover/active feedback via the thumb only. */
input[type="range"] {
  -webkit-appearance: none;
  appearance: none;
  background: transparent;
  cursor: var(--cursor-${SLIDER_DEFAULTS.cursor});
  width: ${SLIDER_DEFAULTS.width}px;
  height: ${SLIDER_DEFAULTS.height}px;
  padding: 0;
  margin: 0 ${SLIDER_DEFAULTS.margin}px;
  vertical-align: middle;
}
input[type="range"]::-webkit-slider-runnable-track {
  height: ${SLIDER_DEFAULTS.trackHeight}px;
  background: var(--bg-input);
  border: 1px solid rgb(var(--c-accent) / ${SLIDER_DEFAULTS.trackBorderOpacity});
  box-sizing: border-box;
}
input[type="range"]::-moz-range-track {
  height: ${SLIDER_DEFAULTS.trackHeight}px;
  background: var(--bg-input);
  border: 1px solid rgb(var(--c-accent) / ${SLIDER_DEFAULTS.trackBorderOpacity});
  box-sizing: border-box;
}
input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: ${SLIDER_DEFAULTS.thumbWidth}px;
  height: ${SLIDER_DEFAULTS.thumbHeight}px;
  background: rgb(var(--c-accent) / ${SLIDER_DEFAULTS.thumbOpacity});
  border: 1px solid rgb(var(--c-fg) / ${SLIDER_DEFAULTS.thumbBorderOpacity});
  margin-top: ${(SLIDER_DEFAULTS.trackHeight - SLIDER_DEFAULTS.thumbHeight) / 2 - 1}px;       /* center on the 4px track */
  cursor: var(--cursor-${SLIDER_DEFAULTS.thumbCursor});
}
input[type="range"]::-moz-range-thumb {
  width: ${SLIDER_DEFAULTS.thumbWidth}px;
  height: ${SLIDER_DEFAULTS.thumbHeight}px;
  background: rgb(var(--c-accent) / ${SLIDER_DEFAULTS.thumbOpacity});
  border: 1px solid rgb(var(--c-fg) / ${SLIDER_DEFAULTS.thumbBorderOpacity});
  border-radius: 0;
  cursor: var(--cursor-${SLIDER_DEFAULTS.thumbCursor});
}
input[type="range"]:hover::-webkit-slider-thumb  { background: rgb(var(--c-accent)); }
input[type="range"]:hover::-moz-range-thumb       { background: rgb(var(--c-accent)); }
input[type="range"]:active::-webkit-slider-thumb { background: rgb(var(--c-accent)); cursor: var(--cursor-${SLIDER_DEFAULTS.thumbActiveCursor}); }
input[type="range"]:active::-moz-range-thumb      { background: rgb(var(--c-accent)); cursor: var(--cursor-${SLIDER_DEFAULTS.thumbActiveCursor}); }
input[type="range"]:focus { outline: none; }
input[type="range"]:focus-visible::-webkit-slider-thumb {
  outline: 1px solid rgb(var(--c-accent) / ${SLIDER_DEFAULTS.focusOpacity});
  outline-offset: 1px;
}
input[type="range"]:focus-visible::-moz-range-thumb {
  outline: 1px solid rgb(var(--c-accent) / ${SLIDER_DEFAULTS.focusOpacity});
  outline-offset: 1px;
}
input[type="range"]:disabled {
  opacity: ${SLIDER_DEFAULTS.disabledOpacity};
  cursor: var(--cursor-${SLIDER_DEFAULTS.disabledCursor});
}
/* Vertical range — a native vertical control, not a rotated horizontal one:
   vertical writing mode lays the track out top-to-bottom and direction:rtl
   puts min at the BOTTOM, so layout, hit testing, keys (Up/Right increase)
   and the focus ring all follow the real axis. The rules below only
   transpose the horizontal box, track and thumb above. */
input[type="range"][data-yore-orientation="vertical"] {
  writing-mode: vertical-lr;
  direction: rtl;
  width: ${SLIDER_DEFAULTS.height}px;
  height: ${SLIDER_DEFAULTS.width}px;
  margin: ${SLIDER_DEFAULTS.margin}px 0;
}
input[type="range"][data-yore-orientation="vertical"]::-webkit-slider-runnable-track {
  width: ${SLIDER_DEFAULTS.trackHeight}px;
  height: auto;
}
input[type="range"][data-yore-orientation="vertical"]::-moz-range-track {
  width: ${SLIDER_DEFAULTS.trackHeight}px;
  height: auto;
}
input[type="range"][data-yore-orientation="vertical"]::-webkit-slider-thumb {
  width: ${SLIDER_DEFAULTS.thumbHeight}px;
  height: ${SLIDER_DEFAULTS.thumbWidth}px;
  margin-top: 0;
  margin-left: ${(SLIDER_DEFAULTS.trackHeight - SLIDER_DEFAULTS.thumbHeight) / 2 - 1}px;
}
input[type="range"][data-yore-orientation="vertical"]::-moz-range-thumb {
  width: ${SLIDER_DEFAULTS.thumbHeight}px;
  height: ${SLIDER_DEFAULTS.thumbWidth}px;
}

/* Buttons get a sensible default; the yore-window apps that want a
   plain look can use .filter-btn or their own. */
button {
  font-family: 'VT323', monospace;
  font-size: 14px;
  letter-spacing: 0.05em;
  color: rgb(var(--c-fg) / 0.9);
  background: var(--bg-button);
  border: 1px solid rgb(var(--c-accent) / 0.4);
  padding: 3px 12px;
  line-height: 18px;
  cursor: var(--cursor-pointer);
}
button:hover  { background: rgb(var(--c-accent) / 0.1); }
button:active { background: rgb(var(--c-accent) / 0.18); }
button:disabled { opacity: 0.45; cursor: var(--cursor-not-allowed); background: var(--bg-button); }

/* Button variants. Use these on plain <button> elements to avoid
   per-app classes for the same look:
     <button data-compact>          — toolbar-height button (22px tall)
     <button data-kind="primary">   — accent-bg, white-ish text
     <button data-kind="danger">    — red border + text, red tint
     <button data-kind="ghost">     — transparent until hover (text-link feel)
   Variants compose (e.g. data-compact data-kind="danger" for Internals'
   compact Kill button). */
button[data-compact] {
  padding: 0 10px;
  height: 22px;
  line-height: 1;
}
button[data-kind="primary"] {
  background: rgb(var(--c-accent) / 0.5);
  border-color: rgb(var(--c-accent) / 0.8);
  color: rgb(var(--c-fg));
}
button[data-kind="primary"]:hover  { background: rgb(var(--c-accent) / 0.6); }
button[data-kind="primary"]:active { background: rgb(var(--c-accent) / 0.7); }
button[data-kind="danger"] {
  border-color: rgb(220 80 80 / 0.7);
  background: rgb(220 80 80 / 0.12);
  color: rgb(220 80 80 / 0.95);
}
button[data-kind="danger"]:hover  { background: rgb(220 80 80 / 0.25); }
button[data-kind="danger"]:active { background: rgb(220 80 80 / 0.4); }
button[data-kind="ghost"] {
  background: transparent;
  border-color: transparent;
}
button[data-kind="ghost"]:hover  { background: rgb(var(--c-accent) / 0.1); border-color: rgb(var(--c-accent) / 0.3); }

/* Titled bordered panel — uppercase dim title + content below. Used
   for stat cards, sidebar sections, monitor panels. Compose with
   \`data-flush\` to drop the border + bg (just the title-on-content
   look, no chrome). */
.yore-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.04);
  padding: 8px 10px;
}
.yore-panel[data-flush] {
  border: 0;
  background: transparent;
  padding: 0;
}
.yore-panel-title {
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: rgb(var(--c-fg) / 0.6);
}

/* Labeled stat cell — small bordered box with uppercase dim label and
   a larger numeric value below. Used for status summaries (Network
   peer/room counts, etc.). Drop into a grid of \`repeat(auto-fit, ...)\`
   to make a summary row. */
.yore-stat {
  border: 1px solid rgb(var(--c-accent) / 0.25);
  background: rgb(var(--c-accent) / 0.05);
  padding: 6px 8px;
}
.yore-stat-label {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: rgb(var(--c-fg) / 0.55);
}
.yore-stat-value {
  font-size: 18px;
  color: rgb(var(--c-fg) / 0.95);
  font-variant-numeric: tabular-nums;
}

/* Flat retro progress bar — accent-tinted track and value. Mirrors the
   network module's div-based bar but works on real <progress> elements
   so a11y semantics stay intact. Apps can override width/height locally
   (the wire library tagged-bar is 140×8, transfer rows are 100%×8). */
progress {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 8px;
  background: rgb(var(--c-accent) / 0.08);
  border: 1px solid rgb(var(--c-accent) / 0.35);
  border-radius: 0;
  overflow: hidden;
  vertical-align: middle;
}
progress::-webkit-progress-bar { background: rgb(var(--c-accent) / 0.08); }
progress::-webkit-progress-value {
  background: rgb(var(--c-accent) / 0.55);
  transition: width 0.2s linear;
}
progress::-moz-progress-bar { background: rgb(var(--c-accent) / 0.55); }
/* Indeterminate progress (no \`value\`) — a diagonal hatch that marches in one
   direction. A custom-styled <progress> (appearance:none above) loses the
   browser's native indeterminate animation, so we drive our own. The hatch is a
   single fixed-size tile (background-size) that repeats, and the animation
   translates by exactly one tile width — so the march is perfectly seamless at
   any angle. (Both the webkit track pseudo and the element background are styled
   so it animates in Chromium and Firefox.) */
@property --yore-progress-phase {
  syntax: "<length>";
  inherits: true;
  initial-value: 0px;
}
progress:not([value]),
progress:not([value])::-webkit-progress-bar {
  background-color: rgb(var(--c-accent) / ${PROGRESS_INDETERMINATE_RECIPE.trackOpacity});
  background-image: linear-gradient(
    ${PROGRESS_INDETERMINATE_RECIPE.angleDegrees}deg,
    rgb(var(--c-accent) / ${PROGRESS_INDETERMINATE_RECIPE.hatchOpacity}) ${PROGRESS_INDETERMINATE_RECIPE.stops[0] * 100}%,
    transparent ${PROGRESS_INDETERMINATE_RECIPE.stops[0] * 100}% ${PROGRESS_INDETERMINATE_RECIPE.stops[1] * 100}%,
    rgb(var(--c-accent) / ${PROGRESS_INDETERMINATE_RECIPE.hatchOpacity}) ${PROGRESS_INDETERMINATE_RECIPE.stops[1] * 100}% ${PROGRESS_INDETERMINATE_RECIPE.stops[2] * 100}%,
    transparent ${PROGRESS_INDETERMINATE_RECIPE.stops[2] * 100}%
  );
  background-position: var(--yore-progress-phase) 0;
  background-size: ${PROGRESS_INDETERMINATE_RECIPE.tileSize}px ${PROGRESS_INDETERMINATE_RECIPE.tileSize}px;
}
progress:not([value]) {
  animation: var(--yore-progress-animation, yore-progress-march ${PROGRESS_INDETERMINATE_RECIPE.periodMs}ms linear infinite);
}
progress:not([value])::-webkit-progress-bar {
  animation: none;
}
@keyframes yore-progress-march {
  to {
    --yore-progress-phase: ${PROGRESS_INDETERMINATE_RECIPE.travelX}px;
  }
}

/* Scroll fade-in */
.fade-in {
  opacity: 0;
  transform: scale(0.98);
  transition: opacity 0.5s ease, transform 0.5s ease, background 0.2s ease;
}
.fade-in.visible {
  opacity: 1;
  transform: scale(1);
}

/* Section dividers */
#content h2::before {
  content: '';
  display: block;
  width: 100%;
  height: 0;
  border-top: 1px dashed rgb(var(--c-accent) / 0.15);
  margin-bottom: 10px;
}

/* Vignette overlay */
#vignette {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: var(--z-vignette);
  background: radial-gradient(ellipse at center, transparent 60%, rgba(0,0,0,0.07) 100%);
}

.subtitle {
  font-family: 'Cairo', sans-serif;
  font-size: 18px;
  font-weight: 400;
  text-align: left;
  margin-top: 10px;
  line-height: 30px;
  padding: 0 !important;
  letter-spacing: 0.08em;
  color: rgb(var(--c-fg) / 0.4);
}

.links {
  display: flex;
  justify-content: center;
  gap: 20px;
  margin-top: 20px;
}
.links a {
  font-family: 'Cairo', sans-serif;
  font-size: 16px;
  font-weight: 500;
  text-decoration: none;
  letter-spacing: 0.05em;
  padding: 10px 10px;
  border-radius: 0;
  transition: background 0.2s ease, color 0.2s ease;
  color: rgb(var(--c-accent) / 0.5);
}
.links a:hover {
  color: rgb(var(--c-accent) / 0.8);
  background: rgb(var(--c-accent) / 0.06);
}

#content ::selection {
  background: rgb(60 110 180 / 0.3);
  color: inherit;
}

.inline-co-icon {
  display: inline-block;
  width: 18px;
  height: 18px;
  vertical-align: -4px;
  margin-right: 4px;
  image-rendering: pixelated;
  filter: url(../../../../../img/filters.svg#blueprint-light);
}
/* Keep icon + label glued together so a line-wrap never lands between
   the company logo and its name. */
a:has(> .inline-co-icon) { white-space: nowrap; }
.inline-co-icon.rounded { border-radius: 3px; }

/* Shared raster glyph treatment. Any <img> stamped by paintGlyph (in
   icon-glyph.js) for shortcut-style entries (/Work, /Projects company
   logos) gets this class so the blueprint filter is owned in one
   place — renderers don't duplicate filter/image-rendering rules.
   Sizing fills the parent's icon box (.yore-filer-glyph, .yore-start-icon,
   etc.), so callers only have to size the container. */
.yore-blueprint-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  image-rendering: pixelated;
  filter: url(../../../../../img/filters.svg#blueprint-light);
}

/* Full-color glyph counterpart to .yore-blueprint-img — used by paintGlyph
   for { avatarImg } specs (Buddies identicons in taskbar buttons, etc.).
   Sizing matches its parent slot; no tint filter is applied. */
.yore-avatar-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  image-rendering: pixelated;
}

/* Extracted FILE icon ({ fileImg } specs from VFS plugins via
   type-detect — classic Mac ICN#/icl8 families, PE .ico). Same
   full-color fill-the-slot treatment as .yore-avatar-img; pixelated is
   load-bearing here (a 32×32 sprite upscaling into a 48px slot). */
.yore-file-icon-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  image-rendering: pixelated;
}

/* Shared glyph wrap. The single source of truth for "icon container"
   styling — used by the desktop, Filer, Info window, Quick Look,
   Quick Launch, and the Start menu. Surfaces tune dimensions via
   CSS vars; the structural rules (position, flex centering, composed
   overlay positioning, alias/shared corner-badge anchor) all live here.
   Pair with \`createGlyph\` in sdk/system/icons.js for the JS side. */
.yore-glyph {
  --yore-glyph-size: ${GLYPH_DEFAULTS.box}px;
  --yore-glyph-icon: ${GLYPH_DEFAULTS.icon}px;
  --yore-glyph-overlay: ${GLYPH_DEFAULTS.overlay}px;
  --yore-glyph-overlay-offset: ${GLYPH_DEFAULTS.overlayOffset}px;
  /* Content size of the alias/shared corner-mark box. Add 2px for the
     1px border each side to get the visual size. Smaller than the
     composed --yore-glyph-overlay because it's a modifier indicator, not
     a primary icon overlay. Surfaces with very small icons should
     override this — see .yore-start-icon. */
  --yore-glyph-badge: ${GLYPH_DEFAULTS.badge}px;
  /* Centered inside-icon size (for { base, inside } specs) — ~45% of
     the icon so the surrounding folder shape stays clearly visible. */
  --yore-glyph-inside: calc(var(--yore-glyph-icon) * ${GLYPH_DEFAULTS.insideRatio});
  --yore-glyph-accent: ${GLYPH_DEFAULTS.accent};
  position: relative;
  width: var(--yore-glyph-size);
  height: var(--yore-glyph-size);
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgb(var(--c-accent) / var(--yore-glyph-accent));
}
.yore-glyph > .px-icon {
  width: var(--yore-glyph-icon);
  height: var(--yore-glyph-icon);
}
/* Composed-glyph overlay — a small "creator" app-icon badge anchored
   to the base file shape's bottom-right corner. Mask-based px-icons
   can't paint a background, so a 4-direction drop-shadow gives the
   overlay a 1px halo against the base for legibility. */
.yore-glyph > .yore-glyph-overlay.px-icon {
  position: absolute;
  right: var(--yore-glyph-overlay-offset);
  bottom: var(--yore-glyph-overlay-offset);
  width: var(--yore-glyph-overlay);
  height: var(--yore-glyph-overlay);
  color: rgb(var(--c-accent));
  filter:
    drop-shadow( 1px  0 0 var(--bg-window))
    drop-shadow(-1px  0 0 var(--bg-window))
    drop-shadow( 0  1px 0 var(--bg-window))
    drop-shadow( 0 -1px 0 var(--bg-window));
}
/* Inside-glyph: a smaller icon centered inside the base shape. Used
   when the base is a folder (or similar container) and the inner icon
   reads as "what's in the folder" — e.g. /Home/Library/Mail =
   px-folder + px-mail inside. Sized via --yore-glyph-inside; defaults
   to 45% of the icon size, with a slight downward bias (top 55%) so
   it sits in the folder's body rather than over the tab. */
.yore-glyph > .yore-glyph-inside.px-icon {
  position: absolute;
  top: ${GLYPH_DEFAULTS.insideTop * 100}%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: var(--yore-glyph-inside);
  height: var(--yore-glyph-inside);
  color: rgb(var(--c-accent));
}

/* Alias/shortcut badge — small ↗ arrow in a bordered box pinned to the
   glyph's lower-left corner. Surface-agnostic: any glyph element with
   .yore-alias-glyph picks it up (Filer tiles, desktop icons, etc.).
   Renderers add the class when the entry is an alias or shortcut. */
.yore-alias-glyph { position: relative; }
.yore-alias-glyph::before {
  content: '';
  position: absolute;
  left: var(--yore-glyph-overlay-offset);
  bottom: var(--yore-glyph-overlay-offset);
  /* --yore-glyph-badge is content size; +1px border each side = badge + 2
     visual. The arrow inside is 2px smaller (1px border + 1px pad). */
  width: var(--yore-glyph-badge);
  height: var(--yore-glyph-badge);
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-fg) / 0.7);
}
.yore-alias-glyph::after {
  content: '';
  position: absolute;
  left: calc(var(--yore-glyph-overlay-offset) + 2px);
  bottom: calc(var(--yore-glyph-overlay-offset) + 2px);
  width: calc(var(--yore-glyph-badge) - 2px);
  height: calc(var(--yore-glyph-badge) - 2px);
  background-color: rgb(var(--c-fg));
  -webkit-mask: url("../../../../../${GLYPH_BADGE_ASSETS.alias}") center/contain no-repeat;
  mask: url("../../../../../${GLYPH_BADGE_ASSETS.alias}") center/contain no-repeat;
}

/* Shared-folder badge — a "share" symbol in a bordered box pinned to
   the glyph's lower-left corner. Same box shape as alias so the visual
   hierarchy stays consistent; the symbol distinguishes the meaning.
   Renderers add .yore-shared-glyph when the entry's path is one of the
   configured shared roots (see vfs.isSharedPath).

   Two pseudo-elements: ::before draws the bordered box, ::after masks
   the SVG into a themed color block so the symbol picks up dark-mode
   tokens without a separate asset. */
.yore-shared-glyph { position: relative; }
.yore-shared-glyph::before {
  content: '';
  position: absolute;
  left: var(--yore-glyph-overlay-offset);
  bottom: var(--yore-glyph-overlay-offset);
  width: var(--yore-glyph-badge);
  height: var(--yore-glyph-badge);
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-fg) / 0.7);
}
.yore-shared-glyph::after {
  content: '';
  position: absolute;
  /* Inset 2px from ::before's visual edge (1px border + 1px pad) so the
     symbol centers inside the box at any badge size. */
  left: calc(var(--yore-glyph-overlay-offset) + 2px);
  bottom: calc(var(--yore-glyph-overlay-offset) + 2px);
  width: calc(var(--yore-glyph-badge) - 2px);
  height: calc(var(--yore-glyph-badge) - 2px);
  background-color: rgb(var(--c-fg));
  -webkit-mask: url("../../../../../${GLYPH_BADGE_ASSETS.shared}") center/contain no-repeat;
  mask: url("../../../../../${GLYPH_BADGE_ASSETS.shared}") center/contain no-repeat;
}

/* Folder-sync: file is actively uploading/downloading. Same badge chrome
   as .yore-shared-glyph; mask uses pixelarticons sync. */
.yore-syncing-glyph { position: relative; }
.yore-syncing-glyph::before {
  content: '';
  position: absolute;
  left: var(--yore-glyph-overlay-offset);
  bottom: var(--yore-glyph-overlay-offset);
  width: var(--yore-glyph-badge);
  height: var(--yore-glyph-badge);
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-fg) / 0.7);
}
.yore-syncing-glyph::after {
  content: '';
  position: absolute;
  left: calc(var(--yore-glyph-overlay-offset) + 2px);
  bottom: calc(var(--yore-glyph-overlay-offset) + 2px);
  width: calc(var(--yore-glyph-badge) - 2px);
  height: calc(var(--yore-glyph-badge) - 2px);
  background-color: rgb(var(--c-fg));
  -webkit-mask: url("../../../../../${GLYPH_BADGE_ASSETS.syncing}") center/contain no-repeat;
  mask: url("../../../../../${GLYPH_BADGE_ASSETS.syncing}") center/contain no-repeat;
  animation: yore-syncing-spin ${GLYPH_SYNC_PERIOD_MS}ms linear infinite;
}
@keyframes yore-syncing-spin {
  to { transform: rotate(360deg); }
}

/* Small bordered toggle button — Winamp's SHUF/REP/EQ/PL aesthetic. Used
   wherever an app needs a compact "on/off" control with a clear active
   state. Pair the base class with --toggle when the button represents
   a sticky on/off (sets opacity 0.55 when inactive). Toggle .is-active
   from JS to flip to the active look. Icon-only variants work: drop a
   .px-icon span inside and the button sizes to the icon. */
.yore-mini-btn {
  font-family: 'VT323', monospace;
  font-size: 11px;
  letter-spacing: 0.05em;
  padding: 2px 6px;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: var(--bg-window);
  color: rgb(var(--c-fg) / 0.7);
  cursor: var(--cursor-pointer);
  min-width: 0;
  line-height: 1;
}
.yore-mini-btn:hover { background: rgb(var(--c-accent) / 0.1); }
.yore-mini-btn--toggle { opacity: 0.55; }
.yore-mini-btn--toggle.is-active {
  opacity: 1;
  background: rgb(var(--c-accent) / 0.18);
  border-color: rgb(var(--c-accent) / 0.7);
}

/* ── Shared chrome utilities ──────────────────────────────────────────
   Patterns repeated across apps. Use these in app templates to avoid
   re-declaring the same flex / hover / focus rules per app stylesheet. */

/* Toolbar button. Default is a bordered chrome-style button matching
   the project's accent vocabulary; the \`--icon\` modifier drops the
   border for borderless icon nav buttons (Filer back/forward, Browser
   navigation). Apps may add a per-app modifier class for accent
   color tweaks.
   The selector also catches plain <button> children of .yore-toolbar
   so apps don't have to remember to add the class (sheet, write, etc.
   were independently re-implementing this — Eric called it out as a
   gap). Inline-flex + center keeps icon-only buttons visually balanced
   instead of relying on each .px-icon's vertical-align baseline. */
.yore-toolbar-btn,
.yore-toolbar > button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 3px 10px;
  font-family: 'VT323', monospace;
  font-size: 14px;
  letter-spacing: 0.04em;
  line-height: 1;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: var(--bg-button);
  color: rgb(var(--c-fg) / 0.9);
  cursor: var(--cursor-pointer);
  flex: 0 0 auto;
  min-width: 0;
}
.yore-toolbar-btn:hover:not(:disabled):not([disabled]),
.yore-toolbar > button:hover:not(:disabled) { background: rgb(var(--c-accent) / 0.12); }
.yore-toolbar-btn:active:not(:disabled):not([disabled]),
.yore-toolbar > button:active:not(:disabled) { background: rgb(var(--c-accent) / 0.2); }
/* Active toolstate (Bold/Italic pressed-down look while the selection
   matches the format). Sheet and Write both use the same convention,
   so promote it to the shared rule. */
.yore-toolbar-btn[data-active="true"],
.yore-toolbar > button[data-active="true"] {
  background: rgb(var(--c-accent) / 0.22);
  border-color: rgb(var(--c-accent) / 0.7);
}
/* \`:disabled\` only matches real form elements; \`[disabled]\` covers any
   non-<button> toolbar affordance carrying the attribute manually.
   Pointer-events:none keeps clicks from reaching the host (the JS handler
   short-circuits, but this matches the visual affordance). */
.yore-toolbar-btn:disabled,
.yore-toolbar-btn[disabled],
.yore-toolbar > button:disabled { opacity: 0.4; cursor: var(--cursor-default); pointer-events: none; }
.yore-toolbar-btn--icon {
  width: 24px;
  height: 22px;
  padding: 0;
  border-color: transparent;
  background: transparent;
}
.yore-toolbar-btn--icon:hover:not(:disabled):not([disabled]) {
  border-color: rgb(var(--c-accent) / 0.55);
  color: rgb(var(--c-accent) / 1);
}
.yore-toolbar-btn--icon .px-icon,
.yore-toolbar > button .px-icon { width: 14px; height: 14px; }

/* Flex spacer. \`<div class="spacer">\` (or any element) pushes following
   siblings to the end of a flex container. Replaces every per-app
   .X-spacer that's just \`flex: 1\`. */
.spacer { flex: 1 1 auto; }

/* Empty-state placeholder text. Used in lists / trees / grids that
   have no content to show ("No items", "Select a key", etc.). */
.empty-state {
  font-style: italic;
  color: rgb(var(--c-fg) / 0.55);
  text-align: center;
  padding: 18px 14px;
  pointer-events: none;
}

/* List row — single-line item with hover + selected states. Cards's
   sidebar, Registry's tree rows, Amp's playlist, Task Manager's
   process rows all reinvent this. Apps that opt in use:
     <div class="yore-list-item"> or class="yore-list-item selected"
   plus their own per-app modifier class for sizing / icons. */
.yore-list-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  cursor: var(--cursor-pointer);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: rgb(var(--c-fg) / 0.85);
}
.yore-list-item:hover { background: rgb(var(--c-accent) / 0.08); }
.yore-list-item.selected,
.yore-list-item.is-active {
  background: rgb(var(--c-accent) / 0.2);
  color: rgb(var(--c-fg));
}

/* Range slider — tints the native control with the accent color via
   CSS \`accent-color\`. Amp has a heavier appearance:none custom
   variant for its scrubber; that stays where it is. New range inputs
   should add \`.yore-slider\`. */
.yore-slider {
  accent-color: rgb(var(--c-accent) / 0.9);
}

/* Two-pane split layout. Used by Cards (list + editor), Registry (tree
   + detail), and any future app with a fixed-width left rail + flex
   right body. The left pane's width is controlled via the
   \`--yore-split-left-w\` custom property — apps override per-yore-window.
   A resizable variant could later layer a JS drag handler on top. */
.yore-split {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
.yore-split-left {
  flex: 0 0 var(--yore-split-left-w, 200px);
  min-width: 0;
  overflow: auto;
  border-right: 1px solid rgb(var(--c-accent) / 0.25);
  background: rgb(var(--c-accent) / 0.03);
  box-sizing: border-box;
}
.yore-split-right {
  flex: 1 1 auto;
  min-width: 0;
  overflow: auto;
  box-sizing: border-box;
}

/* Dark-mode tweaks consolidated. Rules using --c-accent / --c-fg already
   flip via tokens.css; only the alpha-tweaked and filter-swap cases
   live here. */
@media (prefers-color-scheme: dark) {
  #content p              { color: rgb(var(--c-fg) / 0.95); }
  #content h2:hover       { background: rgb(var(--c-accent) / 0.05); }
  h2                      { color: rgb(var(--c-fg) / 0.95); }
  h1                      { color: rgb(var(--c-accent) / 0.35); }
  #content h2::before     { border-top-color: rgb(var(--c-accent) / 0.12); }
  .subtitle               { color: rgb(var(--c-fg) / 0.35); }
  .links a                { color: rgb(var(--c-accent) / 0.65); }
  .links a:hover          { color: rgb(var(--c-fg) / 0.8); background: rgb(var(--c-accent) / 0.05); }
  #content ::selection    { background: rgb(var(--c-accent) / 0.25); }
  .inline-co-icon         { filter: url(../../../../../img/filters.svg#blueprint-dark); }
  .yore-blueprint-img       { filter: url(../../../../../img/filters.svg#blueprint-dark); }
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
   To add a new icon, update icon-assets.ts and regenerate icon-vectors.ts.

   ── Conventions ──────────────────────────────────────────────────────
   1. Icons live in img/icons/<set>/ with per-set LICENSE alongside.
   2. Source preference: Pixelarticons FIRST. Reach for HackerNoon only
      when Pixelarticons doesn't have the icon you need (brand glyphs,
      B/I/U formatting, etc.). This keeps the visual language coherent.
   3. Class naming: .px-<basename>. If the same name exists in both
      libraries, the Pixelarticons one wins and the HackerNoon variant
      gets a more specific suffix (-solid, -hn, etc.).
   4. Sizing: .px-icon defaults to 1em. .px-icon-lg overrides to 22px
      for action-bar use. .px-mask is the low-level primitive (mask +
      currentColor only) — pair with another class for sizing.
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

/* Lower-level mask primitive — applies the mask + currentColor tint
   but leaves display/sizing to a partner class (e.g. card-icon). */
.px-mask {
  background-color: currentColor;
  mask: var(--icon) center/contain no-repeat;
  -webkit-mask: var(--icon) center/contain no-repeat;
}

/* Sized variant used outside text contexts (action bars, big buttons). */
.px-icon-lg {
  width: 22px;
  height: 22px;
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
/* !important: the icon face's transparent background/border are authored
   inline (ToolButton.icon()), as the disabled-icon rule also overrides. */
[data-yore-recipe="tool-button"][aria-haspopup="menu"][aria-expanded="true"] {
  background: rgb(var(--c-accent) / 0.22) !important;
  border-color: rgb(var(--c-accent) / 0.7) !important;
}

${Object.entries(ICON_ASSETS)
  .map(
    ([name, path]) =>
      `.px-${name} { --icon: url(../../../../../${path}); ${LUMINANCE_ICONS.has(name) ? "mask-mode: luminance; -webkit-mask-source-type: luminance;" : ""} }`,
  )
  .join("\n")}

`;

const BASE_CSS_ABS = absolutizeUrls(BASE_CSS, `${CSS_DIR}base.css`);
const ICONS_CSS_ABS = absolutizeUrls(ICONS_CSS, `${CSS_DIR}icons.css`);

// The custom webkit scrollbar look (16px + the semantic 10px thin
// variant), verbatim from the retired `sdk/platform/renderer/dom/styles/scrollbar.css` — the third file
// absorbed into this module (shell-migration epic #420 close-out, alongside
// base.css/icons.css above). It joins them here rather than living in
// js/app-styles.js (which owns the embedded window-body sheet — see that
// module's header) because scrollbar.css shares base.css's
// exact two-audience shape: DOCUMENT-level (every scrollable element in the
// light-DOM system chrome — desktop, taskbar, dialogs) AND every app shadow
// root (adopted by the DOM renderer through app-styles.ts, which imports
// `scrollbarSheet()`/`layeredScrollbarSheet()` from here the same way it
// already imports `baseSheet()`/`iconsSheet()`).
//
// A THIRD audience — content iframes (markdown.js's rendered-preview,
// quick-look.js's glimpsed-HTML injector, surf's status-page doc builder) —
// used to link `sdk/platform/renderer/dom/styles/scrollbar.css` as a real fetchable file (an iframe is a
// separate document; it doesn't see the parent's adoptedStyleSheets). Unlike
// cursors.css (kept a real <link> — js/cursor-paths.js locates it BY HREF at
// runtime) there's no href-based lookup here, so those three call sites now
// embed `SCROLLBAR_CSS` directly as an inline `<style>` instead — see their
// own comments. That's safe because scrollbar.css declares no relative
// `url(...)` references at all (only self-contained `data:image/svg+xml`
// chevron glyphs), so — like window-body.css — no base-URL absolutization is
// needed before handing the text to `sheet.replaceSync()` or embedding it
// raw in generated HTML.
export const SCROLLBAR_CSS = `
::-webkit-scrollbar {
    width: 16px;
    height: 16px;
}
/* Hide the "double-end" phantom buttons some browsers expose: a
   scroll-forward button at the start, or a scroll-backward button at
   the end. Only the natural-direction buttons (decrement at start,
   increment at end) remain. */
::-webkit-scrollbar-button:start:increment,
::-webkit-scrollbar-button:end:decrement {
    display: none;
}
::-webkit-scrollbar-button:vertical:start:decrement,
::-webkit-scrollbar-button:vertical:end:increment {
    display: block;
    height: 16px;
    background-position: center;
    background-repeat: no-repeat;
}
::-webkit-scrollbar-button:horizontal:start:decrement,
::-webkit-scrollbar-button:horizontal:end:increment {
    display: block;
    width: 16px;
    background-position: center;
    background-repeat: no-repeat;
}
::-webkit-scrollbar-button:vertical:start:decrement {
    background-image: var(--scrollbar-arrow-up);
}
::-webkit-scrollbar-button:vertical:end:increment {
    background-image: var(--scrollbar-arrow-down);
}
::-webkit-scrollbar-button:horizontal:start:decrement {
    background-image: var(--scrollbar-arrow-left);
}
::-webkit-scrollbar-button:horizontal:end:increment {
    background-image: var(--scrollbar-arrow-right);
}
::-webkit-scrollbar-track {
    background: var(--bg-scroll-track);
}
::-webkit-scrollbar-track:vertical {
    border-left: 1px solid rgb(var(--c-accent) / 0.3);
}
::-webkit-scrollbar-track:horizontal {
    border-top: 1px solid rgb(var(--c-accent) / 0.3);
}
::-webkit-scrollbar-corner {
    background: var(--bg-scroll-track);
    border-left: 1px solid rgb(var(--c-accent) / 0.3);
    border-top: 1px solid rgb(var(--c-accent) / 0.3);
}
::-webkit-scrollbar-thumb {
    background: rgb(var(--c-accent) / 0.25);
}
::-webkit-scrollbar-thumb:hover {
    background: rgb(var(--c-accent) / 0.35);
}
::-webkit-scrollbar-button {
    background-color: rgb(var(--c-accent) / 0.08);
}
::-webkit-scrollbar-button:hover {
    background-color: rgb(var(--c-accent) / 0.18);
}
::-webkit-scrollbar-button:vertical:start:decrement {
    border-left: 1px solid rgb(var(--c-accent) / 0.4);
    border-bottom: 1px solid rgb(var(--c-accent) / 0.4);
}
::-webkit-scrollbar-button:vertical:end:increment {
    border-left: 1px solid rgb(var(--c-accent) / 0.4);
    border-top: 1px solid rgb(var(--c-accent) / 0.4);
}
::-webkit-scrollbar-button:horizontal:start:decrement {
    border-top: 1px solid rgb(var(--c-accent) / 0.4);
    border-right: 1px solid rgb(var(--c-accent) / 0.4);
}
::-webkit-scrollbar-button:horizontal:end:increment {
    border-top: 1px solid rgb(var(--c-accent) / 0.4);
    border-left: 1px solid rgb(var(--c-accent) / 0.4);
}

/* Semantic small-scrollbar variant. The renderer stamps this finite marker
   for Widget.thinScrollbar(), preserving the custom WebKit face while using
   the same compact 10px gutter and buttons as the classic implementation.
   Widget.thinScrollbarScope() stamps data-yore-scrollbars on a box, and the
   same variant then applies to it and to every scroller inside it (a dock
   panel's content). */
[data-yore-scrollbar="thin"]::-webkit-scrollbar,
[data-yore-scrollbars="thin"]::-webkit-scrollbar,
[data-yore-scrollbars="thin"] ::-webkit-scrollbar {
    width: 10px;
    height: 10px;
}
[data-yore-scrollbar="thin"]::-webkit-scrollbar-button:vertical:start:decrement,
[data-yore-scrollbar="thin"]::-webkit-scrollbar-button:vertical:end:increment,
[data-yore-scrollbars="thin"]::-webkit-scrollbar-button:vertical:start:decrement,
[data-yore-scrollbars="thin"]::-webkit-scrollbar-button:vertical:end:increment,
[data-yore-scrollbars="thin"] ::-webkit-scrollbar-button:vertical:start:decrement,
[data-yore-scrollbars="thin"] ::-webkit-scrollbar-button:vertical:end:increment {
    height: 10px;
}
[data-yore-scrollbar="thin"]::-webkit-scrollbar-button:horizontal:start:decrement,
[data-yore-scrollbar="thin"]::-webkit-scrollbar-button:horizontal:end:increment,
[data-yore-scrollbars="thin"]::-webkit-scrollbar-button:horizontal:start:decrement,
[data-yore-scrollbars="thin"]::-webkit-scrollbar-button:horizontal:end:increment,
[data-yore-scrollbars="thin"] ::-webkit-scrollbar-button:horizontal:start:decrement,
[data-yore-scrollbars="thin"] ::-webkit-scrollbar-button:horizontal:end:increment {
    width: 10px;
}
[data-yore-scrollbar="none"]::-webkit-scrollbar {
    display: none;
}

/* Dark-mode scrollbar tweaks: alpha only. Chevron strokes follow --c-fg. */
@media (prefers-color-scheme: dark) {
    ::-webkit-scrollbar-track {
        border-left-color: rgb(var(--c-accent) / 0.25);
    }
    ::-webkit-scrollbar-thumb {
        background: rgb(var(--c-accent) / 0.18);
    }
    ::-webkit-scrollbar-thumb:hover {
        background: rgb(var(--c-accent) / 0.3);
    }
    ::-webkit-scrollbar-button {
        background-color: rgb(var(--c-accent) / 0.05);
    }
    ::-webkit-scrollbar-button:hover {
        background-color: rgb(var(--c-accent) / 0.15);
    }
    ::-webkit-scrollbar-button:vertical:start:decrement {
        border-left-color: rgb(var(--c-accent) / 0.35);
        border-bottom-color: rgb(var(--c-accent) / 0.35);
    }
    ::-webkit-scrollbar-button:vertical:end:increment {
        border-left-color: rgb(var(--c-accent) / 0.35);
        border-top-color: rgb(var(--c-accent) / 0.35);
    }
    ::-webkit-scrollbar-button:horizontal:start:decrement {
        border-top-color: rgb(var(--c-accent) / 0.35);
        border-right-color: rgb(var(--c-accent) / 0.35);
    }
    ::-webkit-scrollbar-button:horizontal:end:increment {
        border-top-color: rgb(var(--c-accent) / 0.35);
        border-left-color: rgb(var(--c-accent) / 0.35);
    }
}
`;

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

// Toolkit-window variant: the same text wrapped in `@layer ${layerName}` so
// a toolkit widget's compiled pseudo-state rules (sdk/platform/renderer/dom/style-rule.ts's
// named layers) can outrank it — see app-styles.js's `layeredBaseSheets()`
// for the full rationale (identical to the one app-styles.js documents on
// its own `layeredWindowBodySheet()`/`layeredCbTableSheet()` for its two
// embedded sheets).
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
