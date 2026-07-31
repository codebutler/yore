// sdk/gui/desktop.ts — toolkit-tier adopted sheet for the desktop-icon
// chrome (the light-DOM half of the retired css/yore-desktop-icon.css).
//
// Shell-migration epic #420, desktop phase D2. `<yore-desktop>` /
// `<yore-desktop-icon>` are already plain elements, not registered custom
// elements (js/desktop/index.js, `document.createElement("yore-desktop-icon")`)
// — this phase just relocates their CSS the same way taskbar phase T2/T3
// relocated the taskbar/start-menu sheets (sdk/gui/taskbar.ts): verbatim
// into a toolkit-tier CONSTRUCTED CSSStyleSheet, adopted onto `document`
// exactly once, instead of a real `@import`.
//
// ── Why a SPLIT, not one wholesale relocation ──
// css/yore-desktop-icon.css had two halves with ZERO selector overlap:
//   - desktop-only, light-DOM chrome (`yore-desktop`, `yore-desktop-icon` +
//     its state classes, `.yore-desktop-glyph`, `.yore-desktop-name`) — this
//     file.
//   - shared tile behavior rules (`.yore-marquee`, `.yore-tile-rename` +
//     `:focus`) painted by js/icon-tile.js on THREE surfaces: the desktop
//     (light DOM, reached by this sheet already), and Filer's + the file
//     picker's shadow-DOM tile grids (which a document-adopted sheet can
//     NEVER reach — shadow roots don't inherit document.adoptedStyleSheets).
//     Those rules moved to js/icon-tile.js's own `TILE_CSS` /
//     `iconTileSheet()` instead, so Filer/picker can adopt them into their
//     own shadow roots exactly as they used to adopt yore-desktop-icon.css.
// Merging the two into one sheet here would only fix the desktop (which
// already worked) and leave Filer/picker with NO tile styling at all —
// hence the split, not a straight file-move.
//
// ── Why verbatim relocation, not inlining onto toolkit widgets ──
// `yore-desktop`/`yore-desktop-icon` aren't toolkit widgets — they're plain
// elements stamped by js/desktop/index.js's own renderer, so there's no
// widget-class call site to attach an inline default to. Same posture as
// sdk/gui/taskbar.ts's TASKBAR_CSS: a pure relocation, same selectors, same
// cascade shape, different delivery mechanism (constructed sheet vs. a real
// `@import`).
//
// ── Parity ledger — source file → destination ──
//   css/yore-desktop-icon.css (desktop-only rules) → DESKTOP_CSS below
//     (verbatim, incl. comments — the icon-drag pointer-events rationale,
//     the `.dragging` no-pointer-events-none note, the muted-selected
//     tag-agnostic-union note for the WindowSurface cutover)
//   css/yore-desktop-icon.css (shared tile rules: .yore-marquee,
//     .yore-tile-rename, .yore-tile-rename:focus) → js/icon-tile.js's
//     TILE_CSS / iconTileSheet()
//
// ── Cascade-origin note ──
// Adopted stylesheets sort AFTER every real `<link>`/`@import` sheet at
// equal specificity (constructed-sheet ordering rule — same as
// js/base-sheet.js's base.css/icons.css move and sdk/gui/taskbar.ts's
// taskbar/start-menu move). The one documented equal-specificity tie this
// sheet used to be party to — base.css's `.yore-glyph` size vars vs.
// `.yore-desktop-glyph`'s override (js/base-sheet.js's "six css/ files"
// comment) — still resolves the same way after the move: base.css/icons.css
// are ALSO adopted sheets now (js/base-sheet.js, installed at the top of
// js/main.js), so both sides of that tie are adopted sheets and their
// RELATIVE order (base.css's installDocumentBaseSheets() runs at
// js/main.js's very top, long before initDesktop() ever calls
// adoptDesktopStyles()) still puts `.yore-desktop-glyph` after `.yore-glyph` in
// adoptedStyleSheets — same winner as before the move, source order simply
// shifted from "real sheet beats adopted sheet" to "later-adopted sheet
// beats earlier-adopted sheet" (verified in Verification below by
// getComputedStyle on a desktop icon's glyph box).
//
// Adoption order relative to js/icon-tile.js's iconTileSheet() is
// IRRELEVANT — the two sheets have zero selector overlap (see the split
// note above), so which one lands in adoptedStyleSheets first can never
// change a cascade outcome.
//
// ── Idempotent, once-only adoption ──
// adoptDesktopStyles() is called (AWAITED) from the very first statement of
// initDesktop() (js/desktop/index.js), via a DYNAMIC import — never a
// static top-level import of this `.ts` file. js/desktop/index.js is
// itself statically imported at the very top of main.js's boot graph,
// which runs BEFORE main.js awaits `swControlled` (see main.js's
// `swControlled` comment) — a static import of a `.ts` module there would
// race first boot, exactly the dodge sdk/gui/taskbar.ts's
// adoptTaskbarStyles()/adoptStartMenuStyles() and js/app-mount.js's
// doMountWindow already take for sdk/gui/window-surface.ts. initDesktop()
// itself only runs from startSession(), which main.js gates on `await
// swControlled`, so the dynamic import is safe there. Unlike the taskbar's
// fire-and-forget `.then(...)`, this call is AWAITED — initDesktop()
// already awaits the VFS listing (rerender()) before stamping any icons, so
// awaiting the style adoption first guarantees no unstyled icon ever
// flashes (the taskbar's bar/menu children are stamped synchronously
// before their sheet settles, which is why that one can stay
// fire-and-forget; the desktop's icon stamping is async regardless, so
// there's no cost to awaiting here too).

let adopted = false;

const DESKTOP_CSS = `
/* Desktop icons: positioned absolutely inside <yore-desktop>, drag to
   reposition (icon-drag.js), double-click to open. */

yore-desktop {
  display: block;
  position: fixed;
  inset: 0;
  z-index: var(--z-desktop);
  /* Receive pointerdown so the rubber-band marquee can be scoped here
     rather than at the document level (where it would fight every other
     chrome surface). Windows / taskbar / menus stack above us via
     z-index so they still get their own clicks. Cursor stays the
     default arrow at rest — wireMarquee toggles body.yore-marquee-active
     during a drag-select, which swaps the cursor to crosshair globally
     (see css/cursors.css). */
  pointer-events: auto;
}
body.saver-active yore-desktop { display: none; }

yore-desktop-icon {
  position: absolute;
  width: 88px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 4px;
  pointer-events: auto;
  color: rgb(var(--c-fg) / 0.85);
  font-family: 'VT323', monospace;
  font-size: 13px;
  letter-spacing: 0.03em;
}
yore-desktop-icon.dragging {
  /* Source dims while the OS-rendered drag image follows the cursor.
     No pointer-events: none — HTML5 DnD doesn't need it (the drag is
     tracked at the OS level, not via DOM pointer events), and toggling
     pointer-events on the source can cause some browsers to cancel
     the in-flight drag. */
  opacity: 0.5;
}
yore-desktop-icon.drop-target {
  background: rgb(var(--c-accent) / 0.28);
  outline: 1px dashed rgb(var(--c-accent) / 0.8);
}

yore-desktop-icon.is-selected {
  background: rgb(var(--c-accent) / 0.18);
  outline: 1px dashed rgb(var(--c-accent) / 0.55);
}
/* Unfocused: any window has focus → desktop is "not the active surface",
   so muted gray rather than the accent color. Tag-agnostic union (Phase 3c's
   mountWindow cutover) so this still matches once a window is a
   WindowSurface \`.yore-window\` div instead of a \`<yore-window>\`. */
body:has(.yore-window.active) yore-desktop-icon.is-selected {
  background: rgb(var(--c-fg) / 0.08);
  outline-color: rgb(var(--c-fg) / 0.35);
}

/* Structural rules come from .yore-glyph in base.css — only the size
   vars are tuned here. */
.yore-desktop-glyph {
  --yore-glyph-size: 32px;
  --yore-glyph-icon: 28px;
  --yore-glyph-overlay: 14px;
}

.yore-desktop-name {
  max-width: 88px;
  text-align: center;
  line-height: 1.1;
  word-break: break-word;
}
`;

/**
 * Adopts the desktop-icon CSS onto `document.adoptedStyleSheets`. Idempotent
 * — safe to call more than once (only the first call does anything).
 */
export function adoptDesktopStyles(): void {
  if (adopted) return;
  adopted = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(DESKTOP_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}
