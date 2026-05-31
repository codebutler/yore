// Window — pc-ui widget that stamps the OS-9-style window chrome and
// returns the outer frame element (a <cb-window> host). Absorbed from
// the former <cb-window> custom-element + css/cb-window.css pair: the
// element tag survives as an Inert marker (apps + layout helpers query
// `cb-window[app="…"]`), but the chrome stamping + gesture wiring +
// styling now all live here.
//
// Public surface (called by mountWindow in app-mount.js):
//
//   Window({
//     app: "filer",                  // app id → data attribute
//     title: "Filer",                // window name (titlebar text + identity)
//     name?: string,                 // override for `name=` attribute
//     label?: string,                // override for displayed label
//     labelSuffix?: string,          // "/ ARCHIVE"-style suffix
//     group?: string,                // cluster id (Amp's panels share group="amp")
//     groupLead?: boolean,           // mark as the cluster's lead
//     dockTo?, dockSide?, dockAlign? // cluster docking topology
//     width?, height?,               // initial size
//     minWidth?, minHeight?,         // user-resize clamps
//     singleton?, instanceKey?,      // see app-mount caching contract
//     modal?: boolean,               // hosted in <dialog> (caller wires it)
//     isolated: true,                // always true now — shadow DOM mandatory
//     styles?: CSSStyleSheet[],      // adopted into the body shadow
//     document?: { fileIcon, ... },  // document-window chrome opt-in
//     noClose?, noMinimize?,         // chrome-button opt-outs
//     noMaximize?, noTitlebar?,
//     noResize?, resizeY?,
//     dragAnywhere?, sticky?,
//     utility?, alwaysOnTop?,
//     noActivate?, noTaskButton?,
//     classNames?: string,           // extra classes
//     // children: body content (set via children argument — usually a
//     //           single Node, or via mountWindow's `body` field).
//   }, ...children)
//
// Returns the cb-window element. Apps read `frame.$root` for the
// shadow root, and call `frame.setKeyHandler(...)` / `frame.setTitle(...)`
// just like the old custom element exposed.
//
// CSS — the chrome rules (window frame, titlebar, close/min/max/collapse
// buttons, body host, resize handle, statusbar, scrollbar styling, mobile
// overrides, dark-mode tweaks) are injected globally at module-load via
// emotion's injectGlobal (no `.css` file). The selectors are unchanged
// from the former cb-window.css so every existing app-side rule that
// targeted cb-window/cb-titlebar/.cb-title/etc. still matches.

import { CELL, setResizingWindow } from "../../../state.js";
import {
  bringToFront,
  clampToViewport,
  nextAlwaysOnTopZ,
  nextStickyZ,
  nextWindowZ,
  notifyWindowDeactivated,
  registerWindow,
  removeFromActiveStack,
  syncWindowKeyHandler,
  unregisterWindow,
} from "../../../window-manager/index.js";
import {
  closeWindow,
  minimizeWindow,
  toggleMaximize,
} from "../../../window-actions.js";
import { isMobile } from "../../../mobile.js";
import {
  collectDockSubtree,
  ensureDefaultDocks,
  findDockTarget,
  dockTitle,
  reflowCluster,
  saveClusterDocks,
} from "../../../window-clusters.js";
import { injectGlobalCss } from "../inject-global.js";
import { makeEmotionInstance } from "../emotion-css.js";

const SETTLE_MS = 200;

// ── Global chrome CSS ───────────────────────────────────────────────
// Verbatim port of css/cb-window.css. Selectors are unchanged so every
// existing app-side rule that targets cb-window/cb-titlebar/.cb-title/
// etc. (in light-DOM contexts) keeps matching. The shadow-root–internal
// `.cb-body-inner` / `.cb-scroll` / `.filter-btn` selectors are also
// included so the shared base-sheet bundle (`appBaseSheets`) can adopt
// them into every app shadow root — see js/app-styles.js, which reads
// `chromeSheet()` below in place of the deleted css/cb-window.css file.
//
// The single deviation from the legacy file: a leading literal `\!important`
// is encoded as `!important` in the JS string. The bug in cb-window.css
// (a stray backslash before `!important`) is silently corrected here.

const CHROME_CSS = `
/* Schematic Frame Window with OS9-style titlebar */
cb-window {
    display: flex;
    flex-direction: column;
    position: absolute;
    border: 1px solid rgb(var(--c-accent) / 0.55);
    /* The bottom edge is owned by cb-body (border-bottom + box-sizing:
     border-box) so it shrinks away naturally with the collapse animation
     instead of having to be hidden / delayed / snapped separately. */
    border-bottom-width: 0;
    background: var(--bg-window);
    box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
    text-align: left;
    overflow: hidden;
    /* Start hidden — JS adds .fade-in.visible after fonts load. Without this
     default, the brief gap between first paint and JS adding .fade-in
     leaves cb-window at opacity 1; the resulting 1→0 transition multiplies
     against #content's 0→1 fade-in and reads as "show up, fade away, fade back". */
    opacity: 0;
    transition: opacity 0.5s ease;
}
cb-window > cb-titlebar {
    flex: 0 0 auto;
}
/* The body content lives in a shadow root on cb-body. Lay it out as a flex
   column so a single height:100% / flex child fills the space between
   chrome — applyHeight then only sets the outer height, never reaching into
   the (sealed) shadow to size an inner scroller. */
cb-window > cb-body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
}
cb-window.settling {
    transition:
        transform 0.16s cubic-bezier(0.2, 0.85, 0.3, 1),
        width 0.16s cubic-bezier(0.2, 0.85, 0.3, 1),
        border-bottom-width 0s 0.15s,
        opacity 0.5s ease;
}
cb-window.settling .cb-body-inner,
cb-window.settling .file-grid,
cb-window.settling .cb-scroll {
    transition: height 0.16s cubic-bezier(0.2, 0.85, 0.3, 1);
}
cb-body {
    display: block;
    position: relative;
    overflow: hidden;
    transition: height 0.15s ease;
}
/* The window's bottom edge is rendered as a pseudo-element pinned to
   cb-body's bottom. It sits INSIDE cb-body, so \`overflow: hidden\` clips
   it as the body's height collapses to 0 — at height 0 the body's box
   has no room for the 1px line and it disappears naturally. A real
   \`border-bottom\` would not work here: browsers render borders on
   zero-height boxes too, leaving a doubled line against the titlebar. */
cb-body::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 1px;
    background: rgb(var(--c-accent) / 0.55);
}
cb-window.minimized {
    display: none;
}

/* Inactive windows: dimmed and no stripes */
cb-window.fade-in.visible:not(.active) {
    opacity: 0.92;
}
cb-window:not(.active) cb-titlebar {
    background: none !important;
}
cb-window:not(.active) .cb-title {
    background: none;
}
/* Buttons in inactive windows are inert. cb-window's pointerdown still
   activates the window (hit-testing falls through), but suppressing
   pointer events on the button stops :active/:hover from flashing
   while the click is being swallowed for activation — otherwise the
   button looks like it was pressed even though no action fired. */
cb-window:not(.active) :is(button, [role="button"]) {
    pointer-events: none;
}

/* Titlebar — absolute-positioned button clusters on left + right, title
   flex-centered in between. Matches the original aesthetic now that
   we have 3 buttons on the left instead of 1. */
cb-titlebar {
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
    height: 20px;
    padding: 0 6px;
    border-bottom: 1px solid rgb(var(--c-accent) / 0.55);
    cursor: var(--cursor-grab);
    /* Don't let the browser turn a titlebar drag into native panning/zoom
     on touch — the drag handler owns the gesture. */
    touch-action: none;
    background: repeating-linear-gradient(
        0deg,
        transparent 0px,
        transparent 1px,
        rgb(var(--c-accent) / 0.25) 1px,
        rgb(var(--c-accent) / 0.25) 2px
    );
}
cb-titlebar:active {
    cursor: var(--cursor-grabbing);
}
cb-titlebar cb-close,
cb-titlebar cb-minimize,
cb-titlebar cb-maximize,
cb-titlebar cb-collapse {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
}
cb-titlebar cb-close {
    left: 6px;
}
cb-titlebar cb-minimize {
    left: 20px;
}
cb-titlebar cb-maximize {
    left: 34px;
}
cb-titlebar cb-collapse {
    right: 6px;
}

/* Utility windows — short-lived dialogs (Info, Preferences, connection
   prompts) opt in via mountApp({ utility: true }). Compact titlebar +
   smaller chrome buttons so the dialog doesn't feel oversized. */
cb-window[utility] cb-titlebar {
    height: 14px;
}
cb-window[utility] .cb-title {
    font-size: 11px;
    height: 12px;
    line-height: 12px;
    padding: 0 6px;
}
cb-window[utility] cb-close,
cb-window[utility] cb-minimize,
cb-window[utility] cb-maximize,
cb-window[utility] cb-collapse {
    width: 8px;
    height: 8px;
}
cb-window[utility] cb-close::before,
cb-window[utility] cb-close::after {
    width: 7px;
}
cb-window[utility] cb-close {
    left: 4px;
}
cb-window[utility] cb-minimize {
    left: 14px;
}
cb-window[utility] cb-maximize {
    left: 24px;
}
cb-window[utility] cb-collapse {
    right: 4px;
}

/* ---- Sticky windows ----
   Stickies float on a layer between the desktop and normal windows.
   bringToFront uses a separate counter clamped to [--z-sticky, 99] so
   focusing a sticky raises it above other stickies but never above a
   normal window. */
cb-window[sticky] {
    z-index: var(--z-sticky);
}

/* ---- Group-clustered windows ----
   Any \`cb-window[group="X"]\` that doesn't carry \`group-lead\` is a
   subordinate of its cluster: the lead owns the dock icon and chrome,
   subordinates wear a compact titlebar without a close button, share
   the lead's column width via vertical-only resize, and drop their
   top border while docked so it doesn't double up against the
   neighbour's bottom border. Detached members get full chrome back.
   These rules are deliberately generic — any group cluster inherits
   them without app-specific overrides. */
cb-window[group]:not([group-lead]) cb-close,
cb-window[group]:not([group-lead]) cb-minimize,
cb-window[group]:not([group-lead]) cb-maximize {
    display: none;
}
/* Hide the border on whichever edge is shared with the dock parent so
   adjacent windows don't draw a double line. \`data-dock-side\` is set
   by the docking system on attach. Legacy fallback below covers
   clusters that haven't been laid out by reflowCluster yet (which
   would be bottom-docked by default). */
cb-window[data-dock-side="bottom"]:not([data-detached]) {
    border-top-width: 0;
}
cb-window[data-dock-side="top"]:not([data-detached]) {
    border-bottom-width: 0;
}
cb-window[data-dock-side="right"]:not([data-detached]) {
    border-left-width: 0;
}
cb-window[data-dock-side="left"]:not([data-detached]) {
    border-right-width: 0;
}
cb-window[group]:not([group-lead]):not([data-detached]):not([data-dock-side]) {
    border-top-width: 0;
}
cb-window[group]:not([group-lead]) cb-titlebar {
    height: 14px;
    font-size: 11px;
}
cb-window[group]:not([group-lead]) .cb-title {
    font-size: 11px;
    height: 12px;
    line-height: 12px;
    padding: 0 6px;
}
cb-window[group]:not([group-lead]) cb-collapse {
    width: 8px;
    height: 8px;
}
/* Collapsed-state two-line icon uses box-shadow offsets sized for the
   lead's 11×11 button; tighten for the 8×8 subordinate one. */
cb-window[group]:not([group-lead]).collapsed cb-collapse::before {
    box-shadow:
        0 -1px 0 currentColor,
        0 1px 0 currentColor;
}
cb-window[group]:not([group-lead]) ::-webkit-scrollbar {
    width: 10px;
    height: 10px;
}
cb-window[group]:not([group-lead])
    ::-webkit-scrollbar-button:vertical:start:decrement,
cb-window[group]:not([group-lead])
    ::-webkit-scrollbar-button:vertical:end:increment {
    height: 10px;
}
cb-window[group]:not([group-lead])
    ::-webkit-scrollbar-button:horizontal:start:decrement,
cb-window[group]:not([group-lead])
    ::-webkit-scrollbar-button:horizontal:end:increment {
    width: 10px;
}
cb-window[group]:not([group-lead]) cb-resize {
    cursor: var(--cursor-ns-resize);
}

/* Titlebar buttons — original pixel-art aesthetic. 11×11 squares with
   the glyph drawn via pseudo-element box-shadows (so it scales cleanly
   on retina + flips color with currentColor). */
cb-close,
cb-minimize,
cb-maximize,
cb-collapse {
    display: block;
    position: relative;
    width: 11px;
    height: 11px;
    flex: 0 0 auto;
    border: 1px solid rgb(var(--c-fg) / 0.7);
    background: var(--bg-button);
    color: rgb(var(--c-fg) / 0.7);
    cursor: var(--cursor-pointer);
}
cb-close:active,
cb-minimize:active,
cb-maximize:active,
cb-collapse:active {
    background: color-mix(in srgb, rgb(var(--c-fg)) 10%, var(--bg-button));
}
cb-window[data-dirty] cb-close:active {
    background: color-mix(in srgb, rgb(200, 60, 60) 38%, var(--bg-button));
}

/* Dirty (unsaved-changes) windows tint their close button red so the
   warning prompt isn't a surprise. The X glyph stays hidden until
   hover (matching the default behavior) but inherits the red tint. */
cb-window[data-dirty] cb-close {
    background: color-mix(in srgb, rgb(200, 60, 60) 28%, var(--bg-button));
}
cb-window[data-dirty] cb-close::after {
    background-color: rgb(200, 60, 60);
}

/* Close — pixelarticons close glyph rendered via SVG mask so it stays
   crisp at any DPR and picks up --c-fg / dirty-state tint. */
cb-close::after {
    content: "";
    position: absolute;
    inset: 0;
    background-color: rgb(var(--c-fg));
    mask: url(img/icons/pixelarticons/close.svg) center/contain no-repeat;
    -webkit-mask: url(img/icons/pixelarticons/close.svg) center/contain
        no-repeat;
    opacity: 0;
    transition: opacity 0.15s ease;
}
cb-close:hover::after {
    opacity: 1;
}

/* Minimize — single bottom line (Win-style "_"). */
cb-minimize::after {
    content: "";
    position: absolute;
    left: 2px;
    right: 2px;
    bottom: 1px;
    height: 1px;
    background: currentColor;
    opacity: 0;
    transition: opacity 0.15s ease;
}
cb-minimize:hover::after {
    opacity: 1;
}

/* Maximize — hackernoon "expand" glyph via SVG mask. */
cb-maximize::after {
    content: "";
    position: absolute;
    inset: 1px;
    background-color: currentColor;
    mask: url(img/icons/hackernoon/regular/expand.svg) center/contain
        no-repeat;
    -webkit-mask: url(img/icons/hackernoon/regular/expand.svg) center/contain
        no-repeat;
    opacity: 0;
    transition: opacity 0.15s ease;
}
cb-maximize:hover::after {
    opacity: 1;
}

/* Collapse — single center line ("shade up"). Swaps to two-line
   "shade down" when collapsed. */
cb-collapse::after {
    content: "";
    position: absolute;
    left: 2px;
    right: 2px;
    top: 50%;
    height: 1px;
    background: currentColor;
    transform: translateY(-50%);
    opacity: 0;
    transition: opacity 0.15s ease;
}
cb-collapse:hover::after {
    opacity: 1;
}
cb-window.collapsed cb-collapse::after {
    display: none;
}
cb-window.collapsed cb-collapse::before {
    content: "";
    position: absolute;
    left: 2px;
    right: 2px;
    top: 50%;
    height: 1px;
    background: transparent;
    transform: translateY(-50%);
    box-shadow:
        0 -2px 0 currentColor,
        0 2px 0 currentColor;
    opacity: 0;
    transition: opacity 0.15s ease;
}
cb-window.collapsed cb-collapse:hover::before {
    opacity: 1;
}

/* Maximized: resize handle disabled, edges flush. */
cb-window.maximized cb-resize {
    display: none;
}
cb-window.maximized {
    box-shadow: none;
}

/* Title text — capped so it never overlaps the absolute-positioned
   buttons. 50px reserved on each side (clears close/min/max on the
   left and collapse on the right with a small buffer). */
.cb-title {
    font-family: "VT323", monospace;
    font-size: 16px;
    letter-spacing: 0.05em;
    padding: 0 10px;
    height: 18px;
    line-height: 18px;
    color: rgb(var(--c-fg) / 0.75);
    background: var(--bg-button);
    max-width: calc(100% - 100px);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    /* Titles in JS are stored in natural case ("New message", "Sign On");
     CSS uppercases them for the OS-9 chrome aesthetic so the strings
     don't have to be shouted in source. */
    text-transform: uppercase;
}
.cb-title-suffix {
    display: none;
}

/* Document-window titles trade the single-text layout for an
   icon | label | chevron row that doubles as a click target.
   Filenames render as-typed — the OS-9 uppercase aesthetic only
   applies to non-document windows where the title is a label, not
   the user-controlled filename. */
.cb-title[data-document-title] {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: var(--cursor-pointer);
    text-transform: none;
    /* Re-apply the truncation rules to the inner label so the icon +
     chevron stay visible while only the text ellipsizes. */
    overflow: visible;
}
.cb-title[data-document-title] .cb-title-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
}
.cb-title[data-document-title]:not(
        :has(.cb-title-label[contenteditable])
    ):hover {
    background: rgb(var(--c-accent) / 0.15);
}
.cb-title[data-document-title]:not(
        :has(.cb-title-label[contenteditable])
    ):active {
    background: rgb(var(--c-accent) / 0.25);
}
.cb-title-icon {
    width: 12px;
    height: 12px;
    flex: 0 0 auto;
    /* Icon glyphs are masked SVGs that pick up currentColor — let the
     title's color cascade in naturally. */
}
.cb-title-chevron {
    flex: 0 0 auto;
    font-size: 12px;
    line-height: 1;
    /* Match the chevron's visual weight to the rest of the title. */
    color: rgb(var(--c-fg) / 0.6);
    text-transform: none;
}

/* While the label is editable (double-clicked into rename mode), show
   the user's real casing — the surrounding CSS uppercases the title for
   chrome aesthetics, but during edit the typed value should be visible
   verbatim. A subtle outline + bg confirm focus. */
.cb-title-label[contenteditable] {
    text-transform: none;
    cursor: var(--cursor-text);
    outline: none;
    background: var(--bg-input);
}

/* Toolbar — the shared chrome strip every app's toolbar should use.
   Apps wrap their toolbar buttons in \`<cb-toolbar class="<app>-toolbar">\`
   so the descendant selectors below give them touch-target sizing,
   consistent padding, etc. for free on mobile. Per-app CSS adds visual
   tweaks (gap, custom button borders) without re-declaring layout. */
cb-toolbar {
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
html.mobile cb-toolbar {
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

/* Body content area */
.cb-body-inner {
    padding: 10px 12px;
}
.cb-body-inner,
.file-grid {
    background-image:
        linear-gradient(to right, var(--win-grid) 1px, transparent 1px),
        linear-gradient(to bottom, var(--win-grid) 1px, transparent 1px);
    background-size: 10px 10px;
    background-attachment: local;
    --win-grid: rgb(var(--c-accent) / 0.018);
}
#content .cb-body-inner p {
    margin: 0;
    padding: 0;
}
#content .cb-body-inner p + p {
    margin-top: 12px;
}
#content .cb-body-inner p a {
    color: inherit;
    text-decoration: underline;
    text-decoration-style: dotted;
    text-decoration-thickness: 1px;
    text-underline-offset: 3px;
    font: inherit;
    cursor: var(--cursor-pointer);
    text-decoration-color: rgb(var(--c-accent) / 0.4);
}
#content .cb-body-inner p a:hover {
    color: rgb(var(--c-accent) / 1);
    text-decoration-color: rgb(var(--c-accent) / 0.8);
}

/* Resize handle */
cb-resize {
    display: block;
    position: absolute;
    bottom: 0;
    right: 0;
    width: 10px;
    height: 10px;
    cursor: var(--cursor-nwse-resize);
    z-index: 10;
    touch-action: none;
    background-repeat: no-repeat;
    background-position: center;
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23284870' stroke-opacity='0.6' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>");
}
cb-window.collapsed cb-resize {
    display: none;
}

/* Statusbar */
cb-statusbar {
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
cb-statusbar > * {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
cb-statusbar a {
    color: rgb(var(--c-accent) / 0.85);
    text-decoration: underline;
}
cb-statusbar a:hover {
    color: rgb(var(--c-accent));
}

/* Scrollable inner body */
.cb-scroll {
    height: calc(100vh - 260px);
    overflow-y: scroll !important;
    overflow-x: hidden;
}

/* Webkit scrollbar styling — applied universally so every scrollable
   element on the page (timeline, playlist, Paint's large-image wrap,
   cb-table data grids, etc.) gets the same look. Both axes get chevron
   buttons at each end + accent-tinted track and thumb. */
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
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='none' stroke='%23284870' stroke-width='1.3' stroke-linecap='square' d='M 5 9 L 8 6 L 11 9'/></svg>");
}
::-webkit-scrollbar-button:vertical:end:increment {
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='none' stroke='%23284870' stroke-width='1.3' stroke-linecap='square' d='M 5 7 L 8 10 L 11 7'/></svg>");
}
::-webkit-scrollbar-button:horizontal:start:decrement {
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='none' stroke='%23284870' stroke-width='1.3' stroke-linecap='square' d='M 9 5 L 6 8 L 9 11'/></svg>");
}
::-webkit-scrollbar-button:horizontal:end:increment {
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='none' stroke='%23284870' stroke-width='1.3' stroke-linecap='square' d='M 7 5 L 10 8 L 7 11'/></svg>");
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

/* Dark-mode tweaks consolidated. Most rules already flip via the --c-*
   tokens; only alpha-tweaked variants and embedded-SVG strokes (which
   can't reference tokens) live here. */
@media (prefers-color-scheme: dark) {
    cb-window {
        border-color: rgb(var(--c-accent) / 0.6);
        box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.15);
    }
    cb-body::after {
        background: rgb(var(--c-accent) / 0.6);
    }
    cb-titlebar {
        border-bottom-color: rgb(var(--c-accent) / 0.6);
        background: repeating-linear-gradient(
            0deg,
            transparent 0px,
            transparent 1px,
            rgb(var(--c-accent) / 0.18) 1px,
            rgb(var(--c-accent) / 0.18) 2px
        );
    }
    cb-close,
    cb-minimize,
    cb-maximize,
    cb-collapse {
        border-color: rgb(var(--c-fg) / 0.6);
        color: rgb(var(--c-fg) / 0.6);
    }
    .cb-title {
        color: rgb(var(--c-fg) / 0.75);
    }
    cb-toolbar {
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
    .cb-body-inner,
    .file-grid {
        --win-grid: rgb(var(--c-accent) / 0.015);
    }
    #content .cb-body-inner p a {
        text-decoration-color: rgb(var(--c-accent) / 0.5);
    }
    #content .cb-body-inner p a:hover {
        color: rgb(var(--c-fg) / 1);
        text-decoration-color: rgb(var(--c-accent) / 0.9);
    }
    cb-resize {
        background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23a0c8ff' stroke-opacity='0.5' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>");
    }
    cb-statusbar {
        border-top-color: rgb(var(--c-accent) / 0.25);
        color: rgb(var(--c-fg) / 0.85);
        background: rgb(var(--c-accent) / 0.05);
    }
    ::-webkit-scrollbar-button:vertical:start:decrement {
        background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='none' stroke='%23a0c8ff' stroke-width='1.3' stroke-linecap='square' d='M 5 9 L 8 6 L 11 9'/></svg>");
    }
    ::-webkit-scrollbar-button:vertical:end:increment {
        background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='none' stroke='%23a0c8ff' stroke-width='1.3' stroke-linecap='square' d='M 5 7 L 8 10 L 11 7'/></svg>");
    }
    ::-webkit-scrollbar-button:horizontal:start:decrement {
        background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='none' stroke='%23a0c8ff' stroke-width='1.3' stroke-linecap='square' d='M 9 5 L 6 8 L 9 11'/></svg>");
    }
    ::-webkit-scrollbar-button:horizontal:end:increment {
        background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='none' stroke='%23a0c8ff' stroke-width='1.3' stroke-linecap='square' d='M 7 5 L 10 8 L 7 11'/></svg>");
    }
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

/* ── Mobile (Windows CE) ────────────────────────────────────────────
   Strip chrome from main app windows: no titlebar, no resize handle,
   no soft shadow (windows fill the working area edge-to-edge). Utility
   windows (Properties, Preferences, dialogs) keep their compact
   chrome so they remain dismissable as popovers. Non-lead cluster
   members (Viz, Playlist, Sequencer behind Amp) hide entirely so
   the mobile experience shows only the lead full-screen — their state
   stays alive in the DOM and is reachable from the lead's own UI. */
/* Utility windows opt into the same mobile chrome as regular apps —
   maximized to the viewport, no titlebar/border/shadow — so a dialog
   doesn't read as a tiny popover on a phone. They rely on in-content
   buttons (Cancel/OK/Close) for dismissal since they aren't tracked by
   the switcher. */
html.mobile cb-window > cb-titlebar {
    display: none;
}
html.mobile cb-window > cb-resize {
    display: none;
}
html.mobile cb-window {
    border-width: 0;
    box-shadow: none;
}
html.mobile cb-window > cb-body::after {
    display: none;
}
/* Hide non-lead cluster members on mobile so each cluster shows only
   its lead. Amp is exempt — its onLayout pass stacks all members
   vertically into the working area, so they need to remain in flow.
   Excluding amp here (rather than over-overriding with \`display:
   revert\`) keeps cb-window.minimized's \`display:none\` working: a higher-
   specificity revert beats \`.minimized\`, so show-desktop / minimize
   silently leave the panels onscreen. */
html.mobile cb-window[group]:not([group-lead]):not([group="amp"]) {
    display: none !important;
}
/* Visible separator between stacked Amp cluster members on mobile —
   chrome is hidden so without this each member's bounds blur into the
   next, and the empty Viz panel reads as "Viz isn't showing up". */
html.mobile cb-window[group="amp"]:not([group-lead]) {
    border-top: 1px solid rgb(var(--c-accent) / 0.35) !important;
    border-bottom-width: 0;
}
/* cb-body becomes a flex column so the app body fills the maximized
   window without depending on applyHeight (which doesn't know about
   per-app toolbar classes like .cb-filer-toolbar). cb-toolbar and
   cb-statusbar keep their natural size; everything else stretches. */
html.mobile cb-window > cb-body {
    display: flex;
    flex-direction: column;
}
html.mobile cb-window > cb-body > * {
    flex: 1 1 auto;
    min-height: 0;
}
html.mobile cb-window > cb-body > cb-toolbar,
html.mobile cb-window > cb-body > cb-statusbar {
    flex: 0 0 auto;
}
/* .cb-scroll defaults to calc(100vh - 260px), assuming desktop chrome
   offsets. Flex layout sizes it directly on mobile — clear the calc. */
html.mobile cb-window .cb-scroll {
    height: auto;
}

/* Mobile toolbar sizing — applies to every <cb-toolbar> across the app
   (Filer, Browser, Cards, Cam, Groove, Registry, …). Apps keep their own
   button visual styles; this just enforces touch target geometry. */
html.mobile cb-toolbar {
    min-height: 44px;
    padding: 4px 8px;
    gap: 6px;
}
html.mobile cb-toolbar button,
html.mobile cb-toolbar select {
    min-height: 36px;
    min-width: 36px;
    font-size: 16px;
}
html.mobile cb-toolbar .filter-btn {
    font-size: 17px;
    padding: 8px 14px;
    line-height: 20px;
}
html.mobile cb-toolbar .px-icon {
    width: 20px;
    height: 20px;
}
html.mobile cb-toolbar input[type="text"],
html.mobile cb-toolbar input:not([type]) {
    font-size: 16px;
    min-height: 36px;
    padding: 6px 10px;
}

/* Drag-anywhere cursor override: while a drag-anywhere window is being
   dragged, the Window widget adds .cb-window-dragging to <html>. Force the
   grabbing cursor on every element so the visual cursor stays grabbing
   regardless of pointer-capture quirks that freeze the captured-element
   cursor at pointerdown time. */
html.cb-window-dragging,
html.cb-window-dragging * {
    cursor: var(--cursor-grabbing) !important;
}
`;

// Inject into document <head> so the chrome rules apply to the
// light-DOM cb-window host (titlebar, close button, drag cursor, etc.).
injectGlobalCss(CHROME_CSS);

// Also expose the same rules as a constructable CSSStyleSheet so the
// shared base-sheet bundle (`app-styles.js`) can adopt them into every
// app's shadow root — the body-host chrome (statusbar, scrollbars,
// .cb-body-inner, .cb-scroll, .filter-btn, cb-toolbar) needs to match
// inside the shadow boundary too. Built lazily so we don't pay the
// parse cost in headless `bun test` environments where CSSStyleSheet
// isn't always available.
let _chromeSheet = null;
export function chromeSheet() {
  if (_chromeSheet) return _chromeSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(CHROME_CSS);
  } catch (e) {
    // replaceSync rejects @import in CHROME_CSS; we have none, but be
    // defensive — fall back to the async replace.
    sheet.replace(CHROME_CSS).catch(() => {});
  }
  _chromeSheet = sheet;
  return _chromeSheet;
}

// ── Helpers ──────────────────────────────────────────────────────────

function setAttr(el, name, value) {
  if (value == null || value === false || value === "") return;
  if (value === true) el.setAttribute(name, "");
  else el.setAttribute(name, value);
}

// Measure the smallest size the window can take without clipping its
// content. Used by the resize handler when a window declares
// min-width="content" or min-height="content" instead of a pixel value.
// Briefly swaps the window + body to `width/height: min-content` so the
// browser resolves the natural minimum, then restores. The measurement
// is synchronous (no layout flush between read and restore) so it never
// paints the intermediate state.
function measureContentMin(win, body) {
  if (!body) return { w: 220, h: 60 };
  const prev = {
    bodyW: body.style.width,
    bodyH: body.style.height,
    winW: win.style.width,
    winH: win.style.height,
  };
  body.style.width = "min-content";
  body.style.height = "min-content";
  win.style.width = "min-content";
  win.style.height = "min-content";
  const w = win.offsetWidth;
  const h = win.offsetHeight;
  body.style.width = prev.bodyW;
  body.style.height = prev.bodyH;
  win.style.width = prev.winW;
  win.style.height = prev.winH;
  return { w, h };
}

// ── Window widget ────────────────────────────────────────────────────

/**
 * @param {{
 *   app: string, title: string,
 *   name?: string, label?: string, labelSuffix?: string,
 *   group?: string, groupLead?: boolean,
 *   dockTo?: string, dockSide?: string, dockAlign?: string,
 *   width?: number, height?: number,
 *   minWidth?: number|string, minHeight?: number|string,
 *   singleton?: boolean, instanceKey?: string|number,
 *   modal?: boolean, isolated?: boolean,
 *   styles?: CSSStyleSheet[],
 *   document?: { fileIcon?: string },
 *   noClose?: boolean, noMinimize?: boolean, noMaximize?: boolean,
 *   noTitlebar?: boolean, noResize?: boolean, resizeY?: boolean,
 *   dragAnywhere?: boolean, sticky?: boolean,
 *   utility?: boolean, alwaysOnTop?: boolean,
 *   noActivate?: boolean, noTaskButton?: boolean,
 *   classNames?: string,
 *   minimized?: boolean,
 *   minId?: string,
 *   trayId?: string,
 *   variant?: "default" | "modal" | "splash",
 *   appSheets?: CSSStyleSheet[],
 *   body?: Node|Node[],
 * }} cfg
 */
export function Window(cfg) {
  const win = /** @type {any} */ (document.createElement("cb-window"));

  // Attributes — drive selectors used by layout, focus, and per-app CSS.
  setAttr(win, "app", cfg.app);
  if (cfg.classNames) {
    for (const c of String(cfg.classNames).split(/\s+/)) {
      if (c) win.classList.add(c);
    }
  }
  // Stored as `name=` (not `title=`) — `title` is the browser-tooltip
  // attribute and would surface as a native hover label on every
  // descendant. The `name` attribute is the identity selector.
  setAttr(win, "name", cfg.name ?? cfg.title);
  if (cfg.document) {
    setAttr(win, "document", true);
    if (cfg.document.fileIcon) setAttr(win, "document-icon", cfg.document.fileIcon);
  }
  if (cfg.instanceKey != null) win.dataset.instanceKey = String(cfg.instanceKey);
  setAttr(win, "label", cfg.label);
  setAttr(win, "label-suffix", cfg.labelSuffix);
  setAttr(win, "min-id", cfg.minId);
  setAttr(win, "minimized", cfg.minimized);
  setAttr(win, "no-resize", cfg.noResize);
  setAttr(win, "resize-y", cfg.resizeY);
  setAttr(win, "no-close", cfg.noClose);
  setAttr(win, "no-minimize", cfg.noMinimize);
  setAttr(win, "no-maximize", cfg.noMaximize);
  setAttr(win, "no-titlebar", cfg.noTitlebar);
  setAttr(win, "drag-anywhere", cfg.dragAnywhere);
  setAttr(win, "no-task-button", cfg.noTaskButton);
  setAttr(win, "no-activate", cfg.noActivate);
  setAttr(win, "utility", cfg.utility);
  setAttr(win, "sticky", cfg.sticky);
  setAttr(win, "always-on-top", cfg.alwaysOnTop);
  setAttr(win, "min-width", cfg.minWidth);
  setAttr(win, "min-height", cfg.minHeight);
  setAttr(win, "group", cfg.group);
  setAttr(win, "group-lead", cfg.groupLead);
  if (cfg.dockTo) win.dataset.dockTo = cfg.dockTo;
  if (cfg.dockSide) win.dataset.dockSide = cfg.dockSide;
  if (cfg.dockAlign) win.dataset.dockAlign = cfg.dockAlign;
  if (cfg.trayId) win.dataset.trayId = cfg.trayId;

  win.classList.add("fade-in", "grid-highlight");
  // Assign an initial z-index so newly-mounted windows sit above the
  // desktop layer without waiting for a click/bringToFront. Sticky
  // windows mount into their own lower z-band so the first bringToFront
  // call doesn't drop them BELOW peers still sitting at their window-
  // band init values.
  if (!win.style.zIndex) {
    win.style.zIndex = String(
      cfg.sticky
        ? nextStickyZ()
        : cfg.alwaysOnTop
          ? nextAlwaysOnTopZ()
          : nextWindowZ(),
    );
  }
  if (cfg.minimized) {
    win.classList.add("minimized");
    if (cfg.minId) win.dataset.minId = cfg.minId;
  }

  // ── Stamp chrome ──────────────────────────────────────────────────
  const label = cfg.label || cfg.name || cfg.title || "";
  const labelSuffix = cfg.labelSuffix || "";

  // Left cluster: [× close] [_ minimize] [□ maximize]. Each honors an
  // opt-out attribute (no-close / no-minimize / no-maximize) so apps
  // with fixed layouts can suppress buttons that don't make sense.
  //
  // `no-titlebar` suppresses the whole bar — the app supplies its own
  // chrome (e.g. Stickies). Drag is then wired on the cb-window itself
  // so the user can grab the window from any non-interactive surface.
  const wantTitlebar = !cfg.noTitlebar;
  let titlebar = null;
  if (wantTitlebar) {
    titlebar = document.createElement("cb-titlebar");
    if (!cfg.noClose) titlebar.appendChild(document.createElement("cb-close"));
    if (!cfg.noMinimize) titlebar.appendChild(document.createElement("cb-minimize"));
    if (!cfg.noMaximize) titlebar.appendChild(document.createElement("cb-maximize"));

    const titleSpan = document.createElement("span");
    titleSpan.className = "cb-title";
    // Document-window chrome: file glyph + label + down chevron, with
    // the title itself acting as a click target (wired in app-mount).
    // The chrome opts in via the `document` attribute on cb-window so
    // non-document windows (Calc, Clock, etc.) don't carry the affordance.
    const isDocument = !!cfg.document;
    const fileIcon = cfg.document?.fileIcon;
    if (isDocument) {
      titleSpan.setAttribute("data-document-title", "");
      if (fileIcon) {
        const ico = document.createElement("span");
        ico.className = "cb-title-icon px-icon " + fileIcon;
        titleSpan.appendChild(ico);
      }
    }
    const labelText = document.createElement("span");
    labelText.className = "cb-title-label";
    labelText.appendChild(document.createTextNode(label));
    if (labelSuffix) {
      const sfx = document.createElement("span");
      sfx.className = "cb-title-suffix";
      sfx.textContent = labelSuffix;
      labelText.appendChild(sfx);
    }
    titleSpan.appendChild(labelText);
    if (isDocument) {
      const chev = document.createElement("span");
      chev.className = "cb-title-chevron";
      chev.textContent = "▾";
      titleSpan.appendChild(chev);
    }
    titlebar.appendChild(titleSpan);

    titlebar.appendChild(document.createElement("cb-collapse"));
    win.appendChild(titlebar);
  }

  // ── Body + shadow root ────────────────────────────────────────────
  // Every window renders its content inside a shadow root on cb-body,
  // so the page's selector-based CSS can't leak in and the app's DOM is
  // sealed from outside querying. The shared base + the app's own
  // stylesheet(s) are adopted into the root explicitly; theme tokens +
  // cursor vars still inherit through the boundary. Apps read their
  // content via `setup(win, root)` / `win.$root`.
  const body = document.createElement("cb-body");
  const shadow = body.attachShadow({ mode: "open" });
  if (cfg.appSheets) shadow.adoptedStyleSheets = cfg.appSheets;
  // `html.mobile` selectors can't cross the shadow boundary, so mirror
  // the mobile flag onto the body host. App shadow sheets target mobile
  // overrides with `:host([mobile]) …`.
  if (isMobile()) body.setAttribute("mobile", "");
  // Author-supplied body content (a Node, array, or null — mountWindow
  // resolves promises before calling Window). Append directly into the
  // shadow root so styles + shadow-piercing queries Just Work.
  if (cfg.body) {
    const nodes = Array.isArray(cfg.body) ? cfg.body : [cfg.body];
    for (const n of nodes) if (n) shadow.appendChild(n);
  }
  win._contentRoot = shadow;
  win.appendChild(body);

  // ── Resize handle ────────────────────────────────────────────────
  if (!cfg.noResize) {
    win._resize = document.createElement("cb-resize");
    win.appendChild(win._resize);
    wireResize(win, win._resize);
  }

  // ── Per-instance methods + behavior ──────────────────────────────
  installInstanceAPI(win);
  wireActivation(win);
  // `drag-anywhere` opts a windowed (titlebar-having) app into the same
  // whole-window drag wiring as no-titlebar windows: pointerdown anywhere
  // on the cb-window starts a drag, skipping the interactive-element
  // list. Used by overlay-style apps where the body itself is the drag
  // affordance (Butler's character sprite, for example).
  const dragAnywhere = !!cfg.dragAnywhere;
  wireDrag(win, titlebar && !dragAnywhere ? titlebar : win);
  if (titlebar) {
    titlebar.addEventListener("dblclick", (e) => {
      if (
        /** @type {HTMLElement} */ (e.target).closest(
          "cb-close, cb-collapse, [data-document-title]",
        )
      )
        return;
      win.toggleCollapse();
    });
  }

  return win;
}

// ── Instance API attached to each cb-window ──────────────────────────

function installInstanceAPI(win) {
  // The shadow root on cb-body where the app's content lives, sealed off
  // from the page. Apps capture it in their setup callback —
  // `setup(win, root)` — and use `root.querySelector(...)` rather than
  // reaching through the window element. Falls back to the window itself
  // before connect (so early access never throws).
  Object.defineProperty(win, "$root", {
    configurable: true,
    get() {
      return this._contentRoot || this;
    },
  });

  // Apps declare their keyboard handler once and forget about it. The
  // window auto-pushes the handler onto the broker stack when it becomes
  // active and pops it when another window takes focus or this one is
  // minimized — apps never have to check "am I active / visible?" again.
  //
  // The handler signature is the same as a broker handler:
  //   (e: KeyboardEvent) => boolean   — return true to consume.
  win.setKeyHandler = function setKeyHandler(fn) {
    this._keyHandler = fn;
    syncWindowKeyHandler(this);
  };

  // Retitle a live window. The titlebar label is stamped from the `label`
  // attribute only at build time, so a plain setAttribute doesn't reflow
  // the rendered text — this updates both. Replaces the old pattern of
  // apps reaching into `.cb-title-label.firstChild.nodeValue` by hand
  // (rename, peer-title, now-playing, etc.). Preserves any .cb-title-suffix.
  win.setTitle = function setTitle(label) {
    const text = label == null ? "" : String(label);
    this.setAttribute("label", text);
    const labelEl = this.querySelector("cb-titlebar .cb-title-label");
    if (!labelEl) return;
    const first = labelEl.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) {
      first.nodeValue = text;
    } else {
      labelEl.insertBefore(document.createTextNode(text), labelEl.firstChild);
    }
  };

  // Mobile windows fill the screen via flex layout on cb-body — bypass.
  // The body content lives in a shadow root laid out as a flex column,
  // so a height:100% / flex child fills the space between chrome on its
  // own. Set the outer height and let it flow down — no reaching into
  // the (sealed) shadow.
  win.applyHeight = function applyHeight(h) {
    if (isMobile()) return;
    this.style.height = h + "px";
  };

  win.activate = function activate() {
    bringToFront(this);
  };

  win.toggleCollapse = function toggleCollapse() {
    toggleCollapseImpl(this);
  };
}

// ── Activation ──────────────────────────────────────────────────────

function wireActivation(win) {
  // Transient overlays (dialogs, sheets) opt out of the activation stack:
  // they're never the "active window", stay on top via their own z (modal
  // host / sheet sync), and must NOT swallow the first click on a body
  // control the way an inactive stack window does. Without this, a dialog —
  // which is never .active — would eat the click on its own OK/Done button.
  if (win.hasAttribute("no-activate")) return;
  win.addEventListener("pointerdown", (e) => {
    const wasInactive = !win.classList.contains("active");
    bringToFront(win);
    // Swallow the activation click so an interactive control inside
    // the body (button, link) doesn't fire from the click that just
    // brought the window forward. Skipped when the click landed on
    // the titlebar (chrome owns its own clicks) or the window has no
    // titlebar at all — chrome-free apps like Stickies need the click
    // to reach the textarea so focus/caret-placement still works.
    if (
      wasInactive &&
      !(/** @type {HTMLElement} */ (e.target).closest("cb-titlebar")) &&
      !win.hasAttribute("no-titlebar")
    ) {
      win.__swallowClick = true;
    }
  });
  win.addEventListener(
    "click",
    (e) => {
      if (win.__swallowClick) {
        e.preventDefault();
        e.stopPropagation();
        win.__swallowClick = false;
      }
    },
    true,
  );
}

// ── Drag ────────────────────────────────────────────────────────────

function wireDrag(win, source) {
  // Pointer events instead of mouse events so touch drags utility windows
  // on mobile. Mouse input dispatches the same pointer events on
  // desktop, so behavior is unchanged there.
  //
  // `source` is normally the cb-titlebar. When it's the cb-window itself
  // we apply a broader skip list — chrome-free apps (no-titlebar) and
  // drag-anywhere apps (titlebar plus body-drag) both share this code-
  // path: drag from any non-interactive surface (excluding textareas,
  // inputs, buttons, the resize handle, anything marked data-no-drag).
  const wholeWindowSource = source === win;
  const noTitlebar = wholeWindowSource;
  source.addEventListener("pointerdown", (e) => {
    // Mobile: app windows are locked to maximized; only utility windows
    // (popover dialogs) remain draggable so they can be repositioned.
    if (isMobile() && !win.hasAttribute("utility")) return;
    if (e.button !== 0 && e.button !== -1) return;
    const t = /** @type {HTMLElement} */ (e.target);
    if (t.closest("cb-close, cb-minimize, cb-maximize, cb-collapse, [data-document-title]"))
      return;
    // Whole-window drag (no-titlebar / drag-anywhere): skip interactive
    // surfaces so a click on the body's textarea/buttons doesn't start a
    // drag. For isolated windows the body lives in a shadow root and
    // e.target retargets to the host, so walk the composed path (which
    // crosses the boundary) instead of closest() on the retargeted target.
    if (noTitlebar) {
      const interactive =
        'textarea, input, button, select, [contenteditable=""], [contenteditable="true"], cb-resize, [data-no-drag]';
      if (e.composedPath().some((el) => el instanceof Element && el.matches(interactive))) return;
    }
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    // Drag chain: this window plus its dock subtree (every cluster
    // member that transitively docks to this one). For the lead the
    // subtree is the whole cluster; for a subordinate it's just this
    // window and its docked descendants. ensureDefaultDocks fills in
    // dock-to on freshly-mounted clusters that haven't been laid out
    // yet, so dragging the lead carries its legacy bottom-chain too.
    // Dragging a subordinate marks the subtree detached so
    // reflowCluster ignores it until re-attach.
    const _dragGroup = win.getAttribute("group");
    if (_dragGroup) ensureDefaultDocks(_dragGroup);
    const members = collectDockSubtree(win);
    if (!win.hasAttribute("group-lead") && win.hasAttribute("group")) {
      for (const m of members) {
        if (!m.hasAttribute("group-lead")) m.dataset.detached = "1";
      }
    }
    const starts = members.map((el) => ({
      el,
      left: parseFloat(el.style.left) || 0,
      top: parseFloat(el.style.top) || 0,
    }));
    // Suppress all transitions on dragged members. The .fade-in class
    // adds `transform 0.5s` and a collapse can leave `top 0.15s` behind;
    // either would make per-frame drag updates tween visibly. Restored
    // on mouseup so the settling phase still animates.
    for (const s of starts) s.el.style.transition = "none";
    // Mark every dragged member with .dragging so apps can style during
    // an in-flight drag (opacity, etc.). Removed in onUp.
    for (const s of starts) s.el.classList.add("dragging");
    // Cursor override: browsers freeze the captured-element cursor at
    // pointerdown time for pointer-capture drags, so neither :active nor
    // a class added mid-drag on the dragged element reliably switches
    // the cursor. Forcing it via a class on <html> with a !important
    // universal selector bypasses that — the cursor applies wherever the
    // pointer goes for the duration of the drag. Opt-in via drag-anywhere
    // so unrelated apps keep their default window-drag cursor (move).
    const dragOverrideCursor = win.hasAttribute("drag-anywhere");
    if (dragOverrideCursor) document.documentElement.classList.add("cb-window-dragging");
    setResizingWindow(win);
    const half = CELL / 2;
    // Snap the lead's position, then apply the SAME delta + overshoot
    // to every other chain member. If a subordinate's start position
    // isn't CELL-aligned (e.g. left over from a collapse-shift), having
    // each member snap independently makes them quantize on different
    // sub-cell rhythms and jitter against each other during drag.
    const leadStart = starts[0];
    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const rawL = leadStart.left + dx;
      const rawT = leadStart.top + dy;
      // Clamp before snapping so the titlebar can't be dragged off-
      // screen. The chain follows the lead's delta, so clamping the
      // lead clamps the whole cluster.
      const { left: cL, top: cT } = clampToViewport(win, rawL, rawT);
      const snapL = Math.round(cL / CELL) * CELL;
      const snapT = Math.round(cT / CELL) * CELL;
      const snapDx = snapL - leadStart.left;
      const snapDy = snapT - leadStart.top;
      // Sub-cell elastic — sourced from the clamped position so the
      // window stops cleanly at the edge instead of continuing to
      // jiggle by a few pixels (which read as a "weird resize").
      const dL = Math.max(-half, Math.min(half, cL - snapL));
      const dT = Math.max(-half, Math.min(half, cT - snapT));
      const offX = (dL * Math.abs(dL)) / half;
      const offY = (dT * Math.abs(dT)) / half;
      for (const s of starts) {
        s.el.style.left = s.left + snapDx + "px";
        s.el.style.top = s.top + snapDy + "px";
        s.el.style.transform = `translate(${offX}px, ${offY}px)`;
      }
    };
    const onUp = () => {
      // Restore transitions so the .settling phase can ease back to zero.
      for (const s of starts) s.el.style.transition = "";
      for (const s of starts) {
        s.el.classList.remove("dragging");
        s.el.classList.add("settling");
        s.el.style.transform = "translate(0, 0)";
      }
      if (dragOverrideCursor) document.documentElement.classList.remove("cb-window-dragging");
      setTimeout(() => {
        for (const s of starts) {
          s.el.classList.remove("settling");
          s.el.style.transform = "";
        }
      }, SETTLE_MS);
      setResizingWindow(null);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      // Re-attach: ask the dock-finder which existing cluster member
      // edge the dropped head landed flush against. On a hit we set
      // dock-to/dock-side on the head only — its descendants keep
      // pointing at it, so the whole subtree slots back in. reflowCluster
      // then snaps everything to the parent's edge.
      if (win.dataset.detached && win.hasAttribute("group")) {
        const g = win.getAttribute("group");
        const hit = findDockTarget(win);
        if (hit) {
          win.dataset.dockTo = dockTitle(hit.target);
          win.dataset.dockSide = hit.side;
          for (const m of members) delete m.dataset.detached;
          reflowCluster(g);
          saveClusterDocks(g);
        }
      }
      for (const s of starts) {
        s.el.dispatchEvent(new CustomEvent("cb-window-geom-changed"));
      }
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
  });
}

// ── Resize ──────────────────────────────────────────────────────────

function wireResize(win, handle) {
  handle.addEventListener("pointerdown", (e) => {
    // Mobile: app windows are locked to maximized — no manual resize.
    // Utility windows keep their handle so popover dialogs can grow.
    if (isMobile() && !win.hasAttribute("utility")) return;
    if (e.button !== 0 && e.button !== -1) return;
    // Don't allow resizing a collapsed window: the dragged height would
    // be stored as the new "restored" height, breaking the next expand.
    if (win.classList.contains("collapsed")) return;
    e.preventDefault();
    e.stopPropagation();
    const yOnly = win.hasAttribute("resize-y");
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = win.offsetWidth;
    const startH = win.offsetHeight;
    setResizingWindow(win);
    const half = CELL / 2;
    let pendingW = startW,
      pendingH = startH;
    const groupName = win.getAttribute("group");

    const titlebar = /** @type {HTMLElement | null} */ (win.querySelector("cb-titlebar"));
    const body = /** @type {HTMLElement | null} */ (win.querySelector("cb-body"));
    const setHeight = (h) => {
      if (yOnly) {
        // resize-y windows have no inner scroll target — drive the outer
        // height and cb-body directly so the contents (canvas, playlist)
        // can fill the new size.
        win.style.height = h + "px";
        if (body && titlebar) {
          body.style.height = h - titlebar.offsetHeight + "px";
        }
      } else {
        win.applyHeight(h);
      }
    };
    // Per-window minimum sizes (manifest minWidth / minHeight) override
    // the global 220×60 floor. Apps with mandatory chrome (toolbar +
    // body + statusbar) set these so the user can't shrink past the
    // point where chrome would clip.
    //
    // A sentinel value of "content" measures the body's intrinsic
    // min-content size and uses that as the floor, so apps don't have
    // to hand-tune pixel values — the window can shrink as small as
    // its content lets it, but no smaller.
    const minWAttr = win.getAttribute("min-width");
    const minHAttr = win.getAttribute("min-height");
    let minW = parseInt(minWAttr, 10) || 220;
    let minH = parseInt(minHAttr, 10) || 60;
    if (minWAttr === "content" || minHAttr === "content") {
      const m = measureContentMin(win, body);
      if (minWAttr === "content") minW = m.w;
      if (minHAttr === "content") minH = m.h;
    }
    const onMove = (ev) => {
      const rawW = yOnly ? startW : Math.max(minW, startW + ev.clientX - startX);
      const rawH = Math.max(minH, startH + ev.clientY - startY);
      const snapW = yOnly ? startW : Math.max(minW, Math.round(rawW / CELL) * CELL);
      const snapH = Math.max(minH, Math.round(rawH / CELL) * CELL);
      const dW = rawW - snapW;
      const dH = rawH - snapH;
      const easedW = snapW + (dW * Math.abs(dW)) / half;
      const easedH = snapH + (dH * Math.abs(dH)) / half;
      pendingW = snapW;
      pendingH = snapH;
      if (!yOnly) win.style.width = easedW + "px";
      setHeight(easedH);
      // Re-layout the cluster from the lead so descendants of the
      // resized window follow its new bounds (bottom-docked panels
      // slide with height, right-docked panels slide with width, etc.).
      if (groupName) reflowCluster(groupName);
    };
    const onUp = () => {
      win.classList.add("settling");
      if (!yOnly) win.style.width = pendingW + "px";
      setHeight(pendingH);
      if (groupName) reflowCluster(groupName);
      setTimeout(() => win.classList.remove("settling"), SETTLE_MS);
      setResizingWindow(null);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      win.dispatchEvent(new CustomEvent("cb-window-geom-changed"));
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
  });
}

// ── Collapse ────────────────────────────────────────────────────────

function toggleCollapseImpl(win) {
  const body = /** @type {HTMLElement} */ (win.querySelector("cb-body"));
  const titlebar = /** @type {HTMLElement | null} */ (win.querySelector("cb-titlebar"));
  const isCollapsed = win.classList.contains("collapsed");
  setResizingWindow(win);
  const clearFlag = () => setResizingWindow(null);

  // If a prior collapse/expand transition is still in flight, its
  // transitionend listener is still attached to cb-body. Interrupting
  // it by toggling again means the listener fires on our NEW transition
  // and runs its (stale) cleanup — which clears body.style.height,
  // reverting the window to its natural height. Strip any leftover.
  if (win._collapseHandler) {
    body.removeEventListener("transitionend", win._collapseHandler);
    win._collapseHandler = null;
  }

  const group = win.getAttribute("group");
  const myBottom = win.offsetTop + win.offsetHeight;
  const below = group
    ? /** @type {HTMLElement[]} */ ([
        ...document.querySelectorAll(`cb-window[group="${group}"]:not([data-detached])`),
      ]).filter((m) => m !== win && m.offsetTop >= myBottom - 1)
    : /** @type {HTMLElement[]} */ ([]);
  const shiftMembers = (dy) => {
    below.forEach((m) => {
      const top0 = parseFloat(m.style.top) || 0;
      m.style.transition = "top 0.15s ease";
      m.style.top = top0 + dy + "px";
    });
  };
  const clearMemberTransition = () => {
    below.forEach((m) => {
      m.style.transition = "";
    });
  };
  // Outer window height tracks the body. If the window had an explicit
  // height set (Amp cluster + resized windows), we mirror the body
  // collapse on the cb-window itself so the outer box shrinks.
  const hadHeight = !!win.style.height;
  const fullOuterH = win.offsetHeight;
  const titlebarH = titlebar?.offsetHeight || 0;
  // offsetHeight - clientHeight gives the window's own vertical borders
  // (top + bottom). With our current chrome it's 1px for stand-alone
  // windows (top border only) and 0 for docked group subordinates (no
  // top border either). Without this term, the collapsed height was
  // `titlebarH` exactly — 1px short on stand-alone windows, which
  // clipped the titlebar's bottom border via overflow:hidden.
  const bordersV = win.offsetHeight - win.clientHeight;
  const collapsedH = titlebarH + bordersV;

  if (isCollapsed) {
    win.classList.remove("collapsed");
    // Prefer the stored pre-collapse outer height — scrollHeight is
    // unreliable here because content with `height:100%` collapses to
    // zero when its parent is zero, which would leave members below
    // at the collapsed position and visually detached.
    const stored = parseFloat(win.dataset.collapsedFromHeight || "");
    const target = stored ? Math.max(0, stored - collapsedH) : body.scrollHeight;
    body.style.height = "0px";
    void body.offsetHeight;
    body.style.height = target + "px";
    shiftMembers(target);
    if (hadHeight) {
      win.style.transition = "height 0.15s ease";
      win.style.height = (stored || collapsedH + target) + "px";
      delete win.dataset.collapsedFromHeight;
    }
    win._collapseHandler = function onEnd(e) {
      if (e.propertyName !== "height") return;
      body.style.height = "";
      body.removeEventListener("transitionend", onEnd);
      win._collapseHandler = null;
      win.style.transition = "";
      clearMemberTransition();
      clearFlag();
    };
    body.addEventListener("transitionend", win._collapseHandler);
  } else {
    const oldH = body.offsetHeight;
    // Shift below-cluster members by the OUTER window's height change.
    const delta = fullOuterH - collapsedH;
    body.style.height = oldH + "px";
    void body.offsetHeight;
    win.classList.add("collapsed");
    body.style.height = "0px";
    shiftMembers(-delta);
    if (hadHeight) {
      win.dataset.collapsedFromHeight = fullOuterH + "";
      win.style.transition = "height 0.15s ease";
      win.style.height = collapsedH + "px";
    }
    win._collapseHandler = function onEnd(e) {
      if (e.propertyName !== "height") return;
      body.removeEventListener("transitionend", onEnd);
      win._collapseHandler = null;
      win.style.transition = "";
      clearMemberTransition();
      clearFlag();
    };
    body.addEventListener("transitionend", win._collapseHandler);
  }
}

// ── Element registration helpers ────────────────────────────────────
// The cb-window family is registered as Inert custom elements in
// js/components/cb-window.js — Window builds them via createElement,
// so the browser upgrades them through the standard custom-element path.
// registerWindow + unregisterWindow are called from cb-window.js's
// connectedCallback / disconnectedCallback to keep the focus/taskbar
// registry in sync.

export { registerWindow, unregisterWindow };

// Helper for app-mount: bind the per-window emotion instance to the
// shadow root and stash it on the element for the Solid renderer to
// pick up via activeCss. Returns the instance so callers can hand it
// to defineApp's render seam too.
export function bindEmotionToShadow(win) {
  const shadow = /** @type {ShadowRoot} */ (win.$root);
  const css = makeEmotionInstance(shadow);
  return css;
}

// removeFromActiveStack + notifyWindowDeactivated re-export for the
// taskbar/window-actions wiring (legacy callers used to grab these via
// cb-window.js's re-export shim — keep the import shape intact).
export { removeFromActiveStack, notifyWindowDeactivated };
