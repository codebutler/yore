// Taskbar — pc-ui widget family that stamps the bottom taskbar chrome
// and the eight constituent custom-element pieces. Absorbed from the
// former <cb-taskbar>-family custom elements + css/cb-taskbar.css +
// css/cb-quick-launch.css triple: the element tags survive as Inert
// markers (consumers + selectors across the codebase target
// `cb-taskbar`/`cb-task-button`/`cb-tray-icon`/etc. by tag), but the
// chrome stamping in the connectedCallbacks AND the styling now live
// here. The widget functions are factory helpers — they return the
// underlying custom element (already populated) so imperative consumers
// (the `js/taskbar/*.js` modules) can grab a ref and proceed exactly as
// they did with hand-rolled `document.createElement` calls.
//
// Public surface:
//
//   Taskbar()             → <cb-taskbar>  (empty host; initTaskbar stamps
//                                          children)
//   Tray()                → <cb-tray>     (inert container; auto-starts
//                                          .is-empty / .bootstrapping)
//   TrayIcon({ id, icon, label, attention?, playing?, onClick?, onContextMenu? })
//                         → <cb-tray-icon> (glyph slot, attention dot,
//                                           Winamp EQ overlay)
//   TaskButton({ target, label, icon?, onClick?, onContextMenu? })
//                         → <cb-task-button>
//   StartButton({ onClick? }) → <cb-start-button>
//   ShowDesktopButton({ onClick? }) → <cb-show-desktop>
//   QuickLaunchIcon({ pinPath, tooltip?, onClick?, onContextMenu? })
//                         → <cb-quick-launch-icon>
//   Clock({ onClick? })   → <cb-clock>    (exposes setTime / setDate)
//
// The widgets are intentionally light — each returns the already-built
// custom-element node and the heavier per-element state (drag-reorder,
// FLIP morph targets, live tick) stays in the existing taskbar/*.js
// consumer modules. Callers that prefer pure `document.createElement` +
// `setAttribute` for one-off cases still work too, because the custom-
// element classes below populate themselves on connect.
//
// CSS — verbatim port of css/cb-taskbar.css + css/cb-quick-launch.css,
// injected globally at module-load via emotion's injectGlobal. Selectors
// are unchanged so every existing rule that target cb-taskbar/cb-tray/
// .cb-tasks/.cb-tray-glyph/etc. keeps matching.

import { paintGlyph } from "../../../icon-glyph.js";
import { injectGlobalCss } from "../inject-global.js";
import { applyIconMaskStyle } from "../../pc-ui-recipes/icon.js";

// ── Global chrome CSS ───────────────────────────────────────────────
// Verbatim port of css/cb-taskbar.css + css/cb-quick-launch.css. The
// quick-launch block was wrapped in `@scope (cb-taskbar)` in its
// original file; that scope is preserved here so cb-quick-look's
// `.cb-ql-glyph` rule doesn't bleed in from outside the taskbar tree.

const CHROME_CSS = `
/* Bottom taskbar — Win95 layout in the existing CRT aesthetic.
   Start button left, task buttons center, system tray + clock right.
   Same scanline + accent-border treatment as the rest of the chrome
   (no gray bevels). */

cb-taskbar {
    display: flex;
    align-items: stretch;
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    height: 28px;
    z-index: var(--z-taskbar);
    background: var(--bg-window);
    border-top: 1px solid rgb(var(--c-accent) / 0.55);
    font-family: "VT323", monospace;
    font-size: 15px;
    letter-spacing: 0.05em;
    color: rgb(var(--c-fg) / 0.85);
    /* Scanline texture — same trick as cb-dock-icon-window::before */
    background-image: repeating-linear-gradient(
        0deg,
        transparent 0px,
        transparent 1px,
        rgb(var(--c-accent) / 0.05) 1px,
        rgb(var(--c-accent) / 0.05) 2px
    );
}

/* While the screensaver is active the bar must not paint over the saver
   visual. display:none also collapses its offsetHeight so the WM's
   strut returns 0 — working area expands automatically. */
body.saver-active cb-taskbar {
    display: none;
}

/* Only .cb-tasks (the window list) may shrink under width pressure.
   The start button, show-desktop, tray, and clock keep their natural
   size — they're fixed UI affordances, not space-flexible. */
cb-start-button,
cb-show-desktop,
cb-tray,
cb-clock,
.cb-tray-toggle {
    flex-shrink: 0;
}

cb-start-button {
    display: inline-flex;
    align-items: center;
    padding: 0 28px;
    cursor: var(--cursor-pointer);
    /* Lift bg-window's lightness without mixing in white — mixing with
     white desaturated the dark-mode navy into gray. Relative color
     syntax keeps chroma + hue, only bumps L. In dark mode we also
     bump chroma so the lifted color reads as a saturated navy
     instead of gray (bg-window's chroma is near zero). */
    background: oklch(from var(--bg-window) calc(l + 0.12) c h);
    border-right: 1px solid rgb(var(--c-accent) / 0.35);
}
@media (prefers-color-scheme: dark) {
    cb-start-button {
        background: oklch(
            from var(--bg-window) calc(l + 0.12) calc(c + 0.06) h
        );
    }
}
cb-start-button:hover {
    background: rgb(var(--c-accent) / 0.12);
}
cb-start-button:active,
cb-start-button.open {
    background: rgb(var(--c-accent) / 0.18);
}
.cb-start-label {
    color: rgb(var(--c-fg) / 0.85);
    width: 16px;
    height: 16px;
}

cb-show-desktop {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0 8px;
    cursor: var(--cursor-pointer);
    border-left: 1px solid rgb(var(--c-accent) / 0.35);
    color: rgb(var(--c-fg) / 0.85);
}
cb-show-desktop:hover {
    background: rgb(var(--c-accent) / 0.08);
}
cb-show-desktop:active {
    background: rgb(var(--c-accent) / 0.18);
}
.cb-show-desktop-glyph {
    width: 16px;
    height: 16px;
}

.cb-tasks {
    display: flex;
    align-items: stretch;
    flex: 1 1 auto;
    min-width: 0; /* allow children to shrink with ellipsis */
    gap: 2px;
    padding: 2px;
    overflow: hidden;
}

cb-task-button {
    display: inline-flex;
    align-items: center;
    /* Shrinks aggressively (min-width:0) so a crowded taskbar squeezes the
     buttons down rather than clipping the trailing ones — the label
     ellipsifies first, and at the extreme only the glyph survives. */
    flex: 1 1 auto;
    min-width: 0;
    max-width: 160px;
    padding: 0 8px;
    cursor: var(--cursor-pointer);
    border: 1px solid rgb(var(--c-accent) / 0.35);
    background: transparent;
    color: rgb(var(--c-fg) / 0.85);
    overflow: hidden;
    /* Enter/leave animation — shrink to zero width + fade. */
    transition:
        max-width 180ms ease-out,
        min-width 180ms ease-out,
        opacity 180ms ease-out,
        padding-left 180ms ease-out,
        padding-right 180ms ease-out,
        border-width 180ms ease-out,
        margin-right 180ms ease-out;
    /* Same scanline as the bar — subtler */
    background-image: repeating-linear-gradient(
        0deg,
        transparent 0px,
        transparent 1px,
        rgb(var(--c-accent) / 0.04) 1px,
        rgb(var(--c-accent) / 0.04) 2px
    );
}
cb-task-button.entering,
cb-task-button.leaving {
    max-width: 0;
    min-width: 0;
    opacity: 0;
    padding-left: 0;
    padding-right: 0;
    border-width: 0;
}
cb-task-button .cb-task-glyph {
    width: 14px;
    height: 14px;
    margin-right: 6px;
    flex: 0 0 auto;
    color: rgb(var(--c-accent) / 0.95);
}
cb-task-button .cb-task-label {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1 1 auto;
    min-width: 0;
    text-transform: uppercase;
}
cb-task-button:hover {
    background-color: rgb(var(--c-accent) / 0.08);
}
cb-task-button.pressed {
    background-color: rgb(var(--c-accent) / 0.18);
    border-color: rgb(var(--c-accent) / 0.6);
}
cb-task-button.min {
    opacity: 0.7;
}
/* Drag-reorder: source button dims while in flight; the hovered target
   shows an accent-colored bar on the side the drop will land. */
cb-task-button.dragging {
    opacity: 0.4;
}
cb-task-button.drop-before {
    box-shadow: inset 2px 0 0 0 rgb(var(--c-accent) / 0.95);
}
cb-task-button.drop-after {
    box-shadow: inset -2px 0 0 0 rgb(var(--c-accent) / 0.95);
}
/* Attention: a window requesting attention (e.g. Buddies IM with a new
   message arriving while not focused). Pulses the button's background +
   border in the accent color so it reads as "needs attention" without
   stealing focus. Cleared when the window is activated. */
cb-task-button.attention {
    animation: cb-task-attention 1.4s ease-in-out infinite;
    border-color: rgb(var(--c-accent) / 0.85);
}
@keyframes cb-task-attention {
    0%,
    100% {
        background-color: rgb(var(--c-accent) / 0.1);
    }
    50% {
        background-color: rgb(var(--c-accent) / 0.4);
    }
}

cb-tray {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 8px;
    border-left: 1px solid rgb(var(--c-accent) / 0.35);
    overflow: hidden;
    /* When empty (.is-empty), collapse padding + border + opacity so the
     whole strip disappears smoothly instead of leaving a vestigial gap
     after the last icon's leave animation. */
    transition:
        padding-left 180ms ease-out,
        padding-right 180ms ease-out,
        border-left-width 180ms ease-out,
        opacity 180ms ease-out;
}
cb-tray.is-empty {
    padding-left: 0;
    padding-right: 0;
    border-left-width: 0;
    opacity: 0;
}
/* Suppress transitions during initial boot so the tray + the icons
   that register synchronously at startup land in their final state
   without animating. Cleared after flushPending paints the first frame. */
cb-tray.bootstrapping,
cb-tray.bootstrapping * {
    transition: none !important;
}

cb-tray-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    position: relative;
    width: 18px;
    height: 18px;
    cursor: var(--cursor-pointer);
    color: rgb(var(--c-fg) / 0.85);
    overflow: hidden;
    /* Slide-in/out on add/remove. Width collapses to 0 and the gap is
     pulled back via negative margin so adjacent icons shift smoothly. */
    transition:
        width 180ms ease-out,
        opacity 180ms ease-out,
        margin-right 180ms ease-out;
}
cb-tray-icon:hover {
    color: rgb(var(--c-accent) / 0.95);
}
cb-tray-icon.entering,
cb-tray-icon.leaving {
    width: 0;
    opacity: 0;
    margin-right: -4px;
}
.cb-tray-glyph {
    display: inline-block;
    width: 16px;
    height: 16px;
}
.cb-tray-glyph.px-icon {
    /* Already sized by .px-icon (1em); override to 16px for the tray. */
    width: 16px;
    height: 16px;
}
.cb-tray-dot {
    position: absolute;
    top: 1px;
    right: 1px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #f44;
    box-shadow: 0 0 4px rgba(255, 80, 80, 0.7);
    opacity: 0;
    pointer-events: none;
}
cb-tray-icon[attention] .cb-tray-dot {
    opacity: 1;
    animation: cb-tray-pulse 1.4s ease-in-out infinite;
}
@keyframes cb-tray-pulse {
    0%,
    100% {
        transform: scale(1);
        opacity: 1;
    }
    50% {
        transform: scale(1.3);
        opacity: 0.6;
    }
}

/* Winamp-style EQ bars that REPLACE the tray glyph while [playing] is
   set (e.g. Amp reporting background playback). Three bars driven
   by the FFT analyser via --eq-1/--eq-2/--eq-3 CSS vars. */
.cb-tray-eq {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    gap: 2px;
    padding: 2px 1px;
    box-sizing: border-box;
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms ease-out;
}
cb-tray-icon[playing] .cb-tray-glyph {
    opacity: 0;
}
cb-tray-icon[playing] .cb-tray-eq {
    opacity: 1;
}
.cb-tray-glyph {
    transition: opacity 120ms ease-out;
}
.cb-tray-eq i {
    width: 4px;
    height: 100%;
    background: rgb(var(--c-accent) / 0.95);
    transform-origin: bottom;
    /* --eq-N is updated each rAF tick from the FFT analyser by Amp.
     Clamp visible range so even silence shows a stub instead of vanishing. */
    transform: scaleY(0.15);
}
cb-tray-icon[playing] .cb-tray-eq i:nth-child(1) {
    transform: scaleY(calc(var(--eq-1, 0.2) * 0.85 + 0.15));
}
cb-tray-icon[playing] .cb-tray-eq i:nth-child(2) {
    transform: scaleY(calc(var(--eq-2, 0.2) * 0.85 + 0.15));
}
cb-tray-icon[playing] .cb-tray-eq i:nth-child(3) {
    transform: scaleY(calc(var(--eq-3, 0.2) * 0.85 + 0.15));
}
@media (prefers-reduced-motion: reduce) {
    cb-tray-icon[playing] .cb-tray-eq i {
        transform: scaleY(0.6);
    }
}

/* Network modem tray glyph — XP-style TX/RX activity flash: a brief
   brightness pop so traffic is visible in the tray. js/taskbar/tray.js
   re-adds \`.is-active\` per burst to restart the animation. Lives here (the
   global taskbar sheet) rather than the Network modal's shadow sheet, since
   the tray icon is light-DOM chrome the modal sheet can't reach. */
@keyframes cb-network-activity {
    0%   { filter: brightness(1.8); }
    100% { filter: brightness(1); }
}
cb-tray-icon[data-id="network"] .cb-tray-glyph.is-active {
    animation: cb-network-activity 220ms ease-out;
}

/* Shared custom hover tooltip — used by any element carrying
   \`data-tooltip\`. Managed by js/tooltip.js; single shared element
   appended to <body>; JS positions it above (or below, if clipped) the
   hovered target. Replaces native title-attr tooltips where opted in
   so we control timing + styling. */
.cb-tooltip {
    position: fixed;
    z-index: 1100; /* above taskbar (1000), below modals/saver */
    padding: 3px 8px;
    border: 1px solid rgb(var(--c-accent) / 0.6);
    background: var(--bg-window);
    box-shadow: 1px 1px 0 rgb(var(--c-accent) / 0.25);
    font-family: "VT323", monospace;
    font-size: 12px;
    letter-spacing: 0.02em;
    color: rgb(var(--c-fg) / 0.95);
    max-width: 280px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
    opacity: 0;
    transform: translateY(2px);
    transition:
        opacity 90ms ease-out,
        transform 90ms ease-out;
}
.cb-tooltip.open {
    opacity: 1;
    transform: translateY(0);
}
/* While measuring (before final placement), keep the element invisible
   AND off-screen so the unpositioned first frame doesn't flash in the
   corner. opacity-suppress preserves the .open class's fade-in once
   measuring is done and the class is removed. */
.cb-tooltip.measuring {
    left: -10000px !important;
    top: -10000px !important;
    opacity: 0 !important;
    transition: none;
}

cb-clock {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px;
    border-left: 1px solid rgb(var(--c-accent) / 0.35);
    color: rgb(var(--c-fg) / 0.85);
    white-space: nowrap;
}
.cb-clock-time,
.cb-clock-date {
    white-space: nowrap;
}
.cb-clock-time {
    font-weight: 500;
}
.cb-clock-date {
    color: rgb(var(--c-fg) / 0.55);
}

/* Mobile shrinks: hide date and tray labels under 640px. */
@media (max-width: 640px) {
    .cb-clock-date {
        display: none;
    }
    cb-task-button {
        min-width: 50px;
        max-width: 100px;
        padding: 0 4px;
    }
}

/* Volume flyout — popped above the volume tray icon on click. CRT
   chrome to match the dialog / start-menu vocabulary. Vertical custom
   slider widget: track + fill-from-bottom + thumb on the value line. */
.cb-volume-flyout {
    position: fixed;
    z-index: 10000;
    padding: 10px 14px;
    background: var(--bg-window);
    border: 1px solid rgb(var(--c-accent) / 0.6);
    box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
    background-image: repeating-linear-gradient(
        0deg,
        transparent 0px,
        transparent 1px,
        rgb(var(--c-accent) / 0.03) 1px,
        rgb(var(--c-accent) / 0.03) 2px
    );
    transform-origin: bottom center;
    transform: scale(0.5);
    opacity: 0;
    transition:
        transform 140ms ease-out,
        opacity 140ms ease-out;
}
.cb-volume-flyout.open {
    transform: scale(1);
    opacity: 1;
}
.cb-volume-flyout.closing {
    transform: scale(0.5);
    opacity: 0;
}
.cb-volume-track {
    position: relative;
    width: 12px;
    height: 120px;
    background: rgb(var(--c-accent) / 0.06);
    border: 1px solid rgb(var(--c-accent) / 0.55);
    cursor: var(--cursor-pointer);
    touch-action: none;
}
.cb-volume-fill {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: var(--volume, 0%);
    background: rgb(var(--c-accent) / 0.45);
    pointer-events: none;
}
.cb-volume-thumb {
    position: absolute;
    left: -3px;
    right: -3px;
    height: 4px;
    bottom: var(--volume, 0%);
    transform: translateY(50%);
    background: rgb(var(--c-accent) / 0.95);
    border: 1px solid rgb(var(--c-fg) / 0.6);
    box-sizing: content-box;
    pointer-events: none;
}

/* ── Mobile (Windows CE) ────────────────────────────────────────────
   Taskbar flips to the top edge, all targets grow for touch, the per-
   window task buttons collapse into a single switcher button + drawer.
   Every rule below is additive — desktop layout is untouched when
   \`html.mobile\` is absent. */

html.mobile cb-taskbar {
    top: 0;
    bottom: auto;
    height: calc(40px + env(safe-area-inset-top));
    padding-top: env(safe-area-inset-top);
    border-top: 0;
    border-bottom: 1px solid rgb(var(--c-accent) / 0.55);
    font-size: 18px;
}
html.mobile cb-start-button {
    padding: 0 14px;
}
html.mobile .cb-start-label,
html.mobile .cb-show-desktop-glyph,
html.mobile .cb-tray-glyph,
html.mobile .cb-tray-glyph.px-icon {
    width: 22px;
    height: 22px;
}
html.mobile cb-tray-icon {
    width: 28px;
    height: 28px;
}
/* Stack time over date on mobile so both fit in the taller bar. */
html.mobile cb-clock {
    flex-direction: column;
    align-items: flex-end;
    justify-content: center;
    gap: 0;
    padding: 0 12px;
    line-height: 1.05;
}
html.mobile .cb-clock-time {
    font-size: 16px;
}
html.mobile .cb-clock-date {
    font-size: 11px;
    display: inline;
}
/* The chevron toggle is desktop-hidden by default; on mobile we now
   render the tray inline next to the clock instead of behind a popover,
   so the toggle stays hidden on mobile too. */
.cb-tray-toggle {
    display: none;
}
/* Inline tray on mobile — same layout as desktop, sized up for touch. */
html.mobile cb-tray cb-tray-icon {
    width: 32px;
    height: 32px;
}
html.mobile cb-tray cb-tray-icon .cb-tray-glyph,
html.mobile cb-tray cb-tray-icon .cb-tray-glyph.px-icon {
    width: 22px;
    height: 22px;
}
/* Show-desktop button is hidden on mobile — surfaced as a row inside
   the switcher drawer instead. */
html.mobile cb-show-desktop { display: none; }

/* Switcher button — fills the .cb-tasks slot, shows the active window
   icon + title. Pressed state mirrors drawer open. */
html.mobile cb-task-button.switcher {
    min-width: 0;
    max-width: none;
    flex: 1 1 auto;
    height: 100%;
    padding: 0 0 0 12px;
    border: 0;
    background: transparent;
    gap: 6px;
}
html.mobile cb-task-button.switcher.empty {
    display: none;
}
/* \`all-min\` = windows are open but all minimized. Keep the switcher
   tappable (so the drawer can restore them) but drop the close-X since
   there's no single window to act on, and collapse the icon slot so the
   label sits at the natural inset rather than next to an empty box. */
html.mobile cb-task-button.switcher.all-min .cb-switcher-close,
html.mobile cb-task-button.switcher.all-min .cb-task-glyph {
    display: none;
}
html.mobile cb-task-button.switcher.all-min .cb-task-label {
    color: rgb(var(--c-fg) / 0.6);
}
/* Close-active-window button embedded in the switcher tab. Tap to close
   whatever window the switcher label currently names — distinct from the
   drawer-row close (the latter is per-listed-window). */
html.mobile cb-task-button.switcher .cb-switcher-close {
    position: relative;
    width: 32px;
    height: 32px;
    min-height: 0;
    padding: 0;
    margin-left: auto;
    border: 1px solid rgb(var(--c-accent) / 0.35);
    background: var(--bg-button);
    color: rgb(var(--c-fg) / 0.85);
    cursor: var(--cursor-pointer);
    flex: 0 0 auto;
    font-size: 0;
    line-height: 1;
}
html.mobile cb-task-button.switcher .cb-switcher-close::before,
html.mobile cb-task-button.switcher .cb-switcher-close::after {
    content: "";
    position: absolute;
    top: 50%;
    left: 50%;
    width: 12px;
    height: 1.5px;
    background: currentColor;
}
html.mobile cb-task-button.switcher .cb-switcher-close::before {
    transform: translate(-50%, -50%) rotate(45deg);
}
html.mobile cb-task-button.switcher .cb-switcher-close::after {
    transform: translate(-50%, -50%) rotate(-45deg);
}
html.mobile cb-task-button.switcher .cb-switcher-close:active {
    background: rgb(var(--c-accent) / 0.18);
}

/* Drawer — drops from under the bar, scanline + accent border to match
   the rest of the chrome. Rows ≥44px tall for touch. Desktop keeps the
   max-height-70vh drop; mobile breaks out to full screen (rule below). */
.cb-switcher-drawer {
    display: none;
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    max-height: 70vh;
    overflow-y: auto;
    background: var(--bg-window);
    border-bottom: 1px solid rgb(var(--c-accent) / 0.55);
    border-left: 1px solid rgb(var(--c-accent) / 0.55);
    border-right: 1px solid rgb(var(--c-accent) / 0.55);
    box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
    background-image: repeating-linear-gradient(
        0deg,
        transparent 0px,
        transparent 1px,
        rgb(var(--c-accent) / 0.05) 1px,
        rgb(var(--c-accent) / 0.05) 2px
    );
    z-index: 1;
}
.cb-switcher-drawer.open {
    display: block;
}
.cb-switcher-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    padding: 0 14px;
    cursor: var(--cursor-pointer);
    border-bottom: 1px solid rgb(var(--c-accent) / 0.2);
    overflow: hidden;
    transition:
        opacity 180ms ease-out,
        min-height 180ms ease-out,
        padding 180ms ease-out;
}
.cb-switcher-row.leaving {
    opacity: 0;
    min-height: 0;
    padding-top: 0;
    padding-bottom: 0;
    border-bottom-width: 0;
}
.cb-switcher-row:last-child {
    border-bottom: 0;
}
.cb-switcher-row.active {
    background: rgb(var(--c-accent) / 0.12);
}
.cb-switcher-row.min .cb-switcher-glyph,
.cb-switcher-row.min .cb-switcher-label {
    opacity: 0.55;
}
.cb-switcher-row:active {
    background: rgb(var(--c-accent) / 0.18);
}
.cb-switcher-glyph {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    color: rgb(var(--c-accent) / 0.95);
    flex: 0 0 auto;
}
.cb-switcher-glyph .px-icon {
    width: 18px;
    height: 18px;
}
.cb-switcher-label {
    flex: 1 1 auto;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: rgb(var(--c-fg) / 0.9);
}
/* Same diagonal-cross treatment as cb-close in the titlebar — drawn from
   pseudo-element bars rather than glyph text so it stays crisp + theme-
   aware. The button itself is the touch target; the bars are decorative. */
.cb-switcher-close {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    min-height: 0;
    padding: 0;
    border: 1px solid rgb(var(--c-accent) / 0.35);
    background: var(--bg-button);
    color: rgb(var(--c-fg) / 0.85);
    cursor: var(--cursor-pointer);
    flex: 0 0 auto;
    font-size: 0;
    line-height: 1;
}
.cb-switcher-close::before,
.cb-switcher-close::after {
    content: "";
    position: absolute;
    top: 50%;
    left: 50%;
    width: 14px;
    height: 1.5px;
    background: currentColor;
}
.cb-switcher-close::before {
    transform: translate(-50%, -50%) rotate(45deg);
}
.cb-switcher-close::after {
    transform: translate(-50%, -50%) rotate(-45deg);
}
.cb-switcher-close:active {
    background: rgb(var(--c-accent) / 0.18);
    color: rgb(var(--c-accent) / 0.95);
}
.cb-switcher-empty {
    padding: 18px 14px;
    text-align: center;
    color: rgb(var(--c-fg) / 0.55);
    font-style: italic;
}

/* Mobile: drawer fills the viewport below the taskbar — it's the
   primary navigation surface, so a 70vh drop felt half-committed. The
   taskbar is position:fixed at the top, so the drawer becomes
   position:fixed too and anchors to the bar's bottom edge. */
html.mobile .cb-switcher-drawer {
    position: fixed;
    top: calc(40px + env(safe-area-inset-top));
    left: 0;
    right: 0;
    bottom: 0;
    max-height: none;
    border-left-width: 0;
    border-right-width: 0;
}
html.mobile .cb-switcher-row {
    min-height: 56px;
    padding: 0 18px;
    font-size: 16px;
}

/* ── Quick Launch (formerly css/cb-quick-launch.css) ────────────────
   Win98-style pinned-app strip between the start button and the task
   buttons. The outer rules are scoped to cb-taskbar so the bare
   .cb-ql-glyph selector inside doesn't collide with css/cb-quick-look's
   identically-named (but unrelated) rule. */

@scope (cb-taskbar) {
  .cb-quick-launch {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 0 6px;
    border-right: 1px solid rgb(var(--c-accent) / 0.35);
    overflow: hidden;
    /* Hold the strip's intrinsic width — only .cb-tasks shrinks when the
       taskbar gets crowded. */
    flex-shrink: 0;
    transition:
      padding-left  180ms ease-out,
      padding-right 180ms ease-out,
      border-right-width 180ms ease-out,
      opacity 180ms ease-out;
  }
  .cb-quick-launch.is-empty {
    padding-left: 0;
    padding-right: 0;
    border-right-width: 0;
    opacity: 0;
  }
  .cb-quick-launch.bootstrapping,
  .cb-quick-launch.bootstrapping * {
    transition: none !important;
  }

  cb-quick-launch-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    cursor: var(--cursor-pointer);
    color: rgb(var(--c-fg) / 0.85);
    box-sizing: border-box;
    overflow: hidden;
    /* Width + opacity + margin animate together so neighbors slide in
       to fill the gap when a pin is added or removed. Same vocabulary
       as cb-tray-icon. */
    transition: width 180ms ease-out, opacity 180ms ease-out, margin-right 180ms ease-out;
  }
  cb-quick-launch-icon:hover {
    color: rgb(var(--c-accent) / 0.95);
    background: rgb(var(--c-accent) / 0.08);
  }
  cb-quick-launch-icon.dragging { opacity: 0.4; }
  cb-quick-launch-icon.is-broken { opacity: 0.5; }
  /* Enter/leave: shrink to zero width + fade. Negative margin-right
     swallows the strip's \`gap\` so the surrounding icons close ranks
     smoothly instead of leaving a vestigial gap. */
  cb-quick-launch-icon.entering,
  cb-quick-launch-icon.leaving {
    width: 0;
    opacity: 0;
    margin-right: -2px;
  }

  .cb-ql-glyph {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    /* cb-quick-look.css owns a bare \`.cb-ql-glyph { color: c-accent }\`
       rule (different feature, same abbreviation) that leaks into the
       taskbar. Force inherit so the icon picks up cb-quick-launch-icon's
       c-fg / 0.85 — matching the start menu items. */
    color: inherit;
  }
  /* The .px-icon child paintGlyph stamps inside .cb-ql-glyph defaults to
     1em (= taskbar font-size, 15px). Force 16px so the glyph fills the
     box predictably regardless of inherited font-size. */
  .cb-ql-glyph > .px-icon {
    width: 16px;
    height: 16px;
  }
  .cb-ql-broken {
    width: 12px;
    height: 12px;
    border: 1px dashed rgb(var(--c-fg) / 0.45);
  }
}

@media (max-width: 640px) {
  cb-taskbar .cb-quick-launch { max-width: 84px; }
}

/* Mobile: quick-launch is hidden from the taskbar (no room) and instead
   gets hosted at the top of the open Start menu — see start-menu.js. */
html.mobile cb-taskbar .cb-quick-launch { display: none; }
html.mobile .cb-quick-launch.in-start-menu {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding: 14px 16px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.25);
  background: rgb(var(--c-accent) / 0.04);
}
html.mobile .cb-quick-launch.in-start-menu cb-quick-launch-icon {
  width: 24px;
  height: 24px;
}
/* Match the glyph + px-icon to the host so the icon fills the tap target
   instead of swimming in a comparatively empty 56px box. */
html.mobile .cb-quick-launch.in-start-menu .cb-ql-glyph,
html.mobile .cb-quick-launch.in-start-menu .cb-ql-glyph > .px-icon {
  width: 100%;
  height: 100%;
}
`;

injectGlobalCss(CHROME_CSS);

// ── Custom-element registrations ─────────────────────────────────────
// The element CLASSES below register the eight tag names so the browser
// upgrades anything `document.createElement('cb-…')` produces — both
// the widget factories below AND any imperative consumer (legacy or
// otherwise) get a populated element either way. The connectedCallback
// stamping is unchanged from the former js/components/cb-taskbar.js
// file; only the home moved.

// Marker class for tags that exist purely so CSS tag-selectors match.
class Inert extends HTMLElement {}
if (!customElements.get("cb-taskbar")) {
  customElements.define("cb-taskbar", class extends Inert {});
}
// cb-tray starts in the .is-empty state — collapsed strip with no
// border or padding. The first icon registered via tray.add removes
// the class and the container expands open. `.bootstrapping` suppresses
// transitions during initial boot (tray.flushPending clears it once
// the synchronous registrations have painted).
if (!customElements.get("cb-tray")) {
  customElements.define(
    "cb-tray",
    class extends HTMLElement {
      connectedCallback() {
        this.classList.add("is-empty");
        this.classList.add("bootstrapping");
      }
    },
  );
}

class CbStartButton extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    // Apple command symbol — sourced from img/icons/hackernoon/solid/
    // command-solid.svg. Painted as a mask so it tints with currentColor
    // like every other icon.
    const inner = document.createElement("span");
    inner.classList.add("cb-start-label");
    applyIconMaskStyle(inner, "command");
    this.appendChild(inner);
    this.setAttribute("aria-label", "Start menu");
    this.dataset.tooltip = "Start menu";
    // Click handler is wired in the consumer (taskbar/index.js).
  }
}
if (!customElements.get("cb-start-button")) {
  customElements.define("cb-start-button", CbStartButton);
}

// Show Desktop — Win-style toggle that minimizes every visible window
// (snapshotting them) and restores the same set on next click. Click
// behavior wired in taskbar/show-desktop.js.
class CbShowDesktop extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    const inner = document.createElement("span");
    inner.classList.add("cb-show-desktop-glyph");
    applyIconMaskStyle(inner, "grid-2x2");
    this.appendChild(inner);
    this.setAttribute("aria-label", "Show desktop");
    this.dataset.tooltip = "Show desktop";
  }
}
if (!customElements.get("cb-show-desktop")) {
  customElements.define("cb-show-desktop", CbShowDesktop);
}

// Pinned-app icon in the Quick Launch strip (lives between the start
// button and the task buttons). Glyph-only (no label) like a tray icon;
// click handler + tooltip wired in taskbar/quick-launch.js.
class CbQuickLaunchIcon extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    const inner = document.createElement("span");
    inner.className = "cb-glyph cb-ql-glyph";
    this.appendChild(inner);
  }
}
if (!customElements.get("cb-quick-launch-icon")) {
  customElements.define("cb-quick-launch-icon", CbQuickLaunchIcon);
}

class CbTaskButton extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    const glyph = document.createElement("span");
    glyph.className = "cb-task-glyph";
    this.appendChild(glyph);
    const inner = document.createElement("span");
    inner.className = "cb-task-label";
    inner.textContent = this.getAttribute("label") || "";
    this.appendChild(inner);
  }
  setLabel(text) {
    const el = this.querySelector(".cb-task-label");
    if (el) el.textContent = text;
  }
  // Accepts any spec paintGlyph understands: a px-* class string,
  // a { base, overlay? } composed spec, a { img } blueprint raster, or
  // an { avatarImg } full-color raster (Buddies identicons). Null/empty
  // clears the slot — it still occupies its reserved width for layout
  // stability.
  setIcon(glyph) {
    const el = this.querySelector(".cb-task-glyph");
    if (!el) return;
    el.className = "cb-task-glyph";
    el.replaceChildren();
    // Reset any inline mask styles left by a previous string-glyph call so
    // a switch from "px-foo" → blueprint <img> or null clears cleanly.
    applyIconMaskStyle(el, null);
    if (!glyph) return;
    if (typeof glyph === "string") {
      applyIconMaskStyle(el, glyph);
      return;
    }
    paintGlyph(el, glyph);
  }
}
if (!customElements.get("cb-task-button")) {
  customElements.define("cb-task-button", CbTaskButton);
}

class CbTrayIcon extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    const inner = document.createElement("span");
    inner.className = "cb-tray-glyph";
    this.appendChild(inner);
    // Optional pulsing attention dot, hidden until attribute set.
    const dot = document.createElement("span");
    dot.className = "cb-tray-dot";
    this.appendChild(dot);
    // Optional Winamp-style EQ bars overlay (bottom-right corner), shown
    // while [playing]. Three independently-animated vertical bars.
    const eq = document.createElement("span");
    eq.className = "cb-tray-eq";
    eq.appendChild(document.createElement("i"));
    eq.appendChild(document.createElement("i"));
    eq.appendChild(document.createElement("i"));
    this.appendChild(eq);
  }
}
if (!customElements.get("cb-tray-icon")) {
  customElements.define("cb-tray-icon", CbTrayIcon);
}

class CbClock extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    this._time = document.createElement("span");
    this._time.className = "cb-clock-time";
    this._date = document.createElement("span");
    this._date.className = "cb-clock-date";
    this.appendChild(this._time);
    this.appendChild(this._date);
  }
  setTime(t) {
    if (this._time) this._time.textContent = t;
  }
  setDate(d) {
    if (this._date) this._date.textContent = d;
  }
}
if (!customElements.get("cb-clock")) {
  customElements.define("cb-clock", CbClock);
}

// ── Widget factory helpers ───────────────────────────────────────────
// Each helper builds and returns a populated host element. Consumers
// who prefer the raw `document.createElement` style still get the same
// behavior because the custom-element classes above stamp themselves
// on connect — these factories are just sugar that pre-fills attributes
// and event listeners so the call sites read declaratively.

/**
 * Outer taskbar host. Pass children to append via the second argument.
 * @param {{ ref?: (el: HTMLElement) => void } | undefined} [props]
 * @param {...Node} children
 */
export function Taskbar(props, ...children) {
  const el = document.createElement("cb-taskbar");
  for (const c of children) if (c) el.appendChild(c);
  props?.ref?.(/** @type {HTMLElement} */ (el));
  return el;
}

/**
 * Inert tray container. Inserts in `.is-empty` + `.bootstrapping` state
 * on connect (see the element class above).
 * @param {{ ref?: (el: HTMLElement) => void } | undefined} [props]
 */
export function Tray(props) {
  const el = document.createElement("cb-tray");
  props?.ref?.(/** @type {HTMLElement} */ (el));
  return el;
}

/**
 * Tray-icon helper. `icon` is anything paintGlyph understands (string
 * px-class, {base,overlay}, {img}, {avatarImg}). `label` becomes the
 * tooltip + aria-label. `attention`/`playing` toggle the matching
 * attribute. `onClick` / `onContextMenu` are wired idempotently.
 *
 * Consumers that need finer-grained imperative control (the existing
 * `js/taskbar/tray.js` module does its own glyph swapping) can ignore
 * the props and use the host directly — this helper is sugar for
 * one-off registrations.
 *
 * @param {{
 *   id?: string,
 *   icon?: any,
 *   label?: string,
 *   attention?: boolean,
 *   playing?: boolean,
 *   onClick?: (e: Event) => void,
 *   onContextMenu?: (e: Event) => void,
 *   ref?: (el: HTMLElement) => void,
 * } | undefined} [props]
 */
export function TrayIcon(props) {
  const el = /** @type {HTMLElement} */ (document.createElement("cb-tray-icon"));
  if (props?.id) el.dataset.id = props.id;
  if (props?.label) {
    el.dataset.tooltip = props.label;
    el.setAttribute("aria-label", props.label);
  }
  if (props?.attention) el.setAttribute("attention", "");
  if (props?.playing) el.setAttribute("playing", "");
  if (props?.icon) {
    // Defer to a microtask so callers can insertBefore first — the
    // connectedCallback stamps the inner `.cb-tray-glyph` synchronously
    // on insertion, so the paint will find it on the next tick.
    queueMicrotask(() => {
      const glyph = el.querySelector(".cb-tray-glyph");
      if (!glyph) return;
      if (typeof props.icon === "string") {
        glyph.className = "cb-tray-glyph";
        applyIconMaskStyle(/** @type {HTMLElement} */ (glyph), props.icon);
      } else if (props.icon instanceof Node) {
        glyph.className = "cb-tray-glyph";
        glyph.replaceChildren(props.icon);
      } else {
        paintGlyph(/** @type {HTMLElement} */ (glyph), props.icon);
      }
    });
  }
  if (props?.onClick) {
    const handler = props.onClick;
    el.addEventListener("click", (e) => {
      e.preventDefault();
      handler(e);
    });
  }
  if (props?.onContextMenu) {
    const handler = props.onContextMenu;
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      handler(e);
    });
  }
  props?.ref?.(el);
  return el;
}

/**
 * Task button (one per open window). `target` becomes the `data-target`
 * stable id the FLIP morph in window-actions.js targets.
 *
 * @param {{
 *   target?: string,
 *   label?: string,
 *   icon?: any,
 *   tooltip?: string,
 *   onClick?: (e: Event) => void,
 *   onContextMenu?: (e: Event) => void,
 *   ref?: (el: HTMLElement) => void,
 * } | undefined} [props]
 */
export function TaskButton(props) {
  const el = /** @type {HTMLElement & { setLabel?: (s: string) => void, setIcon?: (g: any) => void }} */ (
    document.createElement("cb-task-button")
  );
  if (props?.target) el.dataset.target = props.target;
  if (props?.label) {
    el.setAttribute("label", props.label);
    el.setAttribute("data-tooltip", props.tooltip || props.label);
  } else if (props?.tooltip) {
    el.setAttribute("data-tooltip", props.tooltip);
  }
  if (props?.onClick) el.addEventListener("click", props.onClick);
  if (props?.onContextMenu) el.addEventListener("contextmenu", props.onContextMenu);
  if (props?.icon !== undefined) {
    // setIcon reads the inner span the connectedCallback stamps — defer
    // so it runs after insertion-time stamping.
    queueMicrotask(() => el.setIcon?.(props.icon));
  }
  props?.ref?.(el);
  return el;
}

/**
 * Start menu button.
 * @param {{ onClick?: (e: Event) => void, ref?: (el: HTMLElement) => void } | undefined} [props]
 */
export function StartButton(props) {
  const el = /** @type {HTMLElement} */ (document.createElement("cb-start-button"));
  if (props?.onClick) el.addEventListener("click", props.onClick);
  props?.ref?.(el);
  return el;
}

/**
 * Show Desktop button.
 * @param {{ onClick?: (e: Event) => void, ref?: (el: HTMLElement) => void } | undefined} [props]
 */
export function ShowDesktopButton(props) {
  const el = /** @type {HTMLElement} */ (document.createElement("cb-show-desktop"));
  if (props?.onClick) el.addEventListener("click", props.onClick);
  props?.ref?.(el);
  return el;
}

/**
 * Quick Launch pin icon. `pinPath` becomes the `data-pin-path` attribute
 * used by the quick-launch consumer to round-trip back to the VFS pin.
 *
 * @param {{
 *   pinPath?: string,
 *   tooltip?: string,
 *   onClick?: (e: Event) => void,
 *   onContextMenu?: (e: Event) => void,
 *   ref?: (el: HTMLElement) => void,
 * } | undefined} [props]
 */
export function QuickLaunchIcon(props) {
  const el = /** @type {HTMLElement} */ (document.createElement("cb-quick-launch-icon"));
  if (props?.pinPath) el.dataset.pinPath = props.pinPath;
  if (props?.tooltip) el.dataset.tooltip = props.tooltip;
  if (props?.onClick) el.addEventListener("click", props.onClick);
  if (props?.onContextMenu) el.addEventListener("contextmenu", props.onContextMenu);
  props?.ref?.(el);
  return el;
}

/**
 * Clock host. Exposes `setTime(s)` / `setDate(s)` on the returned
 * element so the consumer's tick loop can update text without DOM
 * surgery.
 *
 * @param {{ onClick?: (e: Event) => void, ref?: (el: HTMLElement) => void } | undefined} [props]
 */
export function Clock(props) {
  const el = /** @type {HTMLElement} */ (document.createElement("cb-clock"));
  if (props?.onClick) el.addEventListener("click", props.onClick);
  props?.ref?.(el);
  return el;
}
