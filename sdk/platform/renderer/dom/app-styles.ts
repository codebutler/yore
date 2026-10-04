// Shared stylesheet bundle adopted into every isolated app's shadow root.
//
// Apps render their body inside a shadow root (see sdk/gui/window-surface.ts +
// sdk/system/windows/mount.js's `isolated` manifest flag), which seals the page's CSS out and the app's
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
//                        the leftover app-body half of the old yore-window.css
//                        (paper scrollbars, legacy .yore-toolbar /
//                        .yore-statusbar class hosts). Split out of
//                        yore-window.css into its own css/ file in Phase 3e of
//                        the shell-migration epic (#420) once every app
//                        window became a renderer-owned `.yore-window` frame
//                        (Phase 3c) rather than a real `<yore-window>` — the
//                        OTHER half of yore-window.css (its window-FRAME
//                        selectors: yore-window, .yore-titlebar, …) had become
//                        pure dead weight in every app root (a rule shaped
//                        like `yore-window .foo { … }` can never match inside
//                        a shadow root regardless of DOM shape: the
//                        selector's own `yore-window`/`yore-body` ancestor
//                        requirement is satisfied only in the light DOM).
//                        The frame half was later deleted outright once the
//                        wayland compositor's guest windows also became
//                        renderer-owned frames — the frame renderer's CSS is
//                        the sole surviving copy of that chrome.
//                        Absorbed HERE (rather than kept as its own css/
//                        file fetched via importCss) in a later shell-
//                        migration phase, once window-body.css turned out to
//                        have EXACTLY the same shape as base.css/icons.css
//                        when those two moved into js/base-sheet.js (#488):
//                        it's reachable ONLY via app shadow-root adoption —
//                        no `@import` in sdk/platform/renderer/dom/styles/main.css, no light-DOM
//                        consumer (`:host([mobile])`/`:host-context(...)`
//                        rules are meaningless outside a shadow root, and
//                        the remaining class rules — .yore-toolbar,
//                        .yore-statusbar — have no matching light-DOM markup;
//                        verified via grep of the whole tree) — so, like
//                        base.css/icons.css, there was no reason left to
//                        pay a `fetch()` + `sheet.replace()` microtask hop
//                        for it on every cold module load when a
//                        synchronous `sheet.replaceSync()` (this module is
//                        ALREADY a dynamic, post-SW-controlled import — see
//                        the renderer's base-sheet accessor — so
//                        there's no first-boot-race reason to keep it a
//                        separately-fetched file either) does the same job
//                        with one fewer network round-trip and one fewer
//                        promise per window mount. window-body.css declares
//                        no `url(...)` references (confirmed — nothing to
//                        run through css-import.js's `absolutizeUrls`,
//                        unlike base.css/icons.css which DO reference
//                        `img/icons/...` and need it), so the embedded copy
//                        needs no base-URL rewriting either. Same
//                        one-time constructed-sheet pattern used for the
//                        document/media residue in shell-styles.ts
//                        (window-body.css's .yore-toolbar/
//                        .yore-statusbar rules are still what styles the
//                        LEGACY `<.yore-toolbar>`/`<.yore-statusbar>` tags that
//                        toy-shell/chopper/wasm4/page still construct
//                        directly; sdk/gui/toolkit.ts's `Toolbar`/
//                        `StatusBar` widgets separately reproduce the same
//                        recipe as fluent inline styles and say so in their
//                        own "keep in sync with" comments — see
//                        `layeredWindowBodySheet()` below), just a different
//                        DELIVERY mechanism (constructed sheet built once in
//                        JS vs. a real `.css` file fetched per window).
//                        `sdk/platform/renderer/dom/styles/window-body.css` itself is deleted — this
//                        module is the sole surviving copy.
//   - scrollbar.css (js/base-sheet.js, `scrollbarSheet()`) — the custom
//                        webkit scrollbar look (16px + the semantic 10px
//                        thin variant). Lives in base-sheet.js,
//                        not this module, because — like base.css/icons.css
//                        — it also needs DOCUMENT-level adoption
//                        (installDocumentBaseSheets()); see that module's
//                        header for the full three-audience story (document,
//                        every isolated renderer shadow root via this module's
//                        layered base below, and
//                        content iframes via an inline `<style>`).
// What's NOT here (on purpose):
//   - Theme tokens + cursor vars (sdk/platform/renderer/dom/styles/tokens.css, sdk/platform/renderer/dom/styles/cursors.css) are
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

import { layeredBaseSheet, layeredIconsSheet, layeredScrollbarSheet } from "./base-styles.ts";
import { resolveStyleSheetResource } from "./dom-styles.ts";
import { styleSheet } from "./style-rule.ts";

// The app-body chrome rules, verbatim from the retired sdk/platform/renderer/dom/styles/window-body.css
// (see the module header above for why this one moved to a constructed
// sheet built in JS instead of staying a fetched css/ file). No `url(...)`
// references, so — unlike base.css/icons.css in js/base-sheet.js — no
// base-URL absolutization is needed before `sheet.replaceSync()`.
const WINDOW_BODY_CSS = `
/* Paper scrollbar — the APP-BODY half of the paper skin. :host-context reads
   the skin attribute off the light-DOM host. Inactive papers paint the
   scrollbar transparent (not display:none) so the 10px gutter stays reserved. */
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

/* Legacy class hosts (wasm4 / flash). Toolkit Toolbar / StatusBar widgets
   already reproduce this recipe fluently — do not stamp these classes on them. */
.yore-toolbar {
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
    overflow: hidden;
}
html.mobile .yore-toolbar,
:host([mobile]) .yore-toolbar {
    flex-wrap: wrap;
    row-gap: 6px;
}

.yore-statusbar {
    display: flex;
    align-items: center;
    min-height: 26px;
    border-top: 1px solid rgb(var(--c-accent) / 0.3);
    padding: 4px 10px;
    font-family: "VT323", monospace;
    font-size: 14px;
    color: rgb(var(--c-fg) / 0.5);
    background: rgb(var(--c-accent) / 0.06);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
.yore-statusbar > * {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.yore-statusbar a {
    color: rgb(var(--c-accent) / 0.85);
    text-decoration: underline;
}
.yore-statusbar a:hover {
    color: rgb(var(--c-accent));
}

@media (prefers-color-scheme: dark) {
    .yore-toolbar {
        border-bottom-color: rgb(var(--c-accent) / 0.25);
        background: rgb(var(--c-accent) / 0.03);
    }
    .yore-statusbar {
        border-top-color: rgb(var(--c-accent) / 0.25);
        color: rgb(var(--c-fg) / 0.85);
        background: rgb(var(--c-accent) / 0.05);
    }
}

html.mobile .yore-toolbar {
    min-height: 44px;
    padding: 4px 8px;
    gap: 6px;
}
html.mobile .yore-toolbar button,
html.mobile .yore-toolbar select {
    min-height: 36px;
    min-width: 36px;
    font-size: 16px;
}
html.mobile .yore-toolbar .px-icon {
    width: 20px;
    height: 20px;
}
html.mobile .yore-toolbar input[type="text"],
html.mobile .yore-toolbar input:not([type]) {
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

const layeredWindowBodySheetCache = new Map<string, CSSStyleSheet>();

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

type BaseSheetTuple = [CSSStyleSheet, CSSStyleSheet, CSSStyleSheet, CSSStyleSheet, CSSStyleSheet];
let layeredBase: BaseSheetTuple | null = null;

// The named layer classic base-sheet rules are wrapped for renderer-owned
// shadow roots and declared LOWEST-priority by
// virtue of being adopted (and therefore its `@layer` statement encountered)
// before the toolkit's own `styleSheet()` declares its 7 named layers
// (base < groupHover < ... < focus, sdk/platform/renderer/dom/style-rule.ts), so even a
// toolkit widget's lowest ("base") layer outranks it. Named (not anonymous)
// so it's stable/identifiable if another sheet ever needs to reference it.
export const LEGACY_BASE_LAYER = "legacy-base";

// Shared renderer-owned base sheets. The legacy rules are wrapped in
// `@layer legacy-base` instead of left unlayered; see
// `sdk/gui/toolkit.ts`'s Widget pseudo-state machinery (hover/press/selected/
// focus are now real CSS, routed through style-rule.ts's named layers). CSS
// cascade layers put ANY unlayered rule ahead of EVERY named layer regardless
// of specificity or source order (e.g. base.css's `button:hover` — matching
// the OS-standard Button widget's own `<button>` tag — would otherwise always
// win over a toolkit widget's compiled `:hover` class, even one that
// deliberately overrides the default, like GhostButton's "no hover wash").
// Wrapping base.css et al. in a layer lets even the
// toolkit's lowest-priority "base" layer outrank it, with no `!important`
// anywhere (which would also invert the toolkit's own hover<press<...<focus
// ordering — cascade layers reverse priority for `!important` declarations).
export function layeredBaseSheets() {
  if (!layeredBase) {
    layeredBase = [
      layeredBaseSheet(LEGACY_BASE_LAYER),
      layeredIconsSheet(LEGACY_BASE_LAYER),
      layeredScrollbarSheet(LEGACY_BASE_LAYER),
      layeredWindowBodySheet(LEGACY_BASE_LAYER),
      resolveStyleSheetResource(styleSheet()),
    ];
  }
  return layeredBase;
}
