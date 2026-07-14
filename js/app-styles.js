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
//                        (.cb-panel, .cb-list-item, .cb-toolbar-btn,
//                        .cb-split, …) that apps use directly in their
//                        markup. Owned by base-sheet.js (not a css/ file
//                        anymore) — see that module's header for why.
//   - icons.css (js/base-sheet.js) — the .px-* glyph classes (mask-image
//                        based, so they do NOT cross the boundary on their
//                        own). Same shared module as base.css above.
//   - css/window-body.css — the app-body half of the old cb-window.css
//                        (.cb-body-inner, .cb-scroll, .filter-btn,
//                        cb-toolbar, cb-statusbar, …). Split out in Phase 3e
//                        of the shell-migration epic (#420): once every app
//                        window became a WindowSurface `.tk-window` div
//                        (Phase 3c) rather than a real `<cb-window>`, the
//                        OTHER half of cb-window.css — its window-FRAME
//                        selectors (cb-window, cb-titlebar, …) — became pure
//                        dead weight in every app root (they can never match
//                        inside a shadow root regardless of DOM shape: the
//                        selector's own `cb-window`/`cb-body` ancestor
//                        requirement is satisfied only in the light DOM, by
//                        the wayland compositor's real guest-window frames).
//                        Adopting the whole (now frame-only) cb-window.css
//                        "instead of a fragile extract" was the pre-3e
//                        rationale; post-cutover that inverts — the extract
//                        (this file) IS what apps need, and leaving the dead
//                        frame selectors adopted everywhere just blocked
//                        cb-window.css from ever becoming deletable. The
//                        wayland compositor migrated off `<cb-window>` too
//                        (its guest windows are WindowSurfaces since Phase
//                        3c), so the epic's close-out deleted both
//                        css/cb-window.css and js/components/cb-window.js —
//                        WindowSurface's own `FRAME_CSS`
//                        (sdk/gui/window-surface.ts) is the sole surviving
//                        copy of that chrome.
//   - css/scrollbar.css — the custom webkit scrollbar look (16px + the 10px
//                        .cb-scroll-thin variant). Split out of cb-window.css
//                        so the SAME sheet also links into content iframes
//                        (Help articles etc.), which adopt none of this.
//   - css/cb-table.css — the <cb-table> data grid is light-DOM (it renders a
//                        real <table> into the app's shadow, not its own),
//                        so like cb-window.css it needs adopting rather than
//                        being self-contained. Adopting it here (once, by
//                        reference, into every app root) means the DataTable
//                        widget and the raw element are BOTH styled with no
//                        per-app plumbing and no async fetch/FOUC — its
//                        `cb-table`-scoped rules are inert in windows without
//                        a table.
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
//     wrapped custom elements in this category — cb-empty/cb-tabs/cb-sidebar/
//     cb-tree/cb-share-status — but sdk/gui/toolkit.ts now renders them as plain elements
//     with compiled pseudo-state classes, so there's no shadow root left to
//     adopt CSS into.)

import { importCss, importCssLayered } from "./css-import.js";
import { baseSheet, iconsSheet, layeredBaseSheet, layeredIconsSheet } from "./base-sheet.js";

// window-body.css/cb-table.css still live as real css/ files, fetched via
// importCss — only base.css/icons.css moved into base-sheet.js (see its
// header for why those two specifically were safe to absorb). cb-window.css
// itself is NOT in this list as of Phase 3e — see the comment above.
const REMAINING_BASE_FILES = [
  "../css/window-body.css",
  "../css/scrollbar.css",
  "../css/cb-table.css",
];

let basePromise = null;
let layeredBasePromise = null;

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
      ...REMAINING_BASE_FILES.map((f) => importCss(import.meta.url, f)),
      import("../sdk/gui/style-rule.ts").then((m) => m.styleSheet()),
    ]);
  }
  return basePromise;
}

// Toolkit-only variant of appBaseSheets(): the same 4 base files, but their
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
      ...REMAINING_BASE_FILES.map((f) => importCssLayered(import.meta.url, f, LEGACY_BASE_LAYER)),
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
export async function resolveAppSheets(styles, opts = {}) {
  const base = await (opts.layeredBase ? layeredBaseSheets() : appBaseSheets());
  const own = Array.isArray(styles) ? await Promise.all(styles) : [];
  return [...base, ...own];
}
