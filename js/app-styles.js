// Shared stylesheet bundle adopted into every isolated app's shadow root.
//
// Apps render their body inside a shadow root (see cb-window.js + the
// `isolated` manifest flag), which seals the page's CSS out and the app's
// CSS in. The trade-off is that *selector-based* global CSS no longer
// reaches the app — so the shared vocabulary every app leans on has to be
// adopted into the root explicitly.
//
// What's adopted (and why this list, not more):
//   - css/reset.css    — the `*` reset (box-sizing, margin/padding zeroing,
//                        html/body sizing, default font, body-text
//                        selection model). Universal across every app.
//   - formControlsSheet() — input / textarea / select / button / range /
//                        progress chrome (was the form-control block of
//                        base.css). Phase 4: moved to
//                        pc-ui-styles/form-controls.js.
//   - utilitiesSheet() — the shared `.cb-*` utility-class library
//                        (was the big utility block of base.css). Phase 4:
//                        moved to pc-ui-styles/utilities.js.
//   - chromeSheet()    — the cb-window / cb-titlebar / cb-statusbar /
//                        scrollbar / .cb-body-inner / .cb-scroll /
//                        .filter-btn rules from the Window widget.
//   - sidebarSheet()   — Sidebar widget rules (was css/cb-sidebar.css).
//   - toolbarSheet()   — Toolbar widget rules.
//   - emptySheet()     — Empty widget rules (was css/cb-empty.css).
//   - shareStatusSheet() — ShareStatus widget rules
//                        (was css/cb-share-status.css).
//   - selectSheet()    — cb-select rules from the Select widget.
//   - pc-ui-styles/tree.css — Tree widget row chrome (was css/cb-tree.css).
//   - tableLegacySheet() — .cb-table-legacy chrome from the Table widget
//                        for imperative createTableElement() consumers
//                        (folder-view, internals) — was css/cb-table.css.
//
// What's NOT here (on purpose):
//   - Theme tokens + cursor vars (css/tokens.css, css/cursors.css) are
//     custom properties declared on :root. Custom properties are inherited,
//     so they cross the shadow boundary for free — re-adopting them would
//     be dead weight.
//   - Self-contained components (cb-table, …) carry their own CSS
//     in their own shadow roots, so apps don't adopt those either.

import { importCss } from "./css-import.js";
import { chromeSheet } from "./lib/pc-ui-dom/widgets/window.js";
import { sidebarSheet } from "./lib/pc-ui-dom/widgets/sidebar.js";
import { toolbarSheet } from "./lib/pc-ui-dom/widgets/toolbar.js";
import { emptySheet } from "./lib/pc-ui-dom/widgets/empty.js";
import { shareStatusSheet } from "./lib/pc-ui-dom/widgets/share-status.js";
import { selectSheet } from "./lib/pc-ui-dom/widgets/select.js";
import { tableLegacySheet } from "./lib/pc-ui-dom/widgets/table.js";
import { formControlsSheet } from "./lib/pc-ui-styles/form-controls.js";
import { utilitiesSheet } from "./lib/pc-ui-styles/utilities.js";

const BASE_FILES = ["../css/reset.css", "./lib/pc-ui-styles/tree.css"];

let basePromise = null;

// The shared base sheets, constructed once and shared by reference across
// every app shadow root (constructable stylesheets can be adopted into any
// number of roots).
export function appBaseSheets() {
  if (!basePromise) {
    basePromise = (async () => {
      const fileSheets = await Promise.all(BASE_FILES.map((f) => importCss(import.meta.url, f)));
      const widgetSheets = [
        formControlsSheet(),
        utilitiesSheet(),
        chromeSheet(),
        sidebarSheet(),
        toolbarSheet(),
        emptySheet(),
        shareStatusSheet(),
        selectSheet(),
        tableLegacySheet(),
      ].filter(Boolean);
      return [...fileSheets, ...widgetSheets];
    })();
  }
  return basePromise;
}

// Resolve the full adopted-stylesheet list for an isolated window: the
// shared base followed by the app's own sheet(s). `styles` entries may be
// CSSStyleSheet instances or promises of one (importCss returns a promise),
// in any mix. App sheets come last so they win specificity ties with base.
export async function resolveAppSheets(styles) {
  const base = await appBaseSheets();
  const own = Array.isArray(styles) ? await Promise.all(styles) : [];
  return [...base, ...own];
}
