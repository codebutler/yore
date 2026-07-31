// Shared stylesheet bundle adopted into every isolated app's shadow root.
//
// Apps render their body inside a shadow root (see sdk/gui/window-surface.ts +
// js/app-mount.js's `isolated` manifest flag), which seals the page's CSS out and the app's
// CSS in. The trade-off is that *selector-based* global CSS no longer
// reaches the app — so the shared vocabulary every app leans on has to be
// adopted into the root explicitly.
//
// What's adopted (and why this list, not more):
//   - base.css (js/base-sheet.js) — the `*` reset, form-control styling, and
//                        the big library of shared utility classes
//                        (.yore-panel, .yore-list-item, .yore-toolbar-btn,
//                        .yore-split, …) that apps use directly in their
//                        markup. Owned by base-sheet.js (not a css/ file
//                        anymore) — see that module's header for why.
//   - icons.css (js/base-sheet.js) — the .px-* glyph classes (mask-image
//                        based, so they do NOT cross the boundary on their
//                        own). Same shared module as base.css above.
//   - window-body.css (embedded in THIS module, `WINDOW_BODY_CSS` below) —
//                        the app-body half of the old yore-window.css
//                        (.yore-body-inner, .yore-scroll, .filter-btn,
//                        yore-toolbar, yore-statusbar, …). Split out of
//                        yore-window.css into its own css/ file in Phase 3e of
//                        the shell-migration epic (#420) once every app
//                        window became a WindowSurface `.yore-window` div
//                        (Phase 3c) rather than a real `<yore-window>` — the
//                        OTHER half of yore-window.css (its window-FRAME
//                        selectors: yore-window, yore-titlebar, …) had become
//                        pure dead weight in every app root (a rule shaped
//                        like `yore-window .foo { … }` can never match inside
//                        a shadow root regardless of DOM shape: the
//                        selector's own `yore-window`/`yore-body` ancestor
//                        requirement is satisfied only in the light DOM).
//                        The frame half was later deleted outright once the
//                        wayland compositor's guest windows also became
//                        WindowSurfaces — WindowSurface's own `FRAME_CSS`
//                        (sdk/gui/window-surface.ts) is the sole surviving
//                        copy of that chrome.
//                        Absorbed HERE (rather than kept as its own css/
//                        file fetched via importCss) in a later shell-
//                        migration phase, once window-body.css turned out to
//                        have EXACTLY the same shape as base.css/icons.css
//                        when those two moved into js/base-sheet.js (#488):
//                        it's reachable ONLY via app shadow-root adoption —
//                        no `@import` in css/main.css, no light-DOM
//                        consumer (`:host([mobile])`/`:host-context(...)`
//                        rules are meaningless outside a shadow root, and
//                        the plain-tag/class rules — yore-toolbar,
//                        yore-statusbar, .filter-btn, .yore-body-inner,
//                        .yore-scroll — have no matching light-DOM markup;
//                        verified via grep of the whole tree) — so, like
//                        base.css/icons.css, there was no reason left to
//                        pay a `fetch()` + `sheet.replace()` microtask hop
//                        for it on every cold module load when a
//                        synchronous `sheet.replaceSync()` (this module is
//                        ALREADY a dynamic, post-SW-controlled import — see
//                        `appBaseSheets()`'s own doc comment below — so
//                        there's no first-boot-race reason to keep it a
//                        separately-fetched file either) does the same job
//                        with one fewer network round-trip and one fewer
//                        promise per window mount. window-body.css declares
//                        no `url(...)` references (confirmed — nothing to
//                        run through css-import.js's `absolutizeUrls`,
//                        unlike base.css/icons.css which DO reference
//                        `img/icons/...` and need it), so the embedded copy
//                        needs no base-URL rewriting either. Same
//                        parity-ledger relocation pattern as
//                        sdk/gui/taskbar.ts's `TASKBAR_CSS`/`START_MENU_CSS`
//                        (verbatim rule text, not re-inlined onto any
//                        toolkit widget — window-body.css's yore-toolbar/
//                        yore-statusbar rules are still what styles the
//                        LEGACY `<yore-toolbar>`/`<yore-statusbar>` tags that
//                        toy-shell/chopper/wasm4/page still construct
//                        directly; sdk/gui/toolkit.ts's `Toolbar`/
//                        `StatusBar` widgets separately reproduce the same
//                        recipe as fluent inline styles and say so in their
//                        own "keep in sync with" comments — see
//                        `windowBodySheet()`/`layeredWindowBodySheet()`
//                        below for the two accessors), just a different
//                        DELIVERY mechanism (constructed sheet built once in
//                        JS vs. a real `.css` file fetched per window).
//                        `css/window-body.css` itself is deleted — this
//                        module is the sole surviving copy.
//   - scrollbar.css (js/base-sheet.js, `scrollbarSheet()`) — the custom
//                        webkit scrollbar look (16px + the 10px
//                        .yore-scroll-thin variant). Lives in base-sheet.js,
//                        not this module, because — like base.css/icons.css
//                        — it also needs DOCUMENT-level adoption
//                        (installDocumentBaseSheets()); see that module's
//                        header for the full three-audience story (document,
//                        every app shadow root via this module's
//                        appBaseSheets()/layeredBaseSheets() below, and
//                        content iframes via an inline `<style>`).
//   - yore-table.css (embedded in THIS module, `CB_TABLE_CSS` below) — the
//                        <yore-table> data grid is light-DOM (it renders a
//                        real <table> into the app's shadow, not its own),
//                        so like window-body.css above it needs adopting
//                        rather than being self-contained. Adopting it here
//                        (once, by reference, into every app root) means the
//                        DataTable widget and the raw element are BOTH
//                        styled with no per-app plumbing and no async
//                        fetch/FOUC — its `yore-table`-scoped rules are inert
//                        in windows without a table. Absorbed here in the
//                        same shell-migration epic #420 close-out that moved
//                        window-body.css: grepping the whole tree found no
//                        light-DOM (non-shadow) `yore-table-el`/`yore-table-host`
//                        consumer — both `sdk/gui/toolkit.ts`'s `DataTable`
//                        widget and the one raw `createTableGrid()` caller
//                        (js/folder-view.js) render into a shadow root
//                        (Filer/file-picker windows, both mounted via
//                        `mountWindow`), so yore-table.css's old
//                        `@import "yore-table.css"` in css/main.css was dead
//                        weight — same shape as window-body.css's own
//                        already-dead main.css entry before it was dropped.
//                        `css/yore-table.css` itself is deleted — this module
//                        is the sole surviving copy.
//
// What's NOT here (on purpose):
//   - Theme tokens + cursor vars (css/tokens.css, css/cursors.css) are
//     custom properties declared on :root. Custom properties are inherited,
//     so they cross the shadow boundary for free — re-adopting them would
//     be dead weight. (They also each have a hard runtime blocker to ever
//     becoming a JS-owned sheet — see js/base-sheet.js's header.)
//   - Truly self-contained components (seek-bar, …) carry
//     their own CSS in their OWN nested shadow root, so apps don't adopt
//     those. (EmptyState/Tabs/TabbedPane/Sidebar/Tree/ShareStatus used to be
//     wrapped custom elements in this category — yore-empty/yore-tabs/yore-sidebar/
//     yore-tree/yore-share-status — but sdk/gui/toolkit.ts now renders them as plain elements
//     with compiled pseudo-state classes, so there's no shadow root left to
//     adopt CSS into.)

import {
  baseSheet,
  iconsSheet,
  scrollbarSheet,
  layeredBaseSheet,
  layeredIconsSheet,
  layeredScrollbarSheet,
} from "./base-sheet.ts";

// The app-body chrome rules, verbatim from the retired css/window-body.css
// (see the module header above for why this one moved to a constructed
// sheet built in JS instead of staying a fetched css/ file). No `url(...)`
// references, so — unlike base.css/icons.css in js/base-sheet.js — no
// base-URL absolutization is needed before `sheet.replaceSync()`.
const WINDOW_BODY_CSS = `
/* The APP-BODY half of the settling-window transition (yore-window.css keeps
   the FRAME half — the window's own transform/width/opacity). NOTE: this
   selector is \`yore-window.settling <descendant>\` — a host-anchored compound
   that can never actually match: the adopted-into-shadow copy has no
   \`yore-window\` ancestor inside the shadow tree (the host lives outside the
   boundary), and a document-level copy can't reach \`.yore-body-inner\`/
   \`.file-grid\`/\`.yore-scroll\` because those classes live INSIDE an app's
   shadow root, not as light-DOM descendants of \`yore-window\`. This is very
   likely dead in both copies today (and \`.yore-body-inner\`/\`.file-grid\`
   specifically are not assigned by any JS in this codebase at all — see the
   note below) — preserved verbatim rather than "fixed" per the project's
   port-what-painted rule. */
yore-window.settling .yore-body-inner,
yore-window.settling .file-grid,
yore-window.settling .yore-scroll {
    transition: height 0.16s cubic-bezier(0.2, 0.85, 0.3, 1);
}

/* Paper scrollbar — the APP-BODY half of the paper skin (the FRAME half —
   titlebar/close/title-pill/resize chrome — moved into WindowSurface's own
   FRAME_CSS in sdk/gui/window-surface.ts, since a WindowSurface's compact/
   accent titlebar metrics are set inline at construction and can't be
   reached from an adopted stylesheet). These rules act through this
   sheet's SHADOW adoption (this file is in every app root's base
   sheets); :host-context reads the skin attribute off the light-DOM host
   — re-keyed to the tag-agnostic union so it matches BOTH a real
   \`<yore-window>\` (the wayland compositor) and a \`.yore-window\` (WindowSurface,
   post-3c). Same 10px shrink as the group-cluster subordinates; the thumb
   color is the inherited --paper-thumb. Inactive papers paint the
   scrollbar transparent (not display:none) so the 10px gutter stays
   reserved and content doesn't reflow when the window toggles active. */
:host-context(.yore-window[skin="paper"]) ::-webkit-scrollbar {
    width: 10px;
}
:host-context(.yore-window[skin="paper"]) ::-webkit-scrollbar-button:vertical:start:decrement,
:host-context(.yore-window[skin="paper"]) ::-webkit-scrollbar-button:vertical:end:increment {
    height: 10px;
}
:host-context(.yore-window[skin="paper"]) ::-webkit-scrollbar-thumb {
    background: var(--paper-thumb);
}
:host-context(.yore-window[skin="paper"]) ::-webkit-scrollbar-thumb:hover {
    background: var(--paper-thumb);
    filter: brightness(0.9);
}
:host-context(.yore-window[skin="paper"]:not(.active)) ::-webkit-scrollbar-track,
:host-context(.yore-window[skin="paper"]:not(.active)) ::-webkit-scrollbar-corner {
    background: transparent;
    border-color: transparent;
}
:host-context(.yore-window[skin="paper"]:not(.active)) ::-webkit-scrollbar-thumb {
    background: transparent;
}
:host-context(.yore-window[skin="paper"]:not(.active)) ::-webkit-scrollbar-button:vertical {
    background-color: transparent;
    background-image: none;
    border-color: transparent;
}

/* Toolbar — the shared chrome strip every app's toolbar should use.
   Apps wrap their toolbar buttons in \`<yore-toolbar class="<app>-toolbar">\`
   so the descendant selectors below give them touch-target sizing,
   consistent padding, etc. for free on mobile. Per-app CSS adds visual
   tweaks (gap, custom button borders) without re-declaring layout. */
yore-toolbar {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    min-height: 30px;
    gap: 4px;
    padding: 4px 6px;
    border-bottom: 1px solid rgb(var(--c-accent) / 0.3);
    background: rgb(var(--c-accent) / 0.04);
    box-sizing: border-box;
    min-width: 0;
    /* Default to clipping toolbar overflow — apps with toolbars wider than
     their windows (Calendar, Mail compose) used to bleed buttons out the
     right edge. Apps that want a scrolling toolbar can opt in with
     overflow-x: auto via their per-app stylesheet. */
    overflow: hidden;
}
/* On mobile, toolbars wrap instead of clipping their overflow off the right
   edge. App toolbars live inside the window's shadow root, where the light-DOM
   \`html.mobile\` selector can't reach — so the \`:host([mobile])\` variant (this
   sheet is adopted into every app root) is what actually applies in-app. The
   \`html.mobile\` form is kept for any light-DOM/system toolbars. Without the
   :host form, apps that don't hardcode their own flex-wrap (Slide, Viewer, …)
   kept nowrap toolbars on mobile and clipped buttons off-screen. */
html.mobile yore-toolbar,
:host([mobile]) yore-toolbar {
    flex-wrap: wrap;
    row-gap: 6px;
}
.filter-btn {
    font-family: "VT323", monospace;
    font-size: 14px;
    letter-spacing: 0.05em;
    padding: 2px 12px;
    border: 1px solid transparent;
    background: none;
    cursor: var(--cursor-pointer);
    line-height: 18px;
    transition:
        background 0.15s ease,
        border-color 0.15s ease,
        color 0.15s ease;
    color: rgb(var(--c-fg) / 0.55);
}
.filter-btn:hover {
    background: rgb(var(--c-accent) / 0.08);
}
.filter-btn.active {
    color: rgb(var(--c-fg) / 0.9);
    border-color: rgb(var(--c-accent) / 0.4);
    background: var(--bg-window);
}

/* Body content area. NOTE: \`.yore-body-inner\` and \`.file-grid\` are not
   assigned by any JS in this codebase as of the Phase 3e split (grepped
   the whole tree) — these rules may be entirely dead already, kept
   verbatim rather than removed per the port-what-painted rule. */
.yore-body-inner {
    padding: 10px 12px;
}
.yore-body-inner,
.file-grid {
    background-image:
        linear-gradient(to right, var(--win-grid) 1px, transparent 1px),
        linear-gradient(to bottom, var(--win-grid) 1px, transparent 1px);
    background-size: 10px 10px;
    background-attachment: local;
    --win-grid: rgb(var(--c-accent) / 0.018);
}
#content .yore-body-inner p {
    margin: 0;
    padding: 0;
}
#content .yore-body-inner p + p {
    margin-top: 12px;
}
#content .yore-body-inner p a {
    color: inherit;
    text-decoration: underline;
    text-decoration-style: dotted;
    text-decoration-thickness: 1px;
    text-underline-offset: 3px;
    font: inherit;
    cursor: var(--cursor-pointer);
    text-decoration-color: rgb(var(--c-accent) / 0.4);
}
#content .yore-body-inner p a:hover {
    color: rgb(var(--c-accent) / 1);
    text-decoration-color: rgb(var(--c-accent) / 0.8);
}

/* Statusbar */
yore-statusbar {
    display: flex;
    align-items: center;
    min-height: 26px;
    border-top: 1px solid rgb(var(--c-accent) / 0.3);
    padding: 4px 10px;
    font-family: "VT323", monospace;
    font-size: 14px;
    color: rgb(var(--c-fg) / 0.5);
    background: rgb(var(--c-accent) / 0.06);
    /* Status text must never wrap — a status bar that grows another row
     pushes the rest of the chrome around and reads as broken. Truncate
     overflow with an ellipsis instead. Flex children with their own
     min-width:0 still get the same treatment via inheritance. */
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
/* Direct flex children need their own min-width:0 + overflow rule for
   ellipsis to apply inside the flex item. */
yore-statusbar > * {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
yore-statusbar a {
    color: rgb(var(--c-accent) / 0.85);
    text-decoration: underline;
}
yore-statusbar a:hover {
    color: rgb(var(--c-accent));
}

/* Scrollable inner body */
.yore-scroll {
    height: calc(100vh - 260px);
    overflow-y: scroll !important;
    overflow-x: hidden;
}

/* Webkit scrollbar styling lives in css/scrollbar.css now (single source,
   delivered to the document via main.css, to app shadow roots via
   app-styles.js, and to content iframes via markdown.js). */

/* Dark-mode tweaks (app-body half — see yore-window.css for the frame half). */
@media (prefers-color-scheme: dark) {
    yore-toolbar {
        border-bottom-color: rgb(var(--c-accent) / 0.25);
        background: rgb(var(--c-accent) / 0.03);
    }
    .filter-btn {
        color: rgb(var(--c-fg) / 0.85);
    }
    .filter-btn:hover {
        background: rgb(var(--c-accent) / 0.06);
    }
    .filter-btn.active {
        color: rgb(var(--c-fg) / 0.9);
        border-color: rgb(var(--c-accent) / 0.45);
    }
    .yore-body-inner,
    .file-grid {
        --win-grid: rgb(var(--c-accent) / 0.015);
    }
    #content .yore-body-inner p a {
        text-decoration-color: rgb(var(--c-accent) / 0.5);
    }
    #content .yore-body-inner p a:hover {
        color: rgb(var(--c-fg) / 1);
        text-decoration-color: rgb(var(--c-accent) / 0.9);
    }
    yore-statusbar {
        border-top-color: rgb(var(--c-accent) / 0.25);
        color: rgb(var(--c-fg) / 0.85);
        background: rgb(var(--c-accent) / 0.05);
    }
    /* Dark-mode scrollbar tweaks moved to css/scrollbar.css. */
}

/* ── Mobile (Windows CE), app-body half ─────────────────────────────
   yore-window.css keeps the FRAME-half mobile rules (titlebar/resize/border
   removal, group-cluster visibility). These are the two body-content bits:
   the .yore-scroll height override, and the touch-target toolbar sizing that
   applies to every <yore-toolbar> across the app. NOTE: like the settling
   rule above, \`html.mobile yore-window .yore-scroll\` is a host-anchored
   descendant selector that can't cross the shadow boundary — \`.yore-scroll\`
   lives inside an app's shadow root, never as a light-DOM descendant of
   \`yore-window\`. The bare \`html.mobile yore-toolbar …\` rules below have the
   same shape as the \`html.mobile yore-toolbar\` line earlier in this file
   (already flagged there as reachable only for light-DOM/system toolbars,
   with \`:host([mobile])\` as the shadow-reachable form) — kept verbatim; a
   quick empirical check during the original css/window-body.css split found
   \`:host([mobile])\` doesn't currently fire for WindowSurface-hosted
   toolbars either (the \`mobile\` attribute isn't stamped onto a
   WindowSurface's body host the way yore-window.js stamps it for a real
   \`<yore-window>\`), which is a pre-existing gap unrelated to that file split
   — not fixed here. */
/* .yore-scroll defaults to calc(100vh - 260px), assuming desktop chrome
   offsets. Flex layout sizes it directly on mobile — clear the calc. */
html.mobile yore-window .yore-scroll {
    height: auto;
}

/* Mobile toolbar sizing — applies to every <yore-toolbar> across the app
   (Filer, Browser, Cards, Cam, Groove, Registry, …). Apps keep their own
   button visual styles; this just enforces touch target geometry. */
html.mobile yore-toolbar {
    min-height: 44px;
    padding: 4px 8px;
    gap: 6px;
}
html.mobile yore-toolbar button,
html.mobile yore-toolbar select {
    min-height: 36px;
    min-width: 36px;
    font-size: 16px;
}
html.mobile yore-toolbar .filter-btn {
    font-size: 17px;
    padding: 8px 14px;
    line-height: 20px;
}
html.mobile yore-toolbar .px-icon {
    width: 20px;
    height: 20px;
}
html.mobile yore-toolbar input[type="text"],
html.mobile yore-toolbar input:not([type]) {
    font-size: 16px;
    min-height: 36px;
    padding: 6px 10px;
}
`;

function buildWindowBodySheet(layerName?: string) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(layerName ? `@layer ${layerName} {\n${WINDOW_BODY_CSS}\n}` : WINDOW_BODY_CSS);
  return sheet;
}

let windowBodySheetCache: CSSStyleSheet | null = null;
const layeredWindowBodySheetCache = new Map<string, CSSStyleSheet>();

// The shared, unlayered window-body sheet — built once, cached, and safe to
// adopt by reference into any number of shadow roots (same contract as
// js/base-sheet.js's `baseSheet()`/`iconsSheet()`).
export function windowBodySheet() {
  return (windowBodySheetCache ??= buildWindowBodySheet());
}

// Toolkit-window variant: the same text wrapped in `@layer ${layerName}` —
// see `layeredBaseSheets()` below for the full rationale (identical to the
// one js/base-sheet.js documents for its own `layeredBaseSheet()`).
export function layeredWindowBodySheet(layerName: string) {
  let sheet = layeredWindowBodySheetCache.get(layerName);
  if (!sheet) {
    sheet = buildWindowBodySheet(layerName);
    layeredWindowBodySheetCache.set(layerName, sheet);
  }
  return sheet;
}

// yore-table.css — the <yore-table> data grid rules, verbatim from the retired
// css/yore-table.css (see the module header above for why this one moved to a
// constructed sheet built in JS instead of staying a fetched css/ file, same
// as window-body.css). No `url(...)` references (confirmed — the sort
// indicator glyph is a `.px-*` class from icons.css, not an inline image),
// so no base-URL absolutization is needed before `sheet.replaceSync()`.
const CB_TABLE_CSS = `
.yore-table-host {
  display: block;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  position: relative;
  /* No \`flex: 1\` default — the table sizes to its content. Apps that
     want it to fill a flex column container add it explicitly (see
     internals/style.css). The fill-default was wrong because some
     panes legitimately want sibling buttons/footers visible below a
     short table (Wire roots/downloads, Library page footer, etc.). */
}

.yore-table-el {
  width: 100%;
  border-collapse: collapse;
  font-family: 'VT323', monospace;
  font-size: 15px;
  color: rgb(var(--c-fg) / 0.9);
  table-layout: fixed;
}

.yore-table-el thead th {
  /* sticky on its own creates a positioning context for the absolute-
     positioned resize handle child — no separate \`position: relative\`
     needed. */
  position: sticky;
  top: 0;
  z-index: 1;
  text-align: left;
  font-weight: 600;
  padding: 2px 10px;
  /* Sticky thead sits ON TOP of scrolled body rows — background MUST be
     opaque so the rows beneath don't show through. Solid bg-window base
     + accent-tint overlay = tinted-but-opaque. */
  background-color: var(--bg-window);
  background-image: linear-gradient(rgb(var(--c-accent) / 0.12), rgb(var(--c-accent) / 0.12));
  color: rgb(var(--c-fg) / 0.95);
  border-bottom: 1px solid rgb(var(--c-accent) / 0.4);
  user-select: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-sizing: border-box;
}
.yore-table-el thead th.yore-table-th-sortable { cursor: var(--cursor-pointer); }
.yore-table-el thead th.yore-table-th-sortable:hover {
  background-image: linear-gradient(rgb(var(--c-accent) / 0.22), rgb(var(--c-accent) / 0.22));
}
.yore-table-el thead th.yore-table-th-drag-over-left {
  box-shadow: inset 2px 0 0 0 rgb(var(--c-accent));
}
.yore-table-el thead th.yore-table-th-drag-over-right {
  box-shadow: inset -2px 0 0 0 rgb(var(--c-accent));
}

.yore-table-el .yore-table-th-label { display: inline-block; vertical-align: middle; }
/* Sort indicator: a real SVG glyph from icons.css, not a unicode arrow. */
.yore-table-el .yore-table-sort-ind {
  display: inline-block;
  margin-left: 4px;
  width: 12px;
  height: 12px;
  vertical-align: middle;
  opacity: 0.85;
}

/* Resize handle — sits on the right edge of each header cell. */
.yore-table-el .yore-table-resize-handle {
  position: absolute;
  top: 0;
  right: 0;
  width: 6px;
  height: 100%;
  cursor: var(--cursor-col-resize);
  user-select: none;
  touch-action: none;
  background: transparent;
}
.yore-table-el .yore-table-resize-handle:hover,
.yore-table-el .yore-table-resize-handle.is-resizing {
  background: rgb(var(--c-accent) / 0.5);
}

.yore-table-el tbody tr               { border-bottom: 1px solid rgb(var(--c-accent) / 0.12); }
.yore-table-el tbody tr:nth-child(odd){ background: rgb(var(--c-accent) / 0.04); }
.yore-table-el tbody tr:hover         { background: rgb(var(--c-accent) / 0.1); cursor: var(--cursor-pointer); }
.yore-table-el tbody tr.is-selected   { background: rgb(var(--c-accent) / 0.22); }
.yore-table-el tbody td {
  padding: 4px 10px;
  vertical-align: middle;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-sizing: border-box;
}
`;

function buildCbTableSheet(layerName?: string) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(layerName ? `@layer ${layerName} {\n${CB_TABLE_CSS}\n}` : CB_TABLE_CSS);
  return sheet;
}

let cbTableSheetCache: CSSStyleSheet | null = null;
const layeredCbTableSheetCache = new Map<string, CSSStyleSheet>();

// The shared, unlayered yore-table sheet — built once, cached, and safe to
// adopt by reference into any number of shadow roots (same contract as
// js/base-sheet.js's `baseSheet()`/`iconsSheet()` and this module's own
// `windowBodySheet()`).
export function cbTableSheet() {
  return (cbTableSheetCache ??= buildCbTableSheet());
}

// Toolkit-window variant: the same text wrapped in `@layer ${layerName}` —
// see `layeredBaseSheets()` below for the full rationale (identical to the
// one js/base-sheet.js documents for its own `layeredBaseSheet()`).
export function layeredCbTableSheet(layerName: string) {
  let sheet = layeredCbTableSheetCache.get(layerName);
  if (!sheet) {
    sheet = buildCbTableSheet(layerName);
    layeredCbTableSheetCache.set(layerName, sheet);
  }
  return sheet;
}

type BaseSheetTuple = [
  CSSStyleSheet,
  CSSStyleSheet,
  CSSStyleSheet,
  CSSStyleSheet,
  CSSStyleSheet,
  CSSStyleSheet,
];
let basePromise: Promise<BaseSheetTuple> | null = null;
let layeredBasePromise: Promise<BaseSheetTuple> | null = null;

// The named layer classic base-sheet rules are wrapped in for toolkit
// windows (see `layeredBaseSheets()` below) — declared LOWEST-priority by
// virtue of being adopted (and therefore its `@layer` statement encountered)
// before the toolkit's own `styleSheet()` declares its 7 named layers
// (base < groupHover < ... < focus, sdk/gui/style-rule.ts), so even a
// toolkit widget's lowest ("base") layer outranks it. Named (not anonymous)
// so it's stable/identifiable if another sheet ever needs to reference it.
export const LEGACY_BASE_LAYER = "legacy-base";

// The shared base sheets, constructed once and shared by reference across
// every app shadow root (constructable stylesheets can be adopted into any
// number of roots).
//
// The toolkit's `styleRule` sheet (sdk/gui/style-rule.ts) rides along here
// too: a single CSSStyleSheet instance, adopted by reference into every
// window's base list — including a window mounted BEFORE any widget ever
// calls `styleRule` (the reference is adopted empty and just grows in
// place — no re-adoption needed later) and a cache-hit window that reuses
// an already-mounted shadow root (its adoptedStyleSheets array already
// holds this same reference, so it picks up every rule inserted since,
// live). Loaded via dynamic `import()` (not a static one) so a page that
// never mounts a toolkit app never pays for it, and so this module —
// reachable only via app-mount.js's OWN dynamic import, never a static
// chain from js/main.js — never has to load a `.ts` file before the
// service worker is controlling the page (see CLAUDE.md's TypeScript
// section: "a page must be SW-controlled before it imports .ts").
export function appBaseSheets() {
  if (!basePromise) {
    basePromise = Promise.all([
      baseSheet(),
      iconsSheet(),
      scrollbarSheet(),
      windowBodySheet(),
      cbTableSheet(),
      import("../sdk/gui/style-rule.ts").then((m) => m.styleSheet()),
    ]);
  }
  return basePromise;
}

// Toolkit-only variant of appBaseSheets(): the same base files, but their
// rules are wrapped in `@layer legacy-base` instead of left unlayered — see
// `sdk/gui/toolkit.ts`'s Widget pseudo-state machinery (hover/press/selected/
// focus are now real CSS, routed through style-rule.ts's named layers). CSS
// cascade layers put ANY unlayered rule ahead of EVERY named layer regardless
// of specificity or source order (e.g. base.css's `button:hover` — matching
// the OS-standard Button widget's own `<button>` tag — would otherwise always
// win over a toolkit widget's compiled `:hover` class, even one that
// deliberately overrides the default, like GhostButton's "no hover wash").
// Wrapping base.css et al. in a layer here (toolkit windows only — classic
// apps keep the unwrapped `appBaseSheets()` above, unaffected) lets even the
// toolkit's lowest-priority "base" layer outrank it, with no `!important`
// anywhere (which would also invert the toolkit's own hover<press<...<focus
// ordering — cascade layers reverse priority for `!important` declarations).
export function layeredBaseSheets() {
  if (!layeredBasePromise) {
    layeredBasePromise = Promise.all([
      layeredBaseSheet(LEGACY_BASE_LAYER),
      layeredIconsSheet(LEGACY_BASE_LAYER),
      layeredScrollbarSheet(LEGACY_BASE_LAYER),
      layeredWindowBodySheet(LEGACY_BASE_LAYER),
      layeredCbTableSheet(LEGACY_BASE_LAYER),
      import("../sdk/gui/style-rule.ts").then((m) => m.styleSheet()),
    ]);
  }
  return layeredBasePromise;
}

// Resolve the full adopted-stylesheet list for an isolated window: the
// shared base followed by the app's own sheet(s). `styles` entries may be
// CSSStyleSheet instances or promises of one (importCss returns a promise),
// in any mix. App sheets come last so they win specificity ties with base.
// `opts.layeredBase` (toolkit windows only — see gui-app.ts) swaps in
// `layeredBaseSheets()` instead of the default unlayered `appBaseSheets()`.
export async function resolveAppSheets(
  styles: Array<CSSStyleSheet | Promise<CSSStyleSheet>> | undefined,
  opts: { layeredBase?: boolean } = {},
) {
  const base = await (opts.layeredBase ? layeredBaseSheets() : appBaseSheets());
  const own = Array.isArray(styles) ? await Promise.all(styles) : [];
  return [...base, ...own];
}
