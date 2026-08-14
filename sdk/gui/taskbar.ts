// sdk/gui/taskbar.ts — toolkit-tier adopted sheets for the taskbar + start
// menu chrome.
//
// Shell-migration epic #420, taskbar phase T2 (this file's original content
// — see the parity ledger below) + phase T3 (adds the start-menu sheet in
// this same file). T1 already retired the start-menu ELEMENT to a plain
// `document.createElement("yore-start-menu")` (js/taskbar/start-menu.js, no
// registered custom-element class); T3 finishes the move by relocating its
// CSS the same way T2 relocated the taskbar's — verbatim into a toolkit-tier
// CONSTRUCTED CSSStyleSheet, adopted onto `document` exactly once, so both
// live next to the rest of the shell-migration surface (sdk/gui/
// window-surface.ts, sdk/gui/surface.ts) instead of a real <link>/@import.
//
// ── Why two separate sheets/exports, not one merged sheet (T3 design note) ──
// `adoptTaskbarStyles()` and `adoptStartMenuStyles()` are kept as two
// independently-idempotent exports (own CSSStyleSheet + own once-guard each)
// rather than folding the start-menu CSS into TASKBAR_CSS. The taskbar bar
// and the start menu are adopted from two different call sites
// (initTaskbar() vs. initStartMenu(), both in js/taskbar/index.js — see
// "Idempotent, once-only adoption" below) and are conceptually separate
// floaters (the bar is always-mounted chrome; the menu is a transient
// body-mounted popup) — keeping them as separate sheets keeps the ledger
// below honest about which source file went where, and keeps either sheet
// droppable/replaceable independently in a future phase without touching
// the other. Nothing about the CASCADE requires them to be one sheet: see
// the adoption-order note in the start-menu section below.
//
// ── Why verbatim relocation, not inlining onto the toolkit's fluent
//    widgets (the usual sdk/gui/toolkit.ts pattern) ──
// The taskbar sheet is ~78% state-keyed / media-keyed / pseudo-keyed rules
// (`.entering`/`.leaving`/`.dragging`/`.drop-before`/`[playing]`/
// `[attention]`/`html.mobile …`/`html[data-taskbar-edge=…]`/
// `@media (max-width: 640px)`/`@media (prefers-reduced-motion)`/
// `@keyframes`) that the plain-element factories in js/taskbar/elements.js
// toggle via className, not fluent style calls — there's no widget-class
// call site to attach an inline default to. Inlining the remaining ~22%
// would force the JS toggles to fight inline styles with `!important`
// everywhere a class-keyed rule needs to win over a base inline style —
// rejected as strictly worse than what it replaces. So this is a pure
// relocation: same selectors, same cascade shape, different DELIVERY
// mechanism (constructed sheet vs. real stylesheet), matching the
// `js/base-sheet.js` precedent (base.css/icons.css moved the same way).
//
// ── Parity ledger — source file → destination ──
//   css/yore-taskbar.css       → TASKBAR_CSS below (verbatim, minus the
//                              .yore-tooltip block — see next bullet)
//   css/yore-quick-launch.css  → TASKBAR_CSS below (verbatim, incl. its
//                              `@scope (yore-taskbar)` block — kept as-is;
//                              it used to resolve a `.yore-ql-glyph` collision
//                              with css/yore-quick-look.css (Quick Look, a
//                              different feature that happened to share the
//                              "ql" abbreviation) by @scope proximity, not
//                              sheet order. That source retired — Quick
//                              Look's toolkit rebuild (shell-migration epic
//                              #420, picker-family PR-A7) sets its glyph
//                              size vars inline instead of via a css/ class
//                              rule — so the collision is moot, but the
//                              @scope wrapper stays: it's still the correct
//                              way to scope Quick Launch's OWN chrome.
//   .yore-tooltip / .yore-tooltip.open / .yore-tooltip.measuring
//                            → js/tooltip.js's own adopted micro-sheet
//                              (installTooltipManager() below all still
//                              lives in that module) — the tooltip is a
//                              desktop-wide floater OWNED by tooltip.js,
//                              not the taskbar; it just used to ride the
//                              taskbar's global sheet because that was the
//                              only global sheet handy. installTooltipManager
//                              runs unconditionally at js/tooltip.js module
//                              load (before any window/tooltip can open), so
//                              the tooltip sheet is guaranteed adopted before
//                              first hover — same ordering guarantee this
//                              module provides for the taskbar bar itself.
//   css/yore-start-menu.css (T3) → START_MENU_CSS below (verbatim, all 303
//                              lines — the .yore-start-label specificity
//                              override kept exactly as-is; see the
//                              "start-menu / taskbar collision" note further
//                              down instead of re-litigating it here)
//
// ── Populated-by tenants (unchanged — this is just where their CSS lives
//    now) ──
//   .yore-desktop-buzz / .yore-buzz*     — js/virtual-desktops.js
//   .yore-task-preview*                — js/taskbar/task-preview.js
//   .yore-volume-*                     — js/taskbar/volume.js
//   .yore-switcher-*                   — js/taskbar/task-buttons.js
//
// ── @keyframes stay top-level ──
// yore-task-attention / yore-tray-pulse / yore-network-activity / yore-progress-march
// (the last lives in base-sheet.js, unrelated) are looked up by NAME across
// the whole document, never scoped — CLAUDE.md's CSS-conventions rule. They
// stay unscoped/unwrapped exactly as in the source files.
//
// ── Cascade-origin note ──
// Adopted stylesheets sort AFTER every real <link>/@import sheet at equal
// specificity (constructed-sheet ordering rule). The audited same-specificity
// ties were confirmed unaffected by this flip:
//   - `.yore-ql-glyph` — used to be resolved by `@scope` proximity, not
//     document order, against css/yore-quick-look.css's now-retired bare
//     rule (see the parity-ledger bullet above); moot today, but harmless.
//   - `.yore-start-label` — the START_MENU_CSS override
//     (`.yore-start-item .yore-start-label`) sits at higher specificity (0,2,0)
//     than TASKBAR_CSS's bare `.yore-start-label` (0,1,0), so the start-menu
//     rule keeps winning regardless of which of the two ADOPTED sheets was
//     pushed onto `document.adoptedStyleSheets` first (specificity settles
//     the tie before source order is ever consulted — verified in
//     Verification below by computed-style on both the start BUTTON label
//     and a start-menu ITEM label; this is also why both sheets stayed
//     separate exports rather than one merged sheet with a hand-ordered
//     concatenation — the winner doesn't depend on which export runs
//     first). `adoptTaskbarStyles()` happens to run before
//     `adoptStartMenuStyles()` in practice (initTaskbar() calls
//     initStartMenu() near its end — see js/taskbar/index.js), but that
//     ordering is incidental, not load-bearing.
//
// ── Idempotent, once-only adoption ──
// adoptTaskbarStyles() is called from the very first statement of
// initTaskbar() (js/taskbar/index.js), via a DYNAMIC import — not a static
// top-level import of this file, and not eagerly at js/taskbar/index.js
// module eval. Reason: js/taskbar/index.js is itself statically imported at
// the very top of main.js's boot graph, which runs BEFORE main.js awaits
// `swControlled` — the page isn't guaranteed to be service-worker-controlled
// yet, and an uncontrolled `.ts` fetch fails outright (dev-server/gh-pages
// can't reliably serve `.ts` as a JS module MIME type without sw.js's
// transpile intercept — see main.js's `swControlled` comment). A static
// import here would reintroduce exactly that first-boot race. initTaskbar()
// itself only runs from startSession(), which main.js gates on `await
// swControlled`, so the dynamic import is safe there — and since it's the
// first line of the first function that builds the bar's children, it's
// still effectively as early as possible (js/app-mount.js's doMountWindow
// has the identical dynamic-import dodge for sdk/gui/window-surface.ts;
// mirror that comment if this one drifts).
//
// adoptStartMenuStyles() takes the IDENTICAL dodge from the first statement
// of initStartMenu() (js/taskbar/start-menu.js). start-menu.js is statically
// imported by js/taskbar/index.js (`import { initStartMenu } from
// "./start-menu.js"`), which is itself in main.js's pre-`swControlled`
// static graph — so start-menu.js sits in exactly the same "can't safely
// static-import a .ts file" position taskbar/index.js does, and needs the
// same dynamic-import-then-call form. initStartMenu() is called once from
// initTaskbar() (near the end, after the bar's own children are stamped —
// see js/taskbar/index.js), so by the time a user can actually open the
// start menu (a later user gesture) both sheets are long since adopted;
// the two `import(...).then(...)` calls are fire-and-forget, not awaited,
// so their relative completion order isn't guaranteed synchronously, but
// nothing depends on it (see the cascade-origin note above).

let adopted = false;

const TASKBAR_CSS = `
/* Bottom taskbar — Win95 layout in the existing CRT aesthetic.
   Start button left, task buttons center, system tray + clock right.
   Same scanline + accent-border treatment as the rest of the chrome
   (no gray bevels). */

yore-taskbar {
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
    /* Scanline texture — same trick as the window titlebar's accent stripe
       (sdk/gui/window-surface.ts's FRAME_CSS). */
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
body.saver-active yore-taskbar {
    display: none;
}

/* Only .yore-tasks (the window list) may shrink under width pressure.
   The start button, show-desktop, tray, and clock keep their natural
   size — they're fixed UI affordances, not space-flexible. */
yore-start-button,
yore-show-desktop,
yore-tray,
yore-clock,
.yore-tray-toggle {
    flex-shrink: 0;
}

yore-start-button {
    display: inline-flex;
    align-items: center;
    padding: 0 28px;
    cursor: var(--cursor-pointer);
    /* Lift bg-window's lightness without mixing in white — mixing with
     white desaturated the dark-mode navy into gray. Relative color
     syntax keeps chroma + hue, only bumps L. In dark mode we also
     bump chroma so the lifted color reads as a saturated navy
     instead of gray (bg-window's chroma is near zero). A flat accent
     wash is layered on top so the button's resting state visibly
     participates in an accent-color change — before this, only the
     1px border and the small glyph tinted, which read as "doesn't
     respond to theme" next to a titlebar or active task button going
     fully accent-colored (task buttons already tint on press below). */
    background:
        linear-gradient(rgb(var(--c-accent) / 0.07), rgb(var(--c-accent) / 0.07)),
        oklch(from var(--bg-window) calc(l + 0.12) c h);
    border-right: 1px solid rgb(var(--c-accent) / 0.35);
}
@media (prefers-color-scheme: dark) {
    yore-start-button {
        background:
            linear-gradient(rgb(var(--c-accent) / 0.1), rgb(var(--c-accent) / 0.1)),
            oklch(from var(--bg-window) calc(l + 0.12) calc(c + 0.06) h);
    }
}
yore-start-button:hover {
    background: rgb(var(--c-accent) / 0.12);
}
yore-start-button:active,
yore-start-button.open {
    background: rgb(var(--c-accent) / 0.18);
}
.yore-start-label {
    color: rgb(var(--c-fg) / 0.85);
    width: 16px;
    height: 16px;
}

yore-show-desktop {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0 8px;
    cursor: var(--cursor-pointer);
    border-left: 1px solid rgb(var(--c-accent) / 0.35);
    color: rgb(var(--c-fg) / 0.85);
}
yore-show-desktop:hover {
    background: rgb(var(--c-accent) / 0.08);
}
yore-show-desktop:active {
    background: rgb(var(--c-accent) / 0.18);
}
.yore-show-desktop-glyph {
    width: 16px;
    height: 16px;
}

.yore-tasks {
    display: flex;
    align-items: stretch;
    flex: 1 1 auto;
    min-width: 0; /* allow children to shrink with ellipsis */
    gap: 2px;
    padding: 2px;
    overflow: hidden;
}

yore-task-button {
    display: inline-flex;
    align-items: center;
    /* flex-basis 0 (not auto) forces every button to the SAME width,
     Win95-style — space is divided evenly among all buttons rather than
     each claiming its own content width first. Shrinks aggressively
     (min-width:0) so a crowded taskbar squeezes the buttons down rather
     than clipping the trailing ones — the label ellipsifies first, and
     at the extreme only the glyph survives. */
    flex: 1 1 0;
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
yore-task-button.entering,
yore-task-button.leaving {
    max-width: 0;
    min-width: 0;
    opacity: 0;
    padding-left: 0;
    padding-right: 0;
    border-width: 0;
}
yore-task-button .yore-task-glyph {
    width: 14px;
    height: 14px;
    margin-right: 6px;
    flex: 0 0 auto;
    color: rgb(var(--c-accent) / 0.95);
}
yore-task-button .yore-task-label {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1 1 auto;
    min-width: 0;
    text-transform: uppercase;
}
yore-task-button:hover {
    background-color: rgb(var(--c-accent) / 0.08);
}
yore-task-button.pressed {
    background-color: rgb(var(--c-accent) / 0.18);
    border-color: rgb(var(--c-accent) / 0.6);
}
yore-task-button.min {
    opacity: 0.7;
}
/* Drag-reorder: source item dims while in flight; the hovered target
   shows an accent-colored bar on the side the drop will land. Shared by
   the task-button strip and the Quick Launch strip (js/taskbar/
   drag-reorder.js). */
yore-task-button.dragging {
    opacity: 0.4;
}
yore-task-button.drop-before,
yore-quick-launch-icon.drop-before {
    box-shadow: inset 2px 0 0 0 rgb(var(--c-accent) / 0.95);
}
yore-task-button.drop-after,
yore-quick-launch-icon.drop-after {
    box-shadow: inset -2px 0 0 0 rgb(var(--c-accent) / 0.95);
}
/* Attention: a window requesting attention (e.g. Buddies IM with a new
   message arriving while not focused). Pulses the button's background +
   border in the accent color so it reads as "needs attention" without
   stealing focus. Cleared when the window is activated. */
yore-task-button.attention {
    animation: yore-task-attention 1.4s ease-in-out infinite;
    border-color: rgb(var(--c-accent) / 0.85);
}
@keyframes yore-task-attention {
    0%,
    100% {
        background-color: rgb(var(--c-accent) / 0.1);
    }
    50% {
        background-color: rgb(var(--c-accent) / 0.4);
    }
}

yore-tray {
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
yore-tray.is-empty {
    padding-left: 0;
    padding-right: 0;
    border-left-width: 0;
    opacity: 0;
}
/* Suppress transitions during initial boot so the tray + the icons
   that register synchronously at startup land in their final state
   without animating. Cleared after flushPending paints the first frame. */
yore-tray.bootstrapping,
yore-tray.bootstrapping * {
    transition: none !important;
}

yore-tray-icon {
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
yore-tray-icon:hover {
    color: rgb(var(--c-accent) / 0.95);
}
yore-tray-icon.entering,
yore-tray-icon.leaving {
    width: 0;
    opacity: 0;
    margin-right: -4px;
}
.yore-tray-glyph {
    display: inline-block;
    width: 16px;
    height: 16px;
}
.yore-tray-glyph.px-icon {
    /* Already sized by .px-icon (1em); override to 16px for the tray. */
    width: 16px;
    height: 16px;
}
.yore-tray-dot {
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
yore-tray-icon[attention] .yore-tray-dot {
    opacity: 1;
    animation: yore-tray-pulse 1.4s ease-in-out infinite;
}
@keyframes yore-tray-pulse {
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
.yore-tray-eq {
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
yore-tray-icon[playing] .yore-tray-glyph {
    opacity: 0;
}
yore-tray-icon[playing] .yore-tray-eq {
    opacity: 1;
}
.yore-tray-glyph {
    transition: opacity 120ms ease-out;
}
.yore-tray-eq i {
    width: 4px;
    height: 100%;
    background: rgb(var(--c-accent) / 0.95);
    transform-origin: bottom;
    /* --eq-N is updated each rAF tick from the FFT analyser by Amp.
     Clamp visible range so even silence shows a stub instead of vanishing. */
    transform: scaleY(0.15);
}
yore-tray-icon[playing] .yore-tray-eq i:nth-child(1) {
    transform: scaleY(calc(var(--eq-1, 0.2) * 0.85 + 0.15));
}
yore-tray-icon[playing] .yore-tray-eq i:nth-child(2) {
    transform: scaleY(calc(var(--eq-2, 0.2) * 0.85 + 0.15));
}
yore-tray-icon[playing] .yore-tray-eq i:nth-child(3) {
    transform: scaleY(calc(var(--eq-3, 0.2) * 0.85 + 0.15));
}
@media (prefers-reduced-motion: reduce) {
    yore-tray-icon[playing] .yore-tray-eq i {
        transform: scaleY(0.6);
    }
}

/* Network modem tray glyph — XP-style TX/RX activity flash: a brief
   brightness pop so traffic is visible in the tray. js/taskbar/tray.js
   re-adds \`.is-active\` per burst to restart the animation. Lives here (the
   global taskbar sheet) rather than the Network modal's shadow sheet, since
   the tray icon is light-DOM chrome the modal sheet can't reach. */
@keyframes yore-network-activity {
    0%   { filter: brightness(1.8); }
    100% { filter: brightness(1); }
}
yore-tray-icon[data-id="network"] .yore-tray-glyph.is-active {
    animation: yore-network-activity 220ms ease-out;
}

yore-clock {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px;
    border-left: 1px solid rgb(var(--c-accent) / 0.35);
    color: rgb(var(--c-fg) / 0.85);
    white-space: nowrap;
}
.yore-clock-time,
.yore-clock-date {
    white-space: nowrap;
}
.yore-clock-time {
    font-weight: 500;
}
.yore-clock-date {
    color: rgb(var(--c-fg) / 0.55);
}

/* Mobile shrinks: hide date and tray labels under 640px. */
@media (max-width: 640px) {
    .yore-clock-date {
        display: none;
    }
    yore-task-button {
        min-width: 50px;
        max-width: 100px;
        padding: 0 4px;
    }
}

/* Volume flyout — popped above the volume tray icon on click. CRT
   chrome to match the dialog / start-menu vocabulary. Vertical custom
   slider widget: track + fill-from-bottom + thumb on the value line. */
.yore-volume-flyout {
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
.yore-volume-flyout.open {
    transform: scale(1);
    opacity: 1;
}
.yore-volume-flyout.closing {
    transform: scale(0.5);
    opacity: 0;
}
.yore-volume-track {
    position: relative;
    width: 12px;
    height: 120px;
    background: rgb(var(--c-accent) / 0.06);
    border: 1px solid rgb(var(--c-accent) / 0.55);
    cursor: var(--cursor-pointer);
    touch-action: none;
}
.yore-volume-fill {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: var(--volume, 0%);
    background: rgb(var(--c-accent) / 0.45);
    pointer-events: none;
}
.yore-volume-thumb {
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

html.mobile yore-taskbar {
    top: 0;
    bottom: auto;
    height: calc(40px + env(safe-area-inset-top));
    padding-top: env(safe-area-inset-top);
    border-top: 0;
    border-bottom: 1px solid rgb(var(--c-accent) / 0.55);
    font-size: 18px;
}
html.mobile yore-start-button {
    padding: 0 14px;
}
html.mobile .yore-start-label,
html.mobile .yore-show-desktop-glyph {
    width: 22px;
    height: 22px;
}
/* DEAD RULE, removed (shell-migration epic #420, taskbar phase T2 commit 2):
   this block used to ALSO list \`.yore-tray-glyph, .yore-tray-glyph.px-icon\` at
   22px, and a sibling \`html.mobile yore-tray-icon { width/height: 28px }\`
   rule sat here too. Both were dead weight — every \`.yore-tray-glyph\` in the
   DOM is always inside \`yore-tray yore-tray-icon\` (js/taskbar/tray.js appends
   every icon into the \`yore-tray\` container), and the more specific
   \`html.mobile yore-tray yore-tray-icon { 32px }\` /
   \`html.mobile yore-tray yore-tray-icon .yore-tray-glyph[.px-icon] { 22px }\` rules
   below (specificity (0,2,3) vs this block's (0,2,1) for the glyph, and a
   plain \`html.mobile yore-tray-icon\` (0,1,1) vs \`html.mobile yore-tray
   yore-tray-icon\` (0,1,2) for the icon box) always won for every real tray
   icon. Verified via getComputedStyle before/after removal on both this
   sheet's classic pre-move source (css/yore-taskbar.css) and this file: a
   live tray icon computes to 32×32 (icon) / 22×22 (glyph) either way —
   removing the dead declarations changes nothing painted. \`.yore-start-label\`
   and \`.yore-show-desktop-glyph\` (not matched by the more specific tray rule)
   stay in the surviving block above. */
/* Stack time over date on mobile so both fit in the taller bar. */
html.mobile yore-clock {
    flex-direction: column;
    align-items: flex-end;
    justify-content: center;
    gap: 0;
    padding: 0 12px;
    line-height: 1.05;
}
html.mobile .yore-clock-time {
    font-size: 16px;
}
html.mobile .yore-clock-date {
    font-size: 11px;
    display: inline;
}
/* The chevron toggle is desktop-hidden by default; on mobile we now
   render the tray inline next to the clock instead of behind a popover,
   so the toggle stays hidden on mobile too. */
.yore-tray-toggle {
    display: none;
}
/* Inline tray on mobile — same layout as desktop, sized up for touch. */
html.mobile yore-tray yore-tray-icon {
    width: 32px;
    height: 32px;
}
html.mobile yore-tray yore-tray-icon .yore-tray-glyph,
html.mobile yore-tray yore-tray-icon .yore-tray-glyph.px-icon {
    width: 22px;
    height: 22px;
}
/* Show-desktop button is hidden on mobile — surfaced as a row inside
   the switcher drawer instead. */
html.mobile yore-show-desktop { display: none; }

/* Switcher button — fills the .yore-tasks slot, shows the active window
   icon + title. Pressed state mirrors drawer open. */
html.mobile yore-task-button.switcher {
    min-width: 0;
    max-width: none;
    flex: 1 1 auto;
    height: 100%;
    padding: 0 0 0 12px;
    border: 0;
    background: transparent;
    gap: 6px;
}
html.mobile yore-task-button.switcher.empty {
    display: none;
}
/* \`all-min\` = windows are open but all minimized. Keep the switcher
   tappable (so the drawer can restore them) but drop the close-X since
   there's no single window to act on, and collapse the icon slot so the
   label sits at the natural inset rather than next to an empty box. */
html.mobile yore-task-button.switcher.all-min .yore-switcher-close,
html.mobile yore-task-button.switcher.all-min .yore-task-glyph {
    display: none;
}
html.mobile yore-task-button.switcher.all-min .yore-task-label {
    color: rgb(var(--c-fg) / 0.6);
}
/* Close-active-window button embedded in the switcher tab. Tap to close
   whatever window the switcher label currently names — distinct from the
   drawer-row close (the latter is per-listed-window). */
html.mobile yore-task-button.switcher .yore-switcher-close {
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
html.mobile yore-task-button.switcher .yore-switcher-close::before,
html.mobile yore-task-button.switcher .yore-switcher-close::after {
    content: "";
    position: absolute;
    top: 50%;
    left: 50%;
    width: 12px;
    height: 1.5px;
    background: currentColor;
}
html.mobile yore-task-button.switcher .yore-switcher-close::before {
    transform: translate(-50%, -50%) rotate(45deg);
}
html.mobile yore-task-button.switcher .yore-switcher-close::after {
    transform: translate(-50%, -50%) rotate(-45deg);
}
html.mobile yore-task-button.switcher .yore-switcher-close:active {
    background: rgb(var(--c-accent) / 0.18);
}

/* Drawer — drops from under the bar, scanline + accent border to match
   the rest of the chrome. Rows ≥44px tall for touch. Desktop keeps the
   max-height-70vh drop; mobile breaks out to full screen (rule below). */
.yore-switcher-drawer {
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
.yore-switcher-drawer.open {
    display: block;
}
.yore-switcher-row {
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
.yore-switcher-row.leaving {
    opacity: 0;
    min-height: 0;
    padding-top: 0;
    padding-bottom: 0;
    border-bottom-width: 0;
}
.yore-switcher-row:last-child {
    border-bottom: 0;
}
.yore-switcher-row.active {
    background: rgb(var(--c-accent) / 0.12);
}
.yore-switcher-row.min .yore-switcher-glyph,
.yore-switcher-row.min .yore-switcher-label {
    opacity: 0.55;
}
.yore-switcher-row:active {
    background: rgb(var(--c-accent) / 0.18);
}
.yore-switcher-glyph {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    color: rgb(var(--c-accent) / 0.95);
    flex: 0 0 auto;
}
.yore-switcher-glyph .px-icon {
    width: 18px;
    height: 18px;
}
.yore-switcher-label {
    flex: 1 1 auto;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: rgb(var(--c-fg) / 0.9);
}
/* Same diagonal-cross treatment as yore-close in the titlebar — drawn from
   pseudo-element bars rather than glyph text so it stays crisp + theme-
   aware. The button itself is the touch target; the bars are decorative. */
.yore-switcher-close {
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
.yore-switcher-close::before,
.yore-switcher-close::after {
    content: "";
    position: absolute;
    top: 50%;
    left: 50%;
    width: 14px;
    height: 1.5px;
    background: currentColor;
}
.yore-switcher-close::before {
    transform: translate(-50%, -50%) rotate(45deg);
}
.yore-switcher-close::after {
    transform: translate(-50%, -50%) rotate(-45deg);
}
.yore-switcher-close:active {
    background: rgb(var(--c-accent) / 0.18);
    color: rgb(var(--c-accent) / 0.95);
}
.yore-switcher-empty {
    padding: 18px 14px;
    text-align: center;
    color: rgb(var(--c-fg) / 0.55);
    font-style: italic;
}

/* Mobile: drawer fills the viewport below the taskbar — it's the
   primary navigation surface, so a 70vh drop felt half-committed. The
   taskbar is position:fixed at the top, so the drawer becomes
   position:fixed too and anchors to the bar's bottom edge. */
html.mobile .yore-switcher-drawer {
    position: fixed;
    top: calc(40px + env(safe-area-inset-top));
    left: 0;
    right: 0;
    bottom: 0;
    max-height: none;
    border-left-width: 0;
    border-right-width: 0;
}
html.mobile .yore-switcher-row {
    min-height: 56px;
    padding: 0 18px;
    font-size: 16px;
}

/* ── Taskbar docking — top / left / right edges (XP-style) ───────────
   The base yore-taskbar rule (top of file) is the BOTTOM dock. These
   variants reposition the fixed bar and, for vertical docks, flip the
   layout axis to a column. js/taskbar/edge.js stamps the edge onto
   <html data-taskbar-edge> (and persists it). Desktop only — mobile is
   pinned to the top via html.mobile rules above. */

/* Top dock — same horizontal layout, flipped border. */
html[data-taskbar-edge="top"]:not(.mobile) yore-taskbar {
    top: 0;
    bottom: auto;
    border-top: 0;
    border-bottom: 1px solid rgb(var(--c-accent) / 0.55);
}

/* Vertical docks — full-height column down one side. */
html[data-taskbar-edge="left"] yore-taskbar,
html[data-taskbar-edge="right"] yore-taskbar {
    flex-direction: column;
    top: 0;
    bottom: 0;
    height: auto;
    width: 132px;
}
html[data-taskbar-edge="left"] yore-taskbar {
    left: 0;
    right: auto;
    border-top: 0;
    border-right: 1px solid rgb(var(--c-accent) / 0.55);
}
html[data-taskbar-edge="right"] yore-taskbar {
    right: 0;
    left: auto;
    border-top: 0;
    border-left: 1px solid rgb(var(--c-accent) / 0.55);
}

/* Child layout for the vertical docks: stack everything, swap the
   between-section dividers from vertical borders to horizontal ones, and
   let the task list grow down the middle. */
html[data-taskbar-edge="left"] yore-start-button,
html[data-taskbar-edge="right"] yore-start-button {
    justify-content: center;
    padding: 8px 0;
    border-right: 0;
    border-bottom: 1px solid rgb(var(--c-accent) / 0.35);
}
html[data-taskbar-edge="left"] .yore-tasks,
html[data-taskbar-edge="right"] .yore-tasks {
    flex-direction: column;
    align-items: stretch;
}
html[data-taskbar-edge="left"] yore-task-button,
html[data-taskbar-edge="right"] yore-task-button {
    flex: 0 0 auto;
    max-width: none;
    min-height: 24px;
}
/* Reorder drop-indicator flips to top/bottom edges when stacked. */
html[data-taskbar-edge="left"] yore-task-button.drop-before,
html[data-taskbar-edge="right"] yore-task-button.drop-before,
html[data-taskbar-edge="left"] yore-quick-launch-icon.drop-before,
html[data-taskbar-edge="right"] yore-quick-launch-icon.drop-before {
    box-shadow: inset 0 2px 0 0 rgb(var(--c-accent) / 0.95);
}
html[data-taskbar-edge="left"] yore-task-button.drop-after,
html[data-taskbar-edge="right"] yore-task-button.drop-after,
html[data-taskbar-edge="left"] yore-quick-launch-icon.drop-after,
html[data-taskbar-edge="right"] yore-quick-launch-icon.drop-after {
    box-shadow: inset 0 -2px 0 0 rgb(var(--c-accent) / 0.95);
}
html[data-taskbar-edge="left"] yore-tray,
html[data-taskbar-edge="right"] yore-tray {
    flex-wrap: wrap;
    justify-content: center;
    padding: 6px;
    border-left: 0;
    border-top: 1px solid rgb(var(--c-accent) / 0.35);
}
html[data-taskbar-edge="left"] yore-clock,
html[data-taskbar-edge="right"] yore-clock {
    flex-direction: column;
    align-items: center;
    gap: 0;
    padding: 4px 0;
    border-left: 0;
    border-top: 1px solid rgb(var(--c-accent) / 0.35);
}
html[data-taskbar-edge="left"] .yore-clock-date,
html[data-taskbar-edge="right"] .yore-clock-date {
    display: inline;
}
html[data-taskbar-edge="left"] yore-show-desktop,
html[data-taskbar-edge="right"] yore-show-desktop {
    padding: 8px 0;
    border-left: 0;
    border-top: 1px solid rgb(var(--c-accent) / 0.35);
}

/* Grab cursor while a dock-drag is in flight. */
.yore-taskbar-dragging,
.yore-taskbar-dragging yore-taskbar {
    cursor: var(--cursor-grabbing);
}

/* Taskbar hover preview (js/taskbar/task-preview.js) — a live thumbnail of
   the window, rasterized via html-in-canvas, floating above its task button.
   Body-mounted floater, so it lives in this global sheet. */
.yore-task-preview {
    position: fixed;
    z-index: 100000;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    background: var(--bg-window);
    border: 1px solid rgb(var(--c-fg) / 0.25);
    box-shadow: 0 6px 22px rgb(0 0 0 / 0.28);
    pointer-events: none;
    opacity: 0;
    transform: translateY(4px);
    transition:
        opacity 0.12s ease,
        transform 0.12s ease;
}
.yore-task-preview.visible {
    opacity: 1;
    transform: translateY(0);
}
.yore-task-preview-title {
    font-size: 13px;
    line-height: 1.1;
    color: rgb(var(--c-fg) / 0.85);
    max-width: 240px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.yore-task-preview-thumb {
    display: block;
    border: 1px solid rgb(var(--c-fg) / 0.15);
    background: var(--bg-window);
}

/* Virtual-desktop buzz (js/virtual-desktops.js) — its own taskbar group next
   to Show Desktop, a 2×2 grid of cells with the current desktop highlighted.
   The border-left is its left divider; Show Desktop's own border-left forms the
   divider on its right, so the buzz reads as a self-contained group. */
.yore-desktop-buzz {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0 9px;
    height: 100%;
    border-left: 1px solid rgb(var(--c-accent) / 0.35);
}
.yore-buzz {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 2px;
    width: 16px;
    height: 16px;
}
.yore-buzz-cell {
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 1px;
    background: rgb(var(--c-fg) / 0.25);
    cursor: var(--cursor-pointer);
}
.yore-buzz-cell:hover {
    background: rgb(var(--c-fg) / 0.45);
}
.yore-buzz-cell.is-active {
    background: rgb(var(--c-accent) / 0.95);
}
.yore-buzz-cell.is-active:hover {
    background: rgb(var(--c-accent) / 1);
}
html.mobile .yore-desktop-buzz {
    display: none;
}
/* Vertical docks: the divider flips to a top border (matches Show Desktop). */
html[data-taskbar-edge="left"] .yore-desktop-buzz,
html[data-taskbar-edge="right"] .yore-desktop-buzz {
    border-left: 0;
    border-top: 1px solid rgb(var(--c-accent) / 0.35);
    padding: 9px 0;
}

/* ───────────────────────────────────────────────────────────────────
   From css/yore-quick-launch.css (Win98-style pinned-app strip). */

/* Quick Launch — Win98-style pinned-app strip between the start
   button and the task buttons. CRT aesthetic matching the rest of the
   taskbar (no gray bevels). Owned by js/taskbar/quick-launch.js.
   Sized to match <yore-tray-icon> so both icon strips share the same
   visual weight inside the 28px bar. */

@scope (yore-taskbar) {
  .yore-quick-launch {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 0 6px;
    border-right: 1px solid rgb(var(--c-accent) / 0.35);
    overflow: hidden;
    /* Hold the strip's intrinsic width — only .yore-tasks shrinks when the
       taskbar gets crowded. */
    flex-shrink: 0;
    transition:
      padding-left  180ms ease-out,
      padding-right 180ms ease-out,
      border-right-width 180ms ease-out,
      opacity 180ms ease-out;
  }
  .yore-quick-launch.is-empty {
    padding-left: 0;
    padding-right: 0;
    border-right-width: 0;
    opacity: 0;
  }
  .yore-quick-launch.bootstrapping,
  .yore-quick-launch.bootstrapping * {
    transition: none !important;
  }

  yore-quick-launch-icon {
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
       as yore-tray-icon. */
    transition: width 180ms ease-out, opacity 180ms ease-out, margin-right 180ms ease-out;
  }
  yore-quick-launch-icon:hover {
    color: rgb(var(--c-accent) / 0.95);
    background: rgb(var(--c-accent) / 0.08);
  }
  yore-quick-launch-icon.dragging { opacity: 0.4; }
  yore-quick-launch-icon.is-broken { opacity: 0.5; }
  /* Enter/leave: shrink to zero width + fade. Negative margin-right
     swallows the strip's \`gap\` so the surrounding icons close ranks
     smoothly instead of leaving a vestigial gap. */
  yore-quick-launch-icon.entering,
  yore-quick-launch-icon.leaving {
    width: 0;
    opacity: 0;
    margin-right: -2px;
  }

  .yore-ql-glyph {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    /* css/yore-quick-look.css used to own a bare \`.yore-ql-glyph { color:
       c-accent }\` rule (different feature, same "ql" abbreviation — Quick
       Look, not Quick Launch) that leaked into the taskbar; that source is
       now retired (shell-migration epic #420, picker-family PR-A7), but
       forcing inherit is still correct on its own merits — the icon should
       pick up yore-quick-launch-icon's c-fg / 0.85, matching the start menu
       items. */
    color: inherit;
  }
  /* The .px-icon child paintGlyph stamps inside .yore-ql-glyph defaults to
     1em (= taskbar font-size, 15px). Force 16px so the glyph fills the
     box predictably regardless of inherited font-size. */
  .yore-ql-glyph > .px-icon {
    width: 16px;
    height: 16px;
  }
  .yore-ql-broken {
    width: 12px;
    height: 12px;
    border: 1px dashed rgb(var(--c-fg) / 0.45);
  }
}

@media (max-width: 640px) {
  yore-taskbar .yore-quick-launch { max-width: 84px; }
}

/* Mobile: quick-launch is hidden from the taskbar (no room) and instead
   gets hosted at the top of the open Start menu — see start-menu.js. */
html.mobile yore-taskbar .yore-quick-launch { display: none; }
html.mobile .yore-quick-launch.in-start-menu {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding: 14px 16px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.25);
  background: rgb(var(--c-accent) / 0.04);
}
html.mobile .yore-quick-launch.in-start-menu yore-quick-launch-icon {
  width: 24px;
  height: 24px;
}
/* Match the glyph + px-icon to the host so the icon fills the tap target
   instead of swimming in a comparatively empty 56px box. */
html.mobile .yore-quick-launch.in-start-menu .yore-ql-glyph,
html.mobile .yore-quick-launch.in-start-menu .yore-ql-glyph > .px-icon {
  width: 100%;
  height: 100%;
}
`;

/**
 * Adopts the taskbar (+ quick-launch) CSS onto `document.adoptedStyleSheets`.
 * Idempotent — safe to call from multiple import sites; only constructs and
 * pushes the sheet once.
 */
export function adoptTaskbarStyles(): void {
  if (adopted) return;
  adopted = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(TASKBAR_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

let startMenuAdopted = false;

const START_MENU_CSS = `
/* Start menu — anchored above the start button. Matches the CRT chrome
   aesthetic: VT323, accent borders, scanline texture, no Win95 bevels. */

yore-start-menu, .yore-start-menu {
  display: flex;
  flex-direction: row;
  position: fixed;
  z-index: var(--z-modal);
  min-width: 224px;
  max-width: 304px;
  max-height: 70vh;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.6);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  font-family: 'VT323', monospace;
  font-size: 15px;
  letter-spacing: 0.03em;
  color: rgb(var(--c-fg) / 0.9);
  /* Slide up from fully behind the taskbar — no fade. The taskbar's
     higher z-index covers the menu while it travels, so the menu
     visibly emerges from above the start button. */
  transform: translateY(100%);
  transition: transform 180ms ease-out;
}
yore-start-menu.open, .yore-start-menu.open {
  transform: translateY(0);
}
yore-start-menu.closing, .yore-start-menu.closing {
  transform: translateY(100%);
}

/* Win2k-style sidebar — vertical strip, brand text rotated -90° so it
   reads bottom-to-top. The rotated span keeps its natural horizontal
   layout box; flex centers it inside the narrow strip and the parent's
   overflow:hidden clips the long sides of the rotated bounding box. */
.yore-start-sidebar {
  flex: 0 0 24px;
  align-self: stretch;
  background: rgb(var(--c-accent) / 0.9);
  border-right: 1px solid rgb(var(--c-accent) / 0.35);
  position: relative;
  overflow: hidden;
}
.yore-start-sidebar-text {
  position: absolute;
  left: 50%;
  bottom: 12px;
  /* Pivot around the unrotated bottom-left corner so the rotated text's
     bottom edge ends up at \`bottom: 12px\`. translateX nudges right by
     half a line-height to keep the rotated strip horizontally centered
     in the 24px sidebar (which is otherwise off-center because the
     rotation extends only to the LEFT of the pivot). */
  transform-origin: left bottom;
  transform: translateX(0.5em) rotate(-90deg);
  white-space: nowrap;
  font-family: 'VT323', monospace;
  font-size: 18px;
  letter-spacing: 0.18em;
  color: var(--bg-window);
}

.yore-start-list {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  background-image: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.03) 1px, rgb(var(--c-accent) / 0.03) 2px
  );
}

.yore-start-separator {
  height: 1px;
  background: rgb(var(--c-accent) / 0.35);
}

.yore-start-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 12px;
  cursor: var(--cursor-pointer);
  /* Match the icon's 16px box so flex centers them on the same axis.
     VT323's glyph sits high in a larger line-box, which made the text
     read as offset upward against the icon. */
  line-height: 16px;
  /* Single source of truth for label + icon color (px-icon paints with
     currentColor). Same tone as yore-context-menu-item. */
  color: rgb(var(--c-fg) / 0.85);
}
.yore-start-item:hover,
.yore-start-item.is-highlighted {
  background: rgb(var(--c-accent) / 0.10);
}
.yore-start-empty {
  cursor: var(--cursor-default);
  opacity: 0.5;
  font-style: italic;
}
.yore-start-empty:hover {
  background: none;
  color: inherit;
}
/* Structural rules come from .yore-glyph in base.css — only size vars
   are tuned here. Tight 16px box for menu rows; smaller overlay. */
.yore-start-icon {
  --yore-glyph-size: 16px;
  --yore-glyph-icon: 16px;
  --yore-glyph-overlay: 9px;
  --yore-glyph-overlay-offset: -3px;
  /* Alias/shared corner mark — proportionally smaller than at desktop/
     Filer size so it doesn't eat half of a 16px icon. Content size 6
     + 1px border each side = 8px visual (~50% of the icon). */
  --yore-glyph-badge: 6px;
  --yore-glyph-accent: 1;
}
.yore-start-item .yore-start-label {
  flex: 1 1 auto;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  /* The bare \`.yore-start-label\` rule in yore-taskbar.css paints the start
     BUTTON's command glyph with c-accent. Menu items reuse the same
     class name, so without this more-specific override the labels here
     would render in accent instead of c-fg. Keep this rule in lockstep
     with \`.yore-start-item\`'s color (icon inherits via currentColor). */
  color: rgb(var(--c-fg) / 0.85);
}
.yore-start-arrow {
  flex: 0 0 auto;
  color: rgb(var(--c-fg) / 0.55);
  font-size: 11px;
}

.yore-start-submenu {
  /* Mounted on document.body so position:fixed escapes the parent's
     transform clip — JS places left/top. */
  display: block;
  position: fixed;
  z-index: calc(var(--z-modal) + 1);
  min-width: 180px;
  max-width: 240px;
  max-height: 70vh;
  overflow-y: auto;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.6);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  font-family: 'VT323', monospace;
  font-size: 15px;
  letter-spacing: 0.03em;
  color: rgb(var(--c-fg) / 0.9);
  background-image: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.03) 1px, rgb(var(--c-accent) / 0.03) 2px
  );
  /* Slide-in from the left edge of the parent menu. */
  transform-origin: left top;
  transform: translateX(-8px);
  opacity: 0;
  transition: transform 120ms ease-out, opacity 120ms ease-out;
}
.yore-start-submenu.open  { transform: translateX(0);    opacity: 1; }
.yore-start-submenu.closing { transform: translateX(-6px); opacity: 0; }

/* Taskbar docking — slide the menu out from behind whichever edge the
   bar is on. JS sets the anchor (left/right/top/bottom); these rules just
   pick the matching slide-in transform. Bottom is the base rule above. */
html[data-taskbar-edge="top"] yore-start-menu,
html[data-taskbar-edge="top"] .yore-start-menu { transform: translateY(-100%); }
html[data-taskbar-edge="top"] yore-start-menu.open,
html[data-taskbar-edge="top"] .yore-start-menu.open { transform: translateY(0); }
html[data-taskbar-edge="top"] yore-start-menu.closing,
html[data-taskbar-edge="top"] .yore-start-menu.closing { transform: translateY(-100%); }

html[data-taskbar-edge="left"] yore-start-menu,
html[data-taskbar-edge="left"] .yore-start-menu { transform: translateX(-100%); }
html[data-taskbar-edge="left"] yore-start-menu.open,
html[data-taskbar-edge="left"] .yore-start-menu.open { transform: translateX(0); }
html[data-taskbar-edge="left"] yore-start-menu.closing,
html[data-taskbar-edge="left"] .yore-start-menu.closing { transform: translateX(-100%); }

html[data-taskbar-edge="right"] yore-start-menu,
html[data-taskbar-edge="right"] .yore-start-menu { transform: translateX(100%); }
html[data-taskbar-edge="right"] yore-start-menu.open,
html[data-taskbar-edge="right"] .yore-start-menu.open { transform: translateX(0); }
html[data-taskbar-edge="right"] yore-start-menu.closing,
html[data-taskbar-edge="right"] .yore-start-menu.closing { transform: translateX(100%); }

/* Mobile: full-screen overlay. */
@media (max-width: 640px) {
  yore-start-menu, .yore-start-menu {
    left: 0 !important;
    right: 0 !important;
    bottom: 28px !important;
    max-width: 100vw;
    max-height: calc(100vh - 28px);
  }
  .yore-start-submenu {
    left: 0 !important;
    right: 0 !important;
    top: auto !important;
    bottom: 0 !important;
    max-width: 100vw;
  }
}

/* Mobile (touch): taskbar lives at the top, so the menu drops downward.
   Reverse the slide direction so it emerges from behind the bar above.
   Always fills the viewport below the bar — every level (root + every
   submenu) covers the same full-screen rectangle. */
html.mobile yore-start-menu, html.mobile .yore-start-menu {
  transform: translateY(-100%);
  top: calc(40px + env(safe-area-inset-top)) !important;
  bottom: 0 !important;
  height: auto;
  max-height: none;
}
html.mobile yore-start-menu.open, html.mobile .yore-start-menu.open {
  transform: translateY(0);
}
html.mobile yore-start-menu.closing, html.mobile .yore-start-menu.closing {
  transform: translateY(-100%);
}

/* Mobile submenu: drill-down replacement instead of a pop-out flyout.
   Slides in from the right and fills the same full-screen rectangle as
   the root menu, so each level completely covers the previous. A back
   row prepended by start-menu.js handles the pop. */
html.mobile .yore-start-submenu {
  position: fixed !important;
  left: 0 !important;
  right: 0 !important;
  top: calc(40px + env(safe-area-inset-top)) !important;
  bottom: 0 !important;
  width: 100vw;
  min-width: 0;
  max-width: 100vw;
  height: auto;
  max-height: none;
  transform: translateX(100%);
  transition: transform 180ms ease-out, opacity 0s;
  opacity: 1;
}
html.mobile .yore-start-submenu.open { transform: translateX(0); }
html.mobile .yore-start-submenu.closing { transform: translateX(100%); opacity: 1; }

/* Bigger row targets in every start-menu list on mobile. */
html.mobile .yore-start-item {
  min-height: 44px;
  padding: 8px 16px;
  font-size: 17px;
  gap: 12px;
}
html.mobile .yore-start-icon { --yore-glyph-size: 22px; --yore-glyph-icon: 22px; }
html.mobile .yore-start-arrow { font-size: 18px; }
/* VT323's glyph metrics leave the text sitting high in its line-box;
   flex centering aligns it to the row's vertical midpoint. */
html.mobile .yore-start-label {
  display: flex;
  align-items: center;
}

/* Back row at the top of each mobile submenu — prepended by start-menu.js.
   Sticky so it stays pinned while the list scrolls. Opaque background
   (matches the menu chrome) so rows scrolling beneath don't show through. */
.yore-start-back {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 14px;
  min-height: 44px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.55);
  background: var(--bg-window);
  background-image: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.05) 1px, rgb(var(--c-accent) / 0.05) 2px
  );
  color: rgb(var(--c-accent) / 0.95);
  cursor: var(--cursor-pointer);
  font-weight: 500;
  letter-spacing: 0.04em;
}
.yore-start-back::before {
  content: '';
  display: inline-block;
  width: 8px;
  height: 8px;
  border-left: 2px solid currentColor;
  border-bottom: 2px solid currentColor;
  transform: rotate(45deg);
  margin-right: 4px;
}
.yore-start-back:active {
  background: rgb(var(--c-accent) / 0.18);
}
`;

/**
 * Adopts the start-menu CSS onto \`document.adoptedStyleSheets\`. Idempotent
 * — safe to call from multiple import sites; only constructs and pushes the
 * sheet once. See "Idempotent, once-only adoption" above for why the caller
 * (js/taskbar/start-menu.js's initStartMenu()) must reach this via a dynamic
 * import rather than a static one.
 */
export function adoptStartMenuStyles(): void {
  if (startMenuAdopted) return;
  startMenuAdopted = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(START_MENU_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}
