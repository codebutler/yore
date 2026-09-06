// Renderer-owned mechanics for a semantic application-window attachment.
// The widget tree supplies the frame's semantic children; this module only
// decorates those nodes and owns the isolated body style resource.

import type {
  WindowFrameCommand,
  WindowFrameCommandResult,
  WindowFrameAppearance,
  WindowFrameEventSink,
  WindowFrameGeometry,
  WindowFrameIdentity,
  WindowFrameOptions,
  WindowFramePaperPalette,
  WindowFramePositionClamp,
  WindowFrameRect,
  WindowFrameState,
  WindowFrameStyleResource,
  WindowFrameTitleEdit,
} from "./window-frame-contract.ts";
import { snapToCell, snapWithElastic } from "./window-frame-math.ts";
import { windowHandle, type WindowHandle } from "../window.ts";

const FRAME_Z_BANDS = { sticky: 50, windowBase: 100, alwaysOnTop: 700 } as const;

/** Native descendants that always own pointer interaction instead of starting
 * a window drag. Document titles deliberately are not in this list: their
 * click-versus-drag intent is resolved by the movement threshold below. */
export const WINDOW_DRAG_BLOCK_SELECTOR =
  "input,textarea,button,select,[contenteditable],yore-resize,[data-no-drag]";

export const WINDOW_DRAG_START_DISTANCE = 4;

export function windowDragStarted(deltaX: number, deltaY: number): boolean {
  return Math.hypot(deltaX, deltaY) >= WINDOW_DRAG_START_DISTANCE;
}

export const WINDOW_FRAME_CSS = `
.yore-window.fade-in {
  opacity: 0;
  transform: scale(0.98);
  transition: opacity 0.5s ease, transform 0.5s ease, background 0.2s ease;
}
.yore-window.fade-in.visible {
  opacity: 1;
  transform: scale(1);
}
.yore-window.fade-in.visible:not(.active) {
  opacity: 0.92;
}
.yore-window.minimized {
  /* !important: the frame's display:flex is set INLINE at construction
   * (flexCol), so a plain display:none here silently loses — a window
   * mounted with minimized:true (Amp's Sequencer) rendered visible while
   * carrying the class. Classic yore-window had no inline display, so its
   * plain rule worked; here the override is mandatory. */
  display: none !important;
}
.yore-window.settling {
  transition:
    transform 0.16s cubic-bezier(0.2, 0.85, 0.3, 1),
    width 0.16s cubic-bezier(0.2, 0.85, 0.3, 1),
    opacity 0.5s ease;
}
yore-titlebar {
  cursor: var(--cursor-grab);
  touch-action: none;
}
yore-titlebar:active {
  cursor: var(--cursor-grabbing);
}
.yore-window:not(.active) yore-titlebar {
  background: none !important;
}
.yore-window:not(.active) yore-title {
  background: none !important;
}
[data-document-title]:has(yore-title-label[contenteditable]) {
  /* Rename mode is text editing, not a menu affordance. Preserve the classic
   * behavior by suppressing document-title hover/press washes until editing
   * ends, while leaving the ordinary title background intact. */
  --yore-hover-background: var(--bg-button) !important;
  --yore-pressed-background: var(--bg-button) !important;
}
:is(yore-close, yore-minimize, yore-maximize, yore-collapse) {
  display: block;
  position: relative;
  flex: 0 0 auto;
  cursor: var(--cursor-pointer);
}
:is(yore-close, yore-minimize, yore-maximize, yore-collapse):active {
  background: color-mix(in srgb, rgb(var(--c-fg)) 10%, var(--bg-button));
}
.yore-window[data-dirty] yore-close:active {
  background: color-mix(in srgb, rgb(200, 60, 60) 38%, var(--bg-button)) !important;
}
.yore-window[data-dirty] yore-close {
  /* WinButton supplies the neutral fill inline, so the semantic dirty state
   * must win that declaration while leaving clean close buttons untouched. */
  background: color-mix(in srgb, rgb(200, 60, 60) 28%, var(--bg-button)) !important;
}
.yore-window[data-dirty] yore-close::after {
  background-color: rgb(200, 60, 60);
}
:is(yore-close, yore-minimize, yore-maximize, yore-collapse)::after,
:is(yore-close, yore-minimize, yore-maximize, yore-collapse)::before {
  content: "";
  position: absolute;
  opacity: 0;
  transition: opacity 0.15s ease;
}
:is(yore-close, yore-minimize, yore-maximize, yore-collapse):hover::after {
  opacity: 1;
}
yore-close::after {
  inset: 0;
  background-color: rgb(var(--c-fg));
  mask: url(${new URL("../../../img/icons/pixelarticons/close.svg", import.meta.url).href}) center/contain no-repeat;
  -webkit-mask: url(${new URL("../../../img/icons/pixelarticons/close.svg", import.meta.url).href}) center/contain no-repeat;
}
yore-minimize::after {
  left: 2px;
  right: 2px;
  bottom: 1px;
  height: 1px;
  background: currentColor;
}
yore-maximize::after {
  inset: 1px;
  background-color: currentColor;
  mask: url(${new URL("../../../img/icons/hackernoon/regular/expand.svg", import.meta.url).href}) center/contain no-repeat;
  -webkit-mask: url(${new URL("../../../img/icons/hackernoon/regular/expand.svg", import.meta.url).href}) center/contain no-repeat;
}
yore-collapse::after {
  left: 2px;
  right: 2px;
  top: 50%;
  height: 1px;
  background: currentColor;
  transform: translateY(-50%);
}
.yore-window.collapsed yore-collapse::after {
  display: none;
}
.yore-window.collapsed yore-collapse::before {
  left: 2px;
  right: 2px;
  top: 50%;
  height: 1px;
  background: transparent;
  transform: translateY(-50%);
  box-shadow: 0 -2px 0 currentColor, 0 2px 0 currentColor;
}
.yore-window.collapsed yore-collapse:hover::before {
  opacity: 1;
}
yore-resize {
  touch-action: none;
  background-repeat: no-repeat;
  background-position: center;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23284870' stroke-opacity='0.6' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>");
}
@media (prefers-color-scheme: dark) {
  yore-resize {
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23a0c8ff' stroke-opacity='0.5' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>");
  }
}
.yore-window.collapsed yore-resize,
.yore-window.maximized yore-resize {
  display: none;
}

/* ── Paper skin (skin="paper") — the .active-dependent frame chrome ──
 * The static half of the paper skin (compact titlebar metrics, the accent-
 * tinted close button, the centered title pill) is applied INLINE at
 * construction time above (the isPaper/compact branches) — inline style
 * always wins over a stylesheet rule, so those can't live here. What genuinely
 * belongs in CSS is the part that depends on the .active class, which only
 * exists at runtime (drag/focus), never at construction: the titlebar/resize
 * handle hide-when-inactive toggle, and the brighter active-state stripe.
 * Reproduces the .active-dependent rules the old css/yore-window.css's
 * yore-window[skin="paper"] block used to carry (that file — and the
 * yore-window custom element it styled — was deleted once the wayland
 * compositor's guest windows became renderer-owned frames too; this FRAME_CSS block
 * is now the sole surviving copy of the frame half). The shadow-adopted
 * scrollbar half still lives in js/app-styles.js's embedded window-body
 * sheet's [skin="paper"] :host-context rules. */
/* !important: the titlebar's display:flex comes from .flexRow() at
 * construction (inline), so a plain display:none here would never win. */
.yore-window[skin="paper"]:not(.active) yore-titlebar {
  display: none !important;
}
.yore-window[skin="paper"]:not(.active) yore-resize {
  opacity: 0;
  pointer-events: none;
}
.yore-window[skin="paper"].active yore-resize {
  opacity: 1;
}
.yore-window[skin="paper"] yore-collapse {
  display: none;
}
/* Close glyph recolor (accent, not --c-fg) — the box border/fill are set
 * inline above; the glyph itself is the close control's pseudo-element
 * mask, which CSS must own. Not .active-dependent, but co-located with the
 * rest of the paper block; wins over the base rule by source order (same
 * specificity, no !important needed since neither side is inline). */
.yore-window[skin="paper"] yore-close::after {
  background-color: rgb(var(--c-accent));
}
/* Active titlebar: punch the stripe pattern up from 0.25 to 0.5 so the
 * accent reads as a clearly colored header strip. Both properties are set
 * inline at construction (the default 0.25 stripe + the accent border-
 * bottom), so overriding them for the active+paper case needs !important —
 * same reasoning as the general inactive-titlebar
 * {background: none !important}" rule above. */
.yore-window[skin="paper"].active yore-titlebar {
  background: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.5) 1px, rgb(var(--c-accent) / 0.5) 2px
  ) !important;
  border-bottom-color: rgb(var(--c-accent) / 0.75) !important;
}
@media (prefers-color-scheme: dark) {
  /* The title pill + close button fills are set inline (light-mode values)
   * at construction; dark mode swaps the color-mix blend target from white
   * to black, so this also needs !important to win over the inline style. */
.yore-window[skin="paper"] yore-title {
    background: color-mix(in srgb, rgb(var(--c-accent)) 28%, black) !important;
    color: color-mix(in srgb, rgb(var(--c-accent)) 60%, white) !important;
  }
  .yore-window[skin="paper"] yore-close {
    background: color-mix(in srgb, rgb(var(--c-accent)) 28%, black) !important;
  }
}
/* Client-side-decorated guest surface (a wayland CSD app — e.g. a GTK
 * headerbar window). The guest draws its OWN frame, rounded corners, and
 * drop shadow inside its buffer (which carries transparent margins), so the
 * host window must contribute no chrome — the background/border/box-shadow
 * would otherwise show through those transparent margins as a white "double
 * frame" around the guest window. The wayland compositor shell tags the
 * mounted window POST-mount (js/linux/wayland-window-host.ts adds .wl-csd),
 * and the frame background/border/shadow are committed INLINE at
 * construction, so these need !important to win — same reasoning as the
 * paper-skin .active rules above. (Mirrors css/yore-window.css's
 * yore-window.wl-csd block, which stopped matching when the 3c cutover made
 * guest windows .yore-window divs; CSD windows mount noTitlebar.) */
.yore-window.wl-csd {
  background: transparent !important;
  border-width: 0 !important;
  box-shadow: none !important;
}
/* A CSD host contributes NO titlebar either. Most CSD windows mount
 * noTitlebar (wayland, executor, wine's secondaries) so this is a no-op for
 * them; wine's PRIMARY window is the case that needs it — it mounts WITH pc
 * chrome so a mid-boot reveal (taskbar button, Show Desktop, relaunch) shows
 * a titled window with a boot panel instead of a blank frameless box, and
 * hands the frame over to the guest by tagging .wl-csd at adoption. */
.yore-window.wl-csd yore-titlebar {
  display: none !important;
}
/* Late CSD flip (geometry insets after an SSD mount) must also drop pc's
 * resize grip — it is created at mount when noResize is false. */
.yore-window.wl-csd yore-resize {
  display: none !important;
}
/* The window's bottom edge. The frame border is committed inline with
 * border-bottom-width: 0 (mirroring the classic yore-window), and the bottom
 * line is drawn as a pseudo-element pinned INSIDE yore-body instead — so the
 * body's overflow:hidden clips it away naturally as the collapse animation
 * shrinks the body to 0 height. A real border-bottom would render on the
 * zero-height box too, doubling against the titlebar's border-bottom.
 * (Verbatim from the deleted css/yore-window.css's yore-body::after rule, which
 * the 3c cutover dropped — every window lost its bottom edge.) */
.yore-window > yore-body {
  position: relative;
  overflow: hidden;
}
.yore-window > yore-body::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: rgb(var(--c-accent) / 0.55);
}
/* CSD guests draw their own frame — no accent rule under the buffer. */
.yore-window.wl-csd > yore-body::after {
  display: none;
}

/* ── Mobile (Windows CE), frame half ────────────────────────────────
   Strip chrome from main app windows: no titlebar, no resize handle, no
   soft border/shadow (windows fill the working area edge-to-edge). Utility
   windows (Properties, Preferences, dialogs) get the SAME mobile chrome
   as regular apps — maximized to the working area, no titlebar/border/
   shadow — but their drag/resize wiring stays live (see the
   "isMobileMode() && !this.opts.utility" guard in wireDrag/wireResize
   below) so they remain repositionable/resizable popovers; they rely on
   in-content buttons (Cancel/OK/Close) for dismissal since they aren't
   tracked by a mobile switcher. Non-lead cluster members (Viz, Playlist,
   Sequencer behind Amp) hide entirely so the mobile experience shows only
   the lead full-screen — their state stays alive in the DOM and is
   reachable from the lead's own UI. Mirrors the deleted css/yore-window.css's
   "html.mobile yore-window" block (js/app-styles.js's embedded window-body
   sheet keeps the app-body half — the .yore-scroll height override +
   touch-target toolbar sizing). */
/* !important: the titlebar's display:flex comes from .flexRow() at
 * construction (inline) — same reasoning as the paper-skin titlebar-hide
 * rule above — so a plain display:none here would never win. Applied to
 * the resize handle too for the same inline-style-precedence safety.
 * Dialogs are excluded IN THE SELECTOR: classic yore-dialog.css re-showed
 * the dialog titlebar (the close X is the primary touch dismissal) by
 * out-specifying a plain hide rule, but specificity can't beat this
 * !important — so the exception moves into the hide itself and the
 * dialog titlebar simply keeps its inline display:flex. */
html.mobile .yore-window:not(.yore-dialog) > yore-titlebar {
  display: none !important;
}
html.mobile .yore-window > yore-resize {
  display: none !important;
}
/* border/box-shadow are committed INLINE at construction (this.border(...)/
 * this.shadow(...) above) — same reasoning as the wl-csd !important block
 * above. */
html.mobile .yore-window {
  border-width: 0 !important;
  box-shadow: none !important;
}
/* The yore-body::after bottom edge (above) is part of the frame chrome, so it
 * goes with the border/shadow on mobile — mirrors the classic
 * "html.mobile yore-window > yore-body::after { display: none }" rule. */
html.mobile .yore-window > yore-body::after {
  display: none;
}
/* Hide non-lead cluster members on mobile so each cluster shows only its
 * lead. Amp is exempt — its onLayout pass stacks all members vertically
 * into the working area, so they need to remain in flow. Excluding amp
 * here (rather than over-overriding with "display: revert") keeps
 * .yore-window.minimized's "display: none" working: a higher-specificity
 * revert beats .minimized, so show-desktop / minimize would silently leave
 * the panels onscreen. */
html.mobile .yore-window[group]:not([group-lead]):not([group="amp"]) {
  display: none !important;
}
/* A cluster member may request a visible mobile separator. The frame owns
 * the lowering so apps don't need selectors that reach outside their body. */
html.mobile .yore-window[mobile-cluster-separator="subtle"] {
  border-top: 1px solid rgb(var(--c-accent) / 0.35) !important;
  border-bottom-width: 0;
}
html.mobile .yore-window[mobile-cluster-separator="strong"] {
  border-top: 1px solid rgb(var(--c-accent) / 0.55) !important;
  border-bottom-width: 0;
}
/* ---- Group-clustered windows (classic yore-window.css parity — this block
 * was lost when css/yore-window.css was deleted in #528, leaving
 * data-edge-covered stamped by cluster.js's markEdgeCoverage with no CSS
 * consuming it). Subordinates drop their window buttons — the cluster
 * minimizes/closes as a unit through the lead (an app that wants a panel's
 * × back re-shows it in its own chrome sheet, as Amp does). Docked shared
 * edges collapse to a single line: placeDocked butts the boxes flush and
 * these rules hide the child's facing border wherever the neighbour fully
 * spans it, so adjacent members don't draw a double border. !important
 * because the frame border is committed INLINE at construction (same
 * posture as the mobile border-width overrides above); the mobile amp
 * separator rule above still wins on specificity (0-4-2 vs 0-4-0). The
 * last rule is the pre-first-reflow fallback for a legacy bottom-chain
 * cluster that hasn't been laid out yet. */
.yore-window[group]:not([group-lead]) yore-close,
.yore-window[group]:not([group-lead]) yore-minimize,
.yore-window[group]:not([group-lead]) yore-maximize {
  display: none;
}
.yore-window[group]:not([group-lead])[independent-close] yore-close {
  display: block;
}
.yore-window[data-dock-side="bottom"][data-edge-covered]:not([data-detached]) {
  border-top-width: 0 !important;
}
.yore-window[data-dock-side="top"][data-edge-covered]:not([data-detached]) {
  border-bottom-width: 0 !important;
}
.yore-window[data-dock-side="right"][data-edge-covered]:not([data-detached]) {
  border-left-width: 0 !important;
}
.yore-window[data-dock-side="left"][data-edge-covered]:not([data-detached]) {
  border-right-width: 0 !important;
}
.yore-window[group]:not([group-lead]):not([data-detached]):not([data-dock-side]) {
  border-top-width: 0 !important;
}
/* The body host's own display:flex/flex-direction:column is already set
 * INLINE unconditionally at construction (see the bodyHost setup above) —
 * unlike the classic yore-body, which only flipped to a flex column on
 * mobile. What's genuinely mobile-only is how its CHILDREN size: on mobile
 * the app body must fill the maximized window without depending on
 * height policy, which doesn't know about per-app toolbar classes like
 * .yore-filer-toolbar). yore-toolbar and yore-statusbar keep their natural size;
 * everything else stretches. NOTE: like the settling-transition rule in
 * js/app-styles.js's embedded window-body sheet, the ".yore-window-body >
 * yore-toolbar"/".yore-window-body > yore-statusbar" selectors below are
 * host-anchored and so cannot actually
 * reach into a shadow-rooted app toolbar/statusbar either — yore-toolbar/
 * yore-statusbar are shadow-root content, never a light-DOM direct child of
 * the body host. Preserved verbatim (same dead-rule shape as the classic
 * yore-window.css rule it mirrors) rather than "fixed" here. */
html.mobile .yore-window > .yore-window-body > * {
  flex: 1 1 auto;
  min-height: 0;
}
html.mobile .yore-window > .yore-window-body > yore-toolbar,
html.mobile .yore-window > .yore-window-body > yore-statusbar {
  flex: 0 0 auto;
}

/* Active window-drag cursor override. wireDrag() adds
 * .yore-window-dragging to <html> only after pointer movement crosses the
 * drag threshold. Force the grabbing cursor globally so an interactive
 * document title starts with its pointer cursor but switches to grabbing for
 * the actual drag, even after pointer capture moves away from the title. */
html.yore-window-dragging,
html.yore-window-dragging * {
  cursor: var(--cursor-grabbing) !important;
}

/* ── Dialog frame chrome (relocated verbatim from the deleted css/yore-dialog.css,
 * epic #420 dialogs PR4) ────────────────────────────────────────────────
 * Dialogs (js/dialog.js's alert/confirm/prompt/custom) and the Run launcher
 * (js/run-dialog.js) are mountWindow windows tagged .yore-dialog / .yore-run-
 * dialog on the light-DOM .yore-window frame — the body content (message,
 * buttons) is built as sdk/gui toolkit widgets with every visual property a
 * fluent call (see js/dialog.js's header), so only the FRAME rules below —
 * chrome selectors no widget call can reach — survive. Sizing: shrink-to-fit
 * (noResize) but clamped so alerts aren't too narrow and long messages don't
 * run edge-to-edge. The file picker widens this via
 * .yore-window.yore-file-picker-dialog in css/yore-file-picker-dialog.css. */
.yore-window.yore-dialog {
  min-width: 280px;
  max-width: 440px;
  max-height: calc(100vh - 32px);
}

/* The titlebar is NOT a drag handle (modals are centered; sheets follow their
 * parent), so drop the grab cursor the window titlebar carries. */
.yore-window.yore-dialog yore-titlebar { cursor: var(--cursor-default); }

/* No roll-up affordance on a dialog — the frame always stamps a
 * yore-collapse button, so suppress it. Close is the only chrome button
 * (minimize/maximize are suppressed at mount via noMinimize/noMaximize). */
.yore-window.yore-dialog yore-collapse { display: none; }

/* Dialogs/sheets and the Run launcher sit OUTSIDE the window activation stack
 * (a modal lives in a fixed toolkit host div; a sheet/Run loses focus only by
 * being dismissed), so they never reliably get the .active class. Without
 * this they render dimmed + destriped and — worst — the generic inactive
 * rule ".yore-window:not(.active) button { pointer-events:none }" (nothing
 * currently declares that generically here, but a future one might) disables
 * their OWN buttons; this was true of the classic yore-window.css equivalent.
 * Force the active presentation. Higher specificity than the inactive rules
 * (no !important) so the fade-in start state is preserved. */
.yore-window.yore-dialog.fade-in.visible:not(.active),
.yore-window.yore-run-dialog.fade-in.visible:not(.active) { opacity: 1; }
.yore-window.yore-dialog:not(.active) :is(button, [role="button"]),
.yore-window.yore-run-dialog:not(.active) :is(button, [role="button"]) { pointer-events: auto; }
.yore-window.yore-dialog:not(.active) yore-titlebar,
.yore-window.yore-run-dialog:not(.active) yore-titlebar {
  background: repeating-linear-gradient(
    0deg, transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px
  ) !important;
}
.yore-window.yore-dialog:not(.active) yore-title,
.yore-window.yore-run-dialog:not(.active) yore-title { background: var(--bg-button) !important; }

/* Mobile: dialogs become full-screen windows — phone-sized screens have no
 * room for a centered popover that's smaller than the viewport. The dialog
 * itself spans edge-to-edge with the buttons pinned to the bottom (the
 * button-row metrics are set inline by the toolkit widgets — see
 * js/dialog.js's mobile branch — so only the frame/titlebar/close overrides
 * below, which no widget call can reach, are left here). The classic
 * "html.mobile .yore-dialog.open"/".closing { transform: none }" rules are NOT
 * carried forward: .open/.closing are stamped only on
 * .yore-modal-host/.yore-dialog-sheet-dim by the platform dialog renderer,
 * never on the .yore-dialog window itself, so that class combination never
 * occurs — dead even in the classic sheet — and the base rule below already
 * sets transform: none unconditionally. */
html.mobile .yore-dialog {
  position: fixed;
  inset: 0;
  margin: 0;
  width: auto;
  max-width: none;
  height: auto;
  max-height: none;
  display: flex;
  flex-direction: column;
  border-width: 0;
  box-shadow: none;
  transform: none;
}
/* !important: the titlebar's height/padding are set INLINE at construction
 * (this.h()/this.padX() in the titlebar-building branch above), so plain
 * declarations silently lose here — same reasoning as the paper-skin and
 * general mobile !important rules above. */
html.mobile .yore-dialog yore-titlebar {
  height: 44px !important;
  padding: 0 8px !important;
  flex: 0 0 auto;
}
html.mobile .yore-dialog yore-title {
  font-size: 16px;
  height: auto !important;
  line-height: 1.2 !important;
  padding: 4px 12px !important;
}
/* Touch-first: the X is the primary dismissal (no Esc / backdrop), so
 * enlarge the shared close button to a 36px tap target and force the glyph
 * visible (no hover on touch). */
html.mobile .yore-dialog yore-close {
  width: 36px !important;
  height: 36px !important;
  left: 6px !important;
  border-color: rgb(var(--c-accent) / 0.35);
}
html.mobile .yore-dialog yore-close::after {
  inset: 9px;
  opacity: 1;
}
`;

const styleResources = new WeakMap<WindowFrameStyleResource, readonly CSSStyleSheet[]>();
let nextStyleResource = 1;

type WindowFrameOwnerBridge = (window: WindowHandle, owner: WindowHandle | null) => void;
let ownerBridge: WindowFrameOwnerBridge | null = null;
type WindowFrameDetachBridge = (window: WindowHandle) => void;
let detachBridge: WindowFrameDetachBridge | null = null;
type DesktopPointerBridge = () => void;
let desktopPointerBridge: DesktopPointerBridge | null = null;

/** Install the host window manager's ownership policy at the DOM boundary. */
export function registerWindowFrameOwnerBridge(bridge: WindowFrameOwnerBridge): void {
  ownerBridge = bridge;
}

/** Apply ownership without importing shell policy into the renderer. */
export function applyWindowFrameOwner(window: HTMLElement, owner: HTMLElement | null): void {
  ownerBridge?.(windowHandle(window), owner ? windowHandle(owner) : null);
}

/** Install host lifecycle cleanup at the DOM boundary. */
export function registerWindowFrameDetachBridge(bridge: WindowFrameDetachBridge): void {
  detachBridge = bridge;
}

/** Let the host manager perform registry/stack cleanup before removal. */
export function applyWindowFrameDetach(window: HTMLElement): void {
  detachBridge?.(windowHandle(window));
}

/** Keep desktop-click deactivation in the native renderer boundary. */
export function registerDesktopPointerBridge(bridge: DesktopPointerBridge): void {
  desktopPointerBridge = bridge;
}

if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (
      target.closest(
        ".yore-window, #yore-taskbar, #yore-start-menu, yore-desktop-icon, yore-surface, .yore-context-menu, .yore-popup, dialog.yore-dialog-sheet, .yore-dialog-sheet-dim",
      )
    )
      return;
    desktopPointerBridge?.();
  });
}

function ensureFrameStyles(): void {
  if (document.head.querySelector("style[data-yore-window-frame]") !== null) return;
  const style = document.createElement("style");
  style.dataset.yoreWindowFrame = "";
  style.textContent = WINDOW_FRAME_CSS;
  document.head.append(style);
}

/** Register application styles as one opaque renderer-owned body resource. */
export function registerWindowFrameStyles(
  sheets: readonly CSSStyleSheet[],
): WindowFrameStyleResource {
  const resource = {
    id: `window-frame-style-${nextStyleResource++}`,
  } as WindowFrameStyleResource;
  styleResources.set(resource, sheets);
  return resource;
}

export function hasWindowFrameStyles(id: WindowFrameStyleResource): boolean {
  return styleResources.has(id);
}

function stylesFor(id: WindowFrameStyleResource): readonly CSSStyleSheet[] {
  return styleResources.get(id) ?? [];
}

function frameOf(element: HTMLElement): WindowFrameRect {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function cssLength(value: number | string | null): string {
  return value === null ? "" : typeof value === "number" ? `${value}px` : value;
}

function setGeometry(element: HTMLElement, geometry: WindowFrameGeometry): void {
  for (const key of ["left", "top", "width", "height"] as const) {
    if (!(key in geometry)) continue;
    const value = geometry[key];
    if (value === undefined || value === null) element.style.removeProperty(key);
    else element.style.setProperty(key, cssLength(value));
  }
  if (!("zIndex" in geometry)) return;
  const value = geometry.zIndex;
  if (value === undefined || value === null) element.style.removeProperty("z-index");
  else element.style.zIndex = String(value);
}

function setIdentity(element: HTMLElement, identity: WindowFrameIdentity): void {
  element.setAttribute("app", identity.app);
  if (identity.classNames) {
    for (const value of identity.classNames.split(/\s+/)) if (value) element.classList.add(value);
  }
  if (identity.instanceKey != null) element.dataset.instanceKey = String(identity.instanceKey);
  if (identity.trayId) element.dataset.trayId = identity.trayId;
  if (identity.startClosed) element.dataset.closed = "1";
  if (identity.userClosed) element.dataset.userClosed = "1";
}

function setAppearance(element: HTMLElement, appearance: WindowFrameAppearance): void {
  if (appearance.clientDecorated !== undefined)
    element.classList.toggle("wl-csd", appearance.clientDecorated);
  if (appearance.independentStack !== undefined)
    element.toggleAttribute("independent-stack", appearance.independentStack);
  if (appearance.detached !== undefined) {
    if (appearance.detached) {
      element.dataset.detached = "1";
    } else {
      delete element.dataset.detached;
    }
  }
  if (appearance.group !== undefined) {
    if (appearance.group == null) {
      element.removeAttribute("group");
      delete element.dataset.group;
    } else {
      element.setAttribute("group", appearance.group);
      element.dataset.group = appearance.group;
    }
  }
  if (appearance.groupLead !== undefined) {
    element.toggleAttribute("group-lead", appearance.groupLead);
    if (appearance.groupLead) element.dataset.groupLead = "1";
    else delete element.dataset.groupLead;
  }
  if (appearance.independentClose !== undefined)
    element.toggleAttribute("independent-close", appearance.independentClose);
  if (appearance.mobileClusterSeparator !== undefined) {
    if (appearance.mobileClusterSeparator == null) {
      element.removeAttribute("mobile-cluster-separator");
      delete element.dataset.mobileClusterSeparator;
    } else {
      element.setAttribute("mobile-cluster-separator", appearance.mobileClusterSeparator);
      element.dataset.mobileClusterSeparator = appearance.mobileClusterSeparator;
    }
  }
  if (appearance.icon !== undefined) {
    if (appearance.icon == null) element.removeAttribute("icon");
    else element.setAttribute("icon", appearance.icon);
  }
  if (appearance.iconImage !== undefined) {
    if (appearance.iconImage == null) delete element.dataset.iconImg;
    else element.dataset.iconImg = appearance.iconImage;
  }
  if (appearance.taskLabel !== undefined) {
    if (appearance.taskLabel == null) delete element.dataset.taskLabel;
    else element.dataset.taskLabel = appearance.taskLabel;
  }
}

function frameState(element: HTMLElement): WindowFrameState {
  return {
    visible: element.classList.contains("visible"),
    minimized: element.classList.contains("minimized"),
    active: element.classList.contains("active"),
    closed: !!element.dataset.closed,
    maximized: element.classList.contains("maximized"),
    taskButtonHidden: element.hasAttribute("no-task-button"),
    attention: element.hasAttribute("attention"),
    offDesktop: element.classList.contains("yore-ws-hidden"),
  };
}

function setPaperPalette(element: HTMLElement, palette: WindowFramePaperPalette): void {
  element.style.setProperty("--c-accent", palette.accent);
  element.style.setProperty("--sticky-paper", palette.paper);
  element.style.setProperty("--sticky-ink", palette.ink);
  element.style.setProperty("--sticky-line-color", palette.lineColor);
  element.style.setProperty("--paper-thumb", palette.thumb);
}

function setPaperColor(element: HTMLElement, colorId: string | null): void {
  if (colorId == null) delete element.dataset.color;
  else element.dataset.color = colorId;
  element.setAttribute("skin", "paper");
}

function setLeadingLabel(element: HTMLElement, value: string): void {
  const first = element.firstChild;
  if (first?.nodeType === Node.TEXT_NODE) first.nodeValue = value;
  else element.prepend(element.ownerDocument.createTextNode(value));
}

/** The private attachment held by an application-window renderer node. */
export class DomWindowFrameAttachment {
  private readonly listeners: Array<() => void> = [];
  private titlebar: HTMLElement | null = null;
  private titleLabel: HTMLElement | null = null;
  private resizeHandle: HTMLElement | null = null;
  private bodyHost: HTMLElement | null = null;
  private bodyStyles: readonly CSSStyleSheet[] = [];
  private titleEditDispose: (() => void) | null = null;
  private dragClamp: WindowFramePositionClamp | null = null;
  private snapSource: (() => boolean) | null = null;
  private pendingDrag: {
    pointerId: number;
    x: number;
    y: number;
    frame: WindowFrameRect;
  } | null = null;
  private drag: {
    pointerId: number;
    x: number;
    y: number;
    frame: WindowFrameRect;
  } | null = null;
  private resize: { x: number; y: number; frame: WindowFrameRect } | null = null;
  private collapseDispose: (() => void) | null = null;
  private motionGeneration = 0;
  private motionPreviousTransition: string | null = null;
  private resizeMetrics: {
    minWidth: number;
    minHeight: number;
    aspect: { ratio: number; chromeWidth: number; chromeHeight: number } | null;
  } | null = null;
  private boundChildren = false;

  constructor(
    readonly element: HTMLElement,
    private readonly options: WindowFrameOptions,
    private readonly eventSink: WindowFrameEventSink,
  ) {
    ensureFrameStyles();
    element.classList.add("yore-window", "fade-in", "grid-highlight");
    element.setAttribute("name", options.name);
    element.setAttribute("label", options.label ?? options.name);
    element.dataset.name = options.name;
    if (options.group) {
      element.setAttribute("group", options.group);
      element.dataset.group = options.group;
    }
    if (options.groupLead) element.setAttribute("group-lead", "");
    if (options.groupLead) element.dataset.groupLead = "1";
    if (options.independentClose) element.setAttribute("independent-close", "");
    if (options.mobileClusterSeparator) {
      element.setAttribute("mobile-cluster-separator", options.mobileClusterSeparator);
      element.dataset.mobileClusterSeparator = options.mobileClusterSeparator;
    }
    if (options.minId) {
      element.setAttribute("min-id", options.minId);
      element.dataset.minId = options.minId;
    }
    if (options.dockTo) {
      element.dataset.dockTo = options.dockTo;
      element.setAttribute("dock-to", options.dockTo);
    }
    if (options.dockSide) {
      element.dataset.dockSide = options.dockSide;
      element.setAttribute("dock-side", options.dockSide);
    }
    if (options.dockAlign) {
      element.dataset.dockAlign = options.dockAlign;
      element.setAttribute("dock-align", options.dockAlign);
    }
    if (options.dockFitHeight) {
      element.dataset.dockFitHeight =
        options.dockFitHeight === true ? "column" : options.dockFitHeight;
      element.setAttribute(
        "dock-fit-height",
        options.dockFitHeight === true ? "column" : options.dockFitHeight,
      );
    }
    if (options.dockFitWidth === false) {
      element.dataset.dockFitWidth = "false";
      element.setAttribute("dock-fit-width", "false");
    }
    const flags: ReadonlyArray<readonly [keyof WindowFrameOptions, string]> = [
      ["utility", "utility"],
      ["document", "document"],
      ["resizeY", "resize-y"],
      ["sticky", "sticky"],
      ["alwaysOnTop", "always-on-top"],
      ["noResize", "no-resize"],
      ["noClose", "no-close"],
      ["noMinimize", "no-minimize"],
      ["noMaximize", "no-maximize"],
      ["noTitlebar", "no-titlebar"],
      ["noActivate", "no-activate"],
      ["noTaskButton", "no-task-button"],
      ["dragAnywhere", "drag-anywhere"],
    ];
    for (const [key, attribute] of flags) {
      if (!options[key]) continue;
      element.setAttribute(attribute, "");
      const datasetKey = attribute.replace(/-([a-z])/g, (_, letter: string) =>
        letter.toUpperCase(),
      );
      element.dataset[datasetKey] = "1";
    }
    if (options.skin) element.setAttribute("skin", options.skin);
    if (options.mobile) element.setAttribute("mobile", "");
    if (options.minimized) element.classList.add("minimized");
    element.style.position = "absolute";
    element.style.display = "flex";
    element.style.flexDirection = "column";
    element.style.boxSizing = "border-box";
    element.style.overflow = "hidden";
    for (const side of ["top", "right", "left"] as const)
      element.style.setProperty(`border-${side}`, "1px solid rgb(var(--c-accent) / 0.55)");
    element.style.borderBottomWidth = "0";
    element.style.background = "var(--bg-window)";
    element.style.boxShadow = "2px 2px 0 rgb(var(--c-accent) / 0.2)";
    const band = options.sticky ? "sticky" : options.alwaysOnTop ? "alwaysOnTop" : "windowBase";
    element.style.zIndex = String(FRAME_Z_BANDS[band]);
    setGeometry(element, {
      left: options.left,
      top: options.top,
      width: options.width,
      height: options.height,
    });
  }

  /** Bind semantic frame children after the parent's reconciliation pass. */
  bindChildren(children: ReadonlyMap<string, HTMLElement>): void {
    if (this.boundChildren) return;
    this.boundChildren = true;
    this.titlebar = children.get("window-titlebar") ?? null;
    this.titleLabel = children.get("window-title-label") ?? null;
    this.resizeHandle = children.get("window-resize") ?? null;
    this.bodyHost = children.get("window-body") ?? null;
    if (this.bodyHost) {
      this.bodyHost.classList.add("yore-window-body");
      this.bodyHost.style.flex = "1 1 auto";
      this.bodyHost.style.minHeight = "0";
      this.bodyHost.style.display = "flex";
      this.bodyHost.style.flexDirection = "column";
      if (this.options.mobile) this.bodyHost.setAttribute("mobile", "");
    }
    if (!this.options.noActivate) {
      this.listen(this.element, "pointerdown", (event) => {
        const target = event.target as Element;
        if (!target.closest("yore-close,yore-minimize,yore-maximize,yore-collapse"))
          this.eventSink({ type: "intent", intent: { type: "activate" } });
      });
    }
    for (const [kind, intent] of [
      ["window-close", "close"],
      ["window-minimize", "minimize"],
      ["window-maximize", "maximize"],
      ["window-collapse", "collapse"],
    ] as const) {
      const control = children.get(kind);
      if (!control) continue;
      this.listen(control, "click", (event) => {
        event.preventDefault();
        this.eventSink({ type: "intent", intent: { type: intent } });
      });
    }
    const maximize = children.get("window-maximize");
    if (maximize) {
      this.listen(maximize, "contextmenu", (event) => {
        event.preventDefault();
        this.eventSink({
          type: "intent",
          intent: { type: "snap-menu", anchor: frameOf(maximize) },
        });
      });
    }
    if (this.titlebar) {
      this.listen(this.titlebar, "dblclick", (event) => {
        const target = event.target as Element;
        if (
          !target.closest(
            "[data-document-title],yore-close,yore-minimize,yore-maximize,yore-collapse",
          )
        )
          this.eventSink({ type: "intent", intent: { type: "collapse" } });
      });
    }
    if (this.resizeHandle && !(this.options.mobile && !this.options.utility))
      this.bindResize(this.resizeHandle);
    if (!(this.options.mobile && !this.options.utility))
      this.bindDrag(this.options.dragAnywhere || !this.titlebar ? this.element : this.titlebar);
    if (this.options.appStyles && this.bodyHost?.shadowRoot) {
      this.bodyStyles = stylesFor(this.options.appStyles);
      this.bodyHost.shadowRoot.adoptedStyleSheets = [
        ...this.bodyStyles,
        ...this.bodyHost.shadowRoot.adoptedStyleSheets,
      ];
    }
  }

  private bindDrag(source: HTMLElement | null): void {
    if (!source) return;
    this.listen(source, "pointerdown", (event) => {
      const target = event.target as Element;
      if (
        !this.options.dragAnywhere &&
        target.closest("yore-close,yore-minimize,yore-maximize,yore-collapse")
      )
        return;
      if (target.closest(WINDOW_DRAG_BLOCK_SELECTOR)) return;
      // A titlebar drag moves the window without becoming the focused
      // control.  Preventing the pointer's focus default preserves the
      // active field/button just as the legacy drag gesture did; the
      // threshold below still lets document-title clicks open their menu.
      event.preventDefault();
      const pointer = event as PointerEvent;
      this.pendingDrag = {
        pointerId: pointer.pointerId,
        x: pointer.clientX,
        y: pointer.clientY,
        frame: frameOf(this.element),
      };
    });
    this.listen(this.element, "pointermove", (event) => {
      const pointer = event as PointerEvent;
      if (!this.drag) {
        const pending = this.pendingDrag;
        if (!pending || pending.pointerId !== pointer.pointerId) return;
        const deltaX = pointer.clientX - pending.x;
        const deltaY = pointer.clientY - pending.y;
        if (!windowDragStarted(deltaX, deltaY)) return;
        this.pendingDrag = null;
        this.drag = pending;
        this.element.style.transition = "none";
        this.element.classList.add("dragging");
        document.documentElement.classList.add("yore-window-dragging");
        this.eventSink({
          type: "drag-start",
          gesture: {
            pointer: { x: pending.x, y: pending.y },
            frame: pending.frame,
          },
        });
        this.element.setPointerCapture?.(pointer.pointerId);
      }
      if (this.drag.pointerId !== pointer.pointerId) return;
      const shouldSnap = !!this.snapSource?.();
      const dx = pointer.clientX - this.drag.x;
      const dy = pointer.clientY - this.drag.y;
      const rawLeft = this.drag.frame.left + (shouldSnap ? snapWithElastic(dx, 10).eased : dx);
      const rawTop = this.drag.frame.top + (shouldSnap ? snapWithElastic(dy, 10).eased : dy);
      const next = this.dragClamp?.(rawLeft, rawTop) ?? { left: rawLeft, top: rawTop };
      setGeometry(this.element, next);
      this.eventSink({
        type: "drag-move",
        gesture: {
          frame: frameOf(this.element),
          delta: { x: next.left - this.drag.frame.left, y: next.top - this.drag.frame.top },
        },
      });
      event.preventDefault();
    });
    this.listen(this.element, "pointerup", (event) => {
      const pointer = event as PointerEvent;
      if (this.pendingDrag?.pointerId === pointer.pointerId) {
        this.pendingDrag = null;
        return;
      }
      if (!this.drag) return;
      if (this.drag.pointerId !== pointer.pointerId) return;
      const current = frameOf(this.element);
      const next = this.snapSource?.()
        ? { left: snapToCell(current.left, 10), top: snapToCell(current.top, 10) }
        : current;
      setGeometry(this.element, next);
      this.drag = null;
      this.element.style.transition = "";
      this.element.classList.remove("dragging");
      this.element.classList.add("settling");
      document.documentElement.classList.remove("yore-window-dragging");
      this.element.classList.remove("snapped");
      delete this.element.dataset.snapRegion;
      setTimeout(() => this.element.classList.remove("settling"), 200);
      this.eventSink({ type: "drag-end", gesture: { frame: frameOf(this.element) } });
      this.eventSink({ type: "geometry-settled", frame: frameOf(this.element) });
      this.element.releasePointerCapture?.(pointer.pointerId);
    });
    this.listen(this.element, "pointercancel", (event) => {
      const pointer = event as PointerEvent;
      if (this.pendingDrag?.pointerId === pointer.pointerId) this.pendingDrag = null;
      if (this.drag?.pointerId !== pointer.pointerId) return;
      this.drag = null;
      this.element.style.transition = "";
      this.element.classList.remove("dragging");
      document.documentElement.classList.remove("yore-window-dragging");
      const frame = frameOf(this.element);
      this.eventSink({ type: "drag-end", gesture: { frame } });
      this.eventSink({ type: "geometry-settled", frame });
    });
  }

  private bindResize(handle: HTMLElement): void {
    this.listen(handle, "pointerdown", (event) => {
      const pointer = event as PointerEvent;
      this.resize = { x: pointer.clientX, y: pointer.clientY, frame: frameOf(this.element) };
      const content = this.measureContentMin();
      const minWidth =
        this.options.minWidth === "content" ? content.width : (this.options.minWidth ?? 220);
      const minHeight =
        this.options.minHeight === "content" ? content.height : (this.options.minHeight ?? 60);
      let aspect: { ratio: number; chromeWidth: number; chromeHeight: number } | null = null;
      if (this.options.aspectBody && !this.options.resizeY) {
        const [width, height] = this.options.aspectBody.split("/").map(Number);
        if (width > 0 && height > 0)
          aspect = {
            ratio: height / width,
            chromeWidth: this.resize.frame.width - (this.bodyHost?.offsetWidth ?? 0),
            chromeHeight: this.resize.frame.height - (this.bodyHost?.offsetHeight ?? 0),
          };
      }
      this.resizeMetrics = { minWidth, minHeight, aspect };
      this.eventSink({ type: "resize-start", gesture: { frame: this.resize.frame } });
      handle.setPointerCapture?.(pointer.pointerId);
      event.preventDefault();
    });
    this.listen(handle, "pointermove", (event) => {
      if (!this.resize) return;
      const pointer = event as PointerEvent;
      const metrics = this.resizeMetrics!;
      const cell = this.snapSource?.() ? 10 : 0;
      const dx = this.options.resizeY
        ? 0
        : cell
          ? snapWithElastic(pointer.clientX - this.resize.x, cell).eased
          : pointer.clientX - this.resize.x;
      const dy = cell
        ? snapWithElastic(pointer.clientY - this.resize.y, cell).eased
        : pointer.clientY - this.resize.y;
      const width = Math.max(metrics.minWidth, this.resize.frame.width + dx);
      const height = metrics.aspect
        ? Math.round((width - metrics.aspect.chromeWidth) * metrics.aspect.ratio) +
          metrics.aspect.chromeHeight
        : Math.max(metrics.minHeight, this.resize.frame.height + dy);
      setGeometry(this.element, { width, height });
      if (this.options.resizeY && this.bodyHost)
        this.bodyHost.style.height = `${height - (this.titlebar?.offsetHeight ?? 0)}px`;
      this.eventSink({ type: "resize-move", gesture: { frame: frameOf(this.element) } });
      event.preventDefault();
    });
    this.listen(handle, "pointerup", (event) => {
      if (!this.resize) return;
      this.resize = null;
      this.resizeMetrics = null;
      this.element.classList.add("settling");
      this.element.classList.remove("snapped");
      delete this.element.dataset.snapRegion;
      setTimeout(() => this.element.classList.remove("settling"), 200);
      this.eventSink({ type: "resize-end", gesture: { frame: frameOf(this.element) } });
      this.eventSink({ type: "geometry-settled", frame: frameOf(this.element) });
      handle.releasePointerCapture?.((event as PointerEvent).pointerId);
    });
  }

  private measureContentMin(): { width: number; height: number } {
    const body = this.bodyHost;
    if (!body) return { width: 220, height: 60 };
    const previous = {
      bodyWidth: body.style.width,
      bodyHeight: body.style.height,
      frameWidth: this.element.style.width,
      frameHeight: this.element.style.height,
    };
    body.style.width = "min-content";
    body.style.height = "min-content";
    this.element.style.width = "min-content";
    this.element.style.height = "min-content";
    const result = { width: this.element.offsetWidth, height: this.element.offsetHeight };
    body.style.width = previous.bodyWidth;
    body.style.height = previous.bodyHeight;
    this.element.style.width = previous.frameWidth;
    this.element.style.height = previous.frameHeight;
    return result;
  }

  private listen<T extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: T,
    listener: (event: HTMLElementEventMap[T]) => void,
  ): void {
    target.addEventListener(type, listener as EventListener);
    this.listeners.push(() => target.removeEventListener(type, listener as EventListener));
  }

  command(command: WindowFrameCommand): WindowFrameCommandResult {
    switch (command.type) {
      case "configure":
        setIdentity(this.element, command.identity);
        return { type: "none" };
      case "set-appearance":
        setAppearance(this.element, command.appearance);
        return { type: "none" };
      case "set-owner":
        // Ownership is resolved by the DOM renderer, which has the mounted
        // semantic-id → native-node table. This attachment only accepts the
        // command as part of the closed frame protocol.
        return { type: "none" };
      case "detach":
        return { type: "none" };
      case "reveal":
        if (!command.sheetOwnsAppear || this.element.classList.contains("fade-in"))
          void this.element.offsetWidth;
        this.element.classList.add("visible");
        return { type: "none" };
      case "set-geometry":
        this.cancelMotion();
        setGeometry(this.element, command.geometry);
        return { type: "none" };
      case "move-to":
        return {
          type: "completion",
          completion: this.moveTo(command.left, command.top, command.durationMs),
        };
      case "read-frame":
        return { type: "frame", frame: frameOf(this.element) };
      case "read-state":
        return { type: "state", state: frameState(this.element) };
      case "set-geometry-persistence-key":
        windowHandle(this.element).setGeomKey(command.key);
        return { type: "none" };
      case "set-paper-color":
        setPaperColor(this.element, command.colorId);
        return { type: "none" };
      case "read-paper-color":
        return { type: "paper-color", colorId: this.element.dataset.color ?? null };
      case "set-paper-palette":
        setPaperPalette(this.element, command.palette);
        return { type: "none" };
      case "read-pinned":
        return { type: "pinned", pinned: this.element.hasAttribute("sticky") };
      case "set-pinned":
        this.element.toggleAttribute("sticky", command.pinned);
        this.element.toggleAttribute("no-task-button", command.pinned);
        return { type: "none" };
      case "on-context-menu":
        return {
          type: "dispose",
          dispose: windowHandle(this.element).onContextMenu(command.handler),
        };
      case "set-visibility":
        this.element.classList.toggle("visible", command.visible);
        return { type: "none" };
      case "set-title":
        this.element.setAttribute("label", command.title ?? "");
        if (this.titleLabel) setLeadingLabel(this.titleLabel, command.title ?? "");
        return { type: "none" };
      case "set-key-handler":
        windowHandle(this.element).setKeyHandler(command.handler);
        this.eventSink({ type: "intent", intent: { type: "key-handler-changed" } });
        return { type: "none" };
      case "begin-title-edit":
        return { type: "title-edit", dispose: this.beginTitleEdit(command.edit) };
      case "set-body-size": {
        if (!(command.width > 0) || !(command.height > 0) || !this.bodyHost)
          return { type: "none" };
        for (let pass = 0; pass < 4; pass++) {
          const style = getComputedStyle(this.bodyHost);
          const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
          const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
          const dw = command.width - (this.bodyHost.clientWidth - padX);
          const dh = command.height - (this.bodyHost.clientHeight - padY);
          if (Math.abs(dw) < 0.5 && Math.abs(dh) < 0.5) break;
          setGeometry(this.element, {
            width: Math.round(this.element.offsetWidth + dw),
            height: Math.round(this.element.offsetHeight + dh),
          });
        }
        return { type: "none" };
      }
      case "activate":
        this.eventSink({ type: "intent", intent: { type: "activate" } });
        return { type: "none" };
      case "set-active":
        this.element.classList.toggle("active", command.active);
        return { type: "none" };
      case "toggle-collapse":
        this.toggleCollapse();
        return { type: "none" };
      case "set-drag-clamp":
        this.dragClamp = command.clamp;
        return { type: "none" };
      case "set-snap-to-grid":
        this.snapSource = command.source;
        return { type: "none" };
    }
  }

  private toggleCollapse(): void {
    const body = this.bodyHost;
    if (!body) return;
    const collapsed = this.element.classList.contains("collapsed");
    this.collapseDispose?.();
    this.collapseDispose = null;
    const titlebarHeight = this.titlebar?.getBoundingClientRect().height ?? 0;
    const borders = this.element.offsetHeight - this.element.clientHeight;
    const collapsedHeight = titlebarHeight + borders;
    const hadHeight = this.element.style.height !== "";
    if (collapsed) {
      this.element.classList.remove("collapsed");
      const stored = parseFloat(this.element.dataset.collapsedFromHeight ?? "");
      const target = stored ? Math.max(0, stored - collapsedHeight) : body.scrollHeight;
      body.style.height = "0px";
      void body.offsetHeight;
      body.style.transition = "height 0.15s ease";
      body.style.height = `${target}px`;
      if (hadHeight) {
        this.element.style.transition = "height 0.15s ease";
        setGeometry(this.element, { height: stored || collapsedHeight + target });
        delete this.element.dataset.collapsedFromHeight;
      }
      let dispose: () => void = () => {};
      const onEnd = (event: TransitionEvent) => {
        if (event.propertyName !== "height") return;
        body.style.removeProperty("height");
        body.style.removeProperty("transition");
        dispose();
        this.collapseDispose = null;
        this.element.style.removeProperty("transition");
      };
      body.addEventListener("transitionend", onEnd);
      dispose = () => body.removeEventListener("transitionend", onEnd);
      this.collapseDispose = dispose;
      return;
    }
    const fullHeight = this.element.offsetHeight;
    const oldHeight = body.offsetHeight;
    body.style.height = `${oldHeight}px`;
    void body.offsetHeight;
    this.element.classList.add("collapsed");
    body.style.transition = "height 0.15s ease";
    body.style.height = "0px";
    if (hadHeight) {
      this.element.dataset.collapsedFromHeight = String(fullHeight);
      this.element.style.transition = "height 0.15s ease";
      setGeometry(this.element, { height: collapsedHeight });
    }
    let dispose: () => void = () => {};
    const onEnd = (event: TransitionEvent) => {
      if (event.propertyName !== "height") return;
      body.style.removeProperty("transition");
      dispose();
      this.collapseDispose = null;
      this.element.style.removeProperty("transition");
    };
    body.addEventListener("transitionend", onEnd);
    dispose = () => body.removeEventListener("transitionend", onEnd);
    this.collapseDispose = dispose;
  }

  private moveTo(left: number, top: number, durationMs: number): Promise<void> {
    const duration = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
    if (duration === 0) {
      this.cancelMotion();
      setGeometry(this.element, { left, top });
      return Promise.resolve();
    }
    this.cancelMotion();
    const generation = ++this.motionGeneration;
    const previous = this.element.style.getPropertyValue("transition");
    this.motionPreviousTransition = previous;
    this.element.style.setProperty(
      "transition",
      `left ${duration}ms ease-in-out, top ${duration}ms ease-in-out`,
    );
    requestAnimationFrame(() => {
      if (this.motionGeneration === generation) setGeometry(this.element, { left, top });
    });
    return new Promise((resolve) => {
      setTimeout(() => {
        if (this.motionGeneration !== generation) {
          resolve();
          return;
        }
        this.element.style.setProperty("transition", previous);
        this.motionPreviousTransition = null;
        resolve();
      }, duration + 30);
    });
  }

  private cancelMotion(): void {
    this.motionGeneration++;
    if (this.motionPreviousTransition !== null) {
      this.element.style.setProperty("transition", this.motionPreviousTransition);
      this.motionPreviousTransition = null;
    }
  }

  private beginTitleEdit(edit: WindowFrameTitleEdit): () => void {
    this.titleEditDispose?.();
    if (!this.titleLabel) return () => {};
    const prior = this.titleLabel.textContent ?? "";
    let done = false;
    this.titleLabel.textContent = edit.initial;
    this.titleLabel.setAttribute("contenteditable", "plaintext-only");
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      this.titleLabel!.removeAttribute("contenteditable");
      const value = this.titleLabel!.textContent?.trim() ?? "";
      this.titleLabel!.textContent = commit ? value : prior;
      this.titleEditDispose = null;
      if (commit) edit.onCommit(value);
      else edit.onCancel();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    };
    const blur = () => finish((this.titleLabel!.textContent ?? "").trim() !== edit.initial);
    this.titleLabel.addEventListener("keydown", key);
    this.titleLabel.addEventListener("blur", blur);
    this.titleLabel.focus();
    const dispose = () => {
      this.titleLabel?.removeEventListener("keydown", key);
      this.titleLabel?.removeEventListener("blur", blur);
      finish(false);
    };
    this.titleEditDispose = dispose;
    return dispose;
  }

  dispose(): void {
    this.cancelMotion();
    this.pendingDrag = null;
    this.drag = null;
    document.documentElement.classList.remove("yore-window-dragging");
    this.titleEditDispose?.();
    this.collapseDispose?.();
    for (const dispose of this.listeners.splice(0)) dispose();
    if (this.bodyHost?.shadowRoot && this.bodyStyles.length > 0) {
      this.bodyHost.shadowRoot.adoptedStyleSheets =
        this.bodyHost.shadowRoot.adoptedStyleSheets.filter(
          (sheet) => !this.bodyStyles.includes(sheet),
        );
    }
    this.bodyStyles = [];
  }
}
