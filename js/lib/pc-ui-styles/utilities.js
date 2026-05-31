// Shared `.cb-*` utility classes — patterns repeated across apps and
// system helpers that are still useful as named hooks during the
// className-deprecation transition.
//
// Why this module exists:
//   - Phase 4 demolished css/base.css. The utility classes inside it
//     (.cb-panel, .cb-list-item, .cb-mini-btn, .cb-input-flat, .cb-split,
//     .cb-actions, .cb-stat*, .cb-detail-split, .cb-glyph + composition,
//     .cb-blueprint-img, .cb-avatar-img, etc.) are still referenced from
//     ~50 places: apps' templates, JS that builds DOM by hand (file-picker,
//     quick-look, properties-window, run-dialog, dialog), and even widget
//     internals that lean on the existing naming for legacy consumers.
//   - Moving them per-widget would scatter the glyph chrome across multiple
//     files; instead, gather them into one styles module that publishes
//     the same way every other absorbed sheet does: globally via
//     injectGlobalCss + a constructable utilitiesSheet() for shadow-root
//     adoption.
//
// What's here:
//   - .cb-actions          — flex row of trailing action buttons
//   - .cb-panel(+ data-flush) — bordered titled panel with title above content
//   - .cb-panel-title      — small uppercase dim title used inside .cb-panel
//   - .cb-stat / .cb-stat-label / .cb-stat-value — labeled stat cells
//   - .cb-detail-split     — master/detail grid (list left, detail right)
//   - .cb-mini-btn(+ --toggle.is-active) — small Winamp-style toggle button
//   - .cb-input-flat       — label-at-rest, chrome-on-hover/focus input
//   - .cb-list-item(+ .selected/.is-active) — single-line list row
//   - .cb-split + .cb-split-left + .cb-split-right — two-pane app split
//   - .cb-slider           — accent-tinted native range slider variant
//   - .spacer              — flex spacer
//   - .empty-state         — italic muted placeholder text
//   - .fade-in(+ .visible) — opacity/scale fade-in (used by cb-window mount)
//   - .cb-glyph and the full glyph composition family:
//       .cb-glyph .px-icon (sized inside the glyph slot),
//       .cb-glyph-overlay  (corner creator badge with drop-shadow halo),
//       .cb-glyph-inside   (smaller icon centered inside the base shape),
//       .cb-glyph-fallback (generic placeholder box),
//       .cb-alias-glyph    (↗ corner badge for aliases/shortcuts),
//       .cb-shared-glyph   (share-symbol corner badge),
//       .cb-blueprint-img  (raster image with theme blueprint filter),
//       .cb-avatar-img     (raster image, no tint filter).
//
// What's NOT here:
//   - The toolbar block (.cb-toolbar-btn / .cb-toolbar-btn--icon / .pcui-toolbar)
//     lives in the Toolbar widget's own injectGlobalCss + toolbarSheet pair.
//   - cb-select chrome lives in the Select widget's injectGlobalCss + selectSheet.
//   - The empty-state widget (cb-empty[data-overlay/size]) lives in the
//     Empty widget; the .empty-state CLASS here is the legacy hook for
//     hand-stamped placeholders (Cards's playlist empty, etc.).
//
// Two publication surfaces:
//   - injectGlobalCss(UTILITIES_CSS) at module load → into <head>.
//   - utilitiesSheet() → constructable CSSStyleSheet, adopted into every
//     app shadow root by app-styles.js.

import { injectGlobalCss } from "../pc-ui-dom/inject-global.js";

const UTILITIES_CSS = `
/* ── .cb-actions ─────────────────────────────────────────────────────
   Action button row (Save / Cancel / Delete trios). End-aligned by
   default; flip via \`data-align="start"\` or \`"between"\`. Apps add
   their own class for padding / background / mobile tweaks. */
.cb-actions {
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: flex-end;
  flex: 0 0 auto;
}
.cb-actions[data-align="start"]   { justify-content: flex-start; }
.cb-actions[data-align="between"] { justify-content: space-between; }
.cb-actions[data-align="center"]  { justify-content: center; }

/* ── .cb-panel ───────────────────────────────────────────────────────
   Titled bordered panel — uppercase dim title + content below. Used
   for stat cards, sidebar sections, monitor panels. Compose with
   \`data-flush\` to drop the border + bg (just the title-on-content
   look, no chrome). */
.cb-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border: 1px solid rgb(var(--c-accent) / 0.3);
  background: rgb(var(--c-accent) / 0.04);
  padding: 8px 10px;
}
.cb-panel[data-flush] {
  border: 0;
  background: transparent;
  padding: 0;
}
.cb-panel-title {
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: rgb(var(--c-fg) / 0.6);
}

/* ── .cb-stat ────────────────────────────────────────────────────────
   Labeled stat cell — small bordered box with uppercase dim label and
   a larger numeric value below. Used for status summaries (Network
   peer/room counts, etc.). Drop into a grid of \`repeat(auto-fit, ...)\`
   to make a summary row. */
.cb-stat {
  border: 1px solid rgb(var(--c-accent) / 0.25);
  background: rgb(var(--c-accent) / 0.05);
  padding: 6px 8px;
}
.cb-stat-label {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: rgb(var(--c-fg) / 0.55);
}
.cb-stat-value {
  font-size: 18px;
  color: rgb(var(--c-fg) / 0.95);
  font-variant-numeric: tabular-nums;
}

/* ── .cb-detail-split ────────────────────────────────────────────────
   Master/detail split — scrollable list on the left, detail pane
   pinned to the right. Used by Internals Bus/Network log+payload,
   and similar paired-pane patterns. */
.cb-detail-split {
  flex: 1 1 auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(220px, 320px);
  gap: 8px;
  min-height: 0;
}

/* ── .cb-mini-btn ────────────────────────────────────────────────────
   Small bordered toggle button — Winamp's SHUF/REP/EQ/PL aesthetic. Used
   wherever an app needs a compact "on/off" control with a clear active
   state. Pair the base class with --toggle when the button represents
   a sticky on/off (sets opacity 0.55 when inactive). Toggle .is-active
   from JS to flip to the active look. Icon-only variants work: drop a
   .px-icon span inside and the button sizes to the icon. */
.cb-mini-btn {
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
.cb-mini-btn:hover { background: rgb(var(--c-accent) / 0.1); }
.cb-mini-btn--toggle { opacity: 0.55; }
.cb-mini-btn--toggle.is-active {
  opacity: 1;
  background: rgb(var(--c-accent) / 0.18);
  border-color: rgb(var(--c-accent) / 0.7);
}

/* ── .spacer ─────────────────────────────────────────────────────────
   Flex spacer. \`<div class="spacer">\` (or any element) pushes following
   siblings to the end of a flex container. Replaces every per-app
   .X-spacer that's just \`flex: 1\`. */
.spacer { flex: 1 1 auto; }

/* ── .cb-input-flat ──────────────────────────────────────────────────
   Flat-until-focus input. Looks like a label at rest, picks up
   chrome on hover/focus. Used by editable address bars (Filer path,
   Browser URL, Cards jump-to-letter). */
.cb-input-flat {
  font-family: 'VT323', monospace;
  font-size: 14px;
  letter-spacing: 0.02em;
  color: rgb(var(--c-fg) / 0.85);
  background: transparent;
  border: 1px solid transparent;
  padding: 2px 6px;
  outline: none;
  min-width: 0;
}
.cb-input-flat:hover {
  background: rgb(var(--c-accent) / 0.06);
  border-color: rgb(var(--c-accent) / 0.25);
}
.cb-input-flat:focus {
  background: var(--bg-window);
  border-color: rgb(var(--c-accent) / 0.55);
  color: rgb(var(--c-fg));
}

/* ── .empty-state ────────────────────────────────────────────────────
   Empty-state placeholder text. Used in lists / trees / grids that
   have no content to show ("No items", "Select a key", etc.). The
   <cb-empty> widget supersedes this for new code; the class remains
   for hand-stamped placeholders (Cards's playlist empty, etc.). */
.empty-state {
  font-style: italic;
  color: rgb(var(--c-fg) / 0.55);
  text-align: center;
  padding: 18px 14px;
  pointer-events: none;
}

/* ── .cb-list-item ───────────────────────────────────────────────────
   List row — single-line item with hover + selected states. Cards's
   sidebar, Registry's tree rows, Amp's playlist, Task Manager's
   process rows all reinvent this. Apps that opt in use:
     <div class="cb-list-item"> or class="cb-list-item selected"
   plus their own per-app modifier class for sizing / icons. */
.cb-list-item {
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
.cb-list-item:hover { background: rgb(var(--c-accent) / 0.08); }
.cb-list-item.selected,
.cb-list-item.is-active {
  background: rgb(var(--c-accent) / 0.2);
  color: rgb(var(--c-fg));
}

/* ── .cb-slider ──────────────────────────────────────────────────────
   Range slider — tints the native control with the accent color via
   CSS \`accent-color\`. Amp has a heavier appearance:none custom
   variant for its scrubber; that stays where it is. New range inputs
   should add \`.cb-slider\`. */
.cb-slider {
  accent-color: rgb(var(--c-accent) / 0.9);
}

/* ── .cb-split ───────────────────────────────────────────────────────
   Two-pane split layout. Used by Cards (list + editor), Registry (tree
   + detail), and any future app with a fixed-width left rail + flex
   right body. The left pane's width is controlled via the
   \`--cb-split-left-w\` custom property — apps override per-cb-window.
   A resizable variant could later layer a JS drag handler on top. */
.cb-split {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
.cb-split-left {
  flex: 0 0 var(--cb-split-left-w, 200px);
  min-width: 0;
  overflow: auto;
  border-right: 1px solid rgb(var(--c-accent) / 0.25);
  background: rgb(var(--c-accent) / 0.03);
  box-sizing: border-box;
}
.cb-split-right {
  flex: 1 1 auto;
  min-width: 0;
  overflow: auto;
  box-sizing: border-box;
}

/* ── .fade-in / .visible ─────────────────────────────────────────────
   Scroll fade-in — used by cb-window mount (app-mount.js stamps
   .fade-in on the window and adds .visible after a reflow), and by
   js/boot-session.js's boot curtain. */
.fade-in {
  opacity: 0;
  transform: scale(0.98);
  transition: opacity 0.5s ease, transform 0.5s ease, background 0.2s ease;
}
.fade-in.visible {
  opacity: 1;
  transform: scale(1);
}

/* ── .cb-glyph ───────────────────────────────────────────────────────
   Shared glyph wrap. The single source of truth for "icon container"
   styling — used by the desktop, Filer, Info window, Quick Look,
   Quick Launch, and the Start menu. Surfaces tune dimensions via
   CSS vars; the structural rules (position, flex centering, composed
   overlay positioning, alias/shared corner-badge anchor) all live here.
   Pair with \`createGlyph\` in js/icon-glyph.js for the JS side. */
.cb-glyph {
  --cb-glyph-size: 28px;
  --cb-glyph-icon: 24px;
  --cb-glyph-overlay: 12px;
  --cb-glyph-overlay-offset: -2px;
  /* Content size of the alias/shared corner-mark box. Add 2px for the
     1px border each side to get the visual size. Smaller than the
     composed --cb-glyph-overlay because it's a modifier indicator, not
     a primary icon overlay. Surfaces with very small icons should
     override this — see .cb-start-icon. */
  --cb-glyph-badge: 9px;
  /* Centered inside-icon size (for { base, inside } specs) — ~45% of
     the icon so the surrounding folder shape stays clearly visible. */
  --cb-glyph-inside: calc(var(--cb-glyph-icon) * 0.45);
  --cb-glyph-accent: 0.85;
  position: relative;
  width: var(--cb-glyph-size);
  height: var(--cb-glyph-size);
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgb(var(--c-accent) / var(--cb-glyph-accent));
}
.cb-glyph > .px-icon {
  width: var(--cb-glyph-icon);
  height: var(--cb-glyph-icon);
}
/* Composed-glyph overlay — a small "creator" app-icon badge anchored
   to the base file shape's bottom-right corner. Mask-based px-icons
   can't paint a background, so a 4-direction drop-shadow gives the
   overlay a 1px halo against the base for legibility. */
.cb-glyph > .cb-glyph-overlay.px-icon {
  position: absolute;
  right: var(--cb-glyph-overlay-offset);
  bottom: var(--cb-glyph-overlay-offset);
  width: var(--cb-glyph-overlay);
  height: var(--cb-glyph-overlay);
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
   px-folder + px-mail inside. Sized via --cb-glyph-inside; defaults
   to 60% of the icon size, with a slight downward bias (top 55%) so
   it sits in the folder's body rather than over the tab. */
.cb-glyph > .cb-glyph-inside.px-icon {
  position: absolute;
  top: 55%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: var(--cb-glyph-inside);
  height: var(--cb-glyph-inside);
  color: rgb(var(--c-accent));
}

/* Generic fallback box for entries with no resolvable glyph. Used by
   Filer / Info; the desktop uses its own taller mini-window placeholder. */
.cb-glyph-fallback {
  width: calc(var(--cb-glyph-icon) - 2px);
  height: calc(var(--cb-glyph-icon) - 6px);
  border: 1px solid rgb(var(--c-accent) / 0.55);
  background: var(--bg-window);
}

/* Alias/shortcut badge — small ↗ arrow in a bordered box pinned to the
   glyph's lower-left corner. Surface-agnostic: any glyph element with
   .cb-alias-glyph picks it up (Filer tiles, desktop icons, etc.).
   Renderers add the class when the entry is an alias or shortcut. */
.cb-alias-glyph { position: relative; }
.cb-alias-glyph::after {
  content: '';
  position: absolute;
  left: var(--cb-glyph-overlay-offset);
  bottom: var(--cb-glyph-overlay-offset);
  /* --cb-glyph-badge is content size; +1px border each side = badge + 2
     visual. The arrow inside is 2px smaller (1px border + 1px pad). */
  width: var(--cb-glyph-badge);
  height: var(--cb-glyph-badge);
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-fg) / 0.7);
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 7 7' shape-rendering='crispEdges'><path d='M1 1h5v5H5V3L2 6 1 5l3-3H1z' fill='%23284870'/></svg>");
  background-size: calc(var(--cb-glyph-badge) - 2px);
  background-position: center;
  background-repeat: no-repeat;
  image-rendering: pixelated;
}

/* Shared-folder badge — a "share" symbol in a bordered box pinned to
   the glyph's lower-left corner. Same box shape as alias so the visual
   hierarchy stays consistent; the symbol distinguishes the meaning.
   Renderers add .cb-shared-glyph when the entry's path is one of the
   configured shared roots (see vfs.isSharedPath).

   Two pseudo-elements: ::before draws the bordered box, ::after masks
   the SVG into a themed color block so the symbol picks up dark-mode
   tokens without a separate asset. */
.cb-shared-glyph { position: relative; }
.cb-shared-glyph::before {
  content: '';
  position: absolute;
  left: var(--cb-glyph-overlay-offset);
  bottom: var(--cb-glyph-overlay-offset);
  width: var(--cb-glyph-badge);
  height: var(--cb-glyph-badge);
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-fg) / 0.7);
}
.cb-shared-glyph::after {
  content: '';
  position: absolute;
  /* Inset 2px from ::before's visual edge (1px border + 1px pad) so the
     symbol centers inside the box at any badge size. */
  left: calc(var(--cb-glyph-overlay-offset) + 2px);
  bottom: calc(var(--cb-glyph-overlay-offset) + 2px);
  width: calc(var(--cb-glyph-badge) - 2px);
  height: calc(var(--cb-glyph-badge) - 2px);
  background-color: #284870;
  -webkit-mask: url(img/icons/hackernoon/solid/share-solid.svg) center/contain no-repeat;
  mask: url(img/icons/hackernoon/solid/share-solid.svg) center/contain no-repeat;
}

/* Shared raster glyph treatment. Any <img> stamped by paintGlyph (in
   icon-glyph.js) for shortcut-style entries (/Work, /Projects company
   logos) gets this class so the blueprint filter is owned in one
   place — renderers don't duplicate filter/image-rendering rules.
   Sizing fills the parent's icon box (.cb-filer-glyph, .cb-start-icon,
   etc.), so callers only have to size the container. */
.cb-blueprint-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  image-rendering: pixelated;
  filter: url(img/filters.svg#blueprint-light);
}

/* Full-color glyph counterpart to .cb-blueprint-img — used by paintGlyph
   for { avatarImg } specs (Buddies identicons in taskbar buttons, etc.).
   Sizing matches its parent slot; no tint filter is applied. */
.cb-avatar-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  image-rendering: pixelated;
}

/* ── Dark-mode tweaks ────────────────────────────────────────────────
   Rules using --c-accent / --c-fg already flip via tokens.css; only the
   alpha-tweaked and filter-swap cases live here. */
@media (prefers-color-scheme: dark) {
  .cb-blueprint-img       { filter: url(img/filters.svg#blueprint-dark); }
  .cb-alias-glyph::after {
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 7 7' shape-rendering='crispEdges'><path d='M1 1h5v5H5V3L2 6 1 5l3-3H1z' fill='%23a0c8ff'/></svg>");
  }
  .cb-shared-glyph::after {
    background-color: #a0c8ff;
  }
}
`;

// Inject globally so utility classes work for hand-stamped DOM that lives in
// document.body (file picker, dialogs, properties window, run dialog) — same
// place pre-Phase-4 had them via the base.css <link>.
injectGlobalCss(UTILITIES_CSS);

// Constructable sheet for shadow-root adoption — app-styles.js adopts this
// into every app's shadow root so utility classes inside app windows still
// match. Built lazily so headless `bun test` environments don't pay the
// parse cost.
let _sheet = null;
export function utilitiesSheet() {
  if (_sheet) return _sheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(UTILITIES_CSS);
  } catch {
    sheet.replace(UTILITIES_CSS).catch(() => {});
  }
  _sheet = sheet;
  return _sheet;
}
