// Shared stylesheet bundle adopted into every isolated app's shadow root.
//
// Apps render their body inside a shadow root (see cb-window.js + the
// `isolated` manifest flag), which seals the page's CSS out and the app's
// CSS in. The trade-off is that *selector-based* global CSS no longer
// reaches the app — so the shared vocabulary every app leans on has to be
// adopted into the root explicitly.
//
// What's adopted (and why this list, not more):
//   - css/base.css     — the `*` reset, form-control styling, and the big
//                        library of shared utility classes (.cb-panel,
//                        .cb-list-item, .cb-toolbar-btn, .cb-split, …) that
//                        apps use directly in their markup.
//   - css/icons.css    — the .px-* glyph classes (mask-image based, so they
//                        do NOT cross the boundary on their own).
//   - chromeSheet()    — the cb-window / cb-titlebar / cb-statusbar /
//                        scrollbar / .cb-body-inner / .cb-scroll /
//                        .filter-btn rules, sourced from the Window
//                        widget's emotion-injected CHROME_CSS (previously
//                        imported as `css/cb-window.css`). The widget
//                        injects them globally for the light-DOM chrome
//                        host; this re-adopts the body-host chrome portion
//                        into each shadow root.
//   - sidebarSheet()   — the [data-pcui-sidebar] / [-section] / [-item]
//                        rules from the Sidebar widget (previously
//                        `css/cb-sidebar.css`).
//   - toolbarSheet()   — the .pcui-toolbar / .cb-toolbar-btn rules from
//                        the Toolbar widget (previously the cb-toolbar
//                        block in base.css plus the cb-toolbar rules in
//                        cb-window.css).
//   - emptySheet()     — the cb-empty placeholder rules from the Empty
//                        widget (previously `css/cb-empty.css`).
//                        Direct-createElement consumers (Internals,
//                        Glyphs) get the same default chrome as the
//                        widget path.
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

const BASE_FILES = ["../css/base.css", "../css/icons.css"];

let basePromise = null;

// The shared base sheets, constructed once and shared by reference across
// every app shadow root (constructable stylesheets can be adopted into any
// number of roots).
export function appBaseSheets() {
  if (!basePromise) {
    basePromise = (async () => {
      const fileSheets = await Promise.all(BASE_FILES.map((f) => importCss(import.meta.url, f)));
      const widgetSheets = [chromeSheet(), sidebarSheet(), toolbarSheet(), emptySheet()].filter(Boolean);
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
