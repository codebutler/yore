// Renderer-owned mechanics for a semantic application-window attachment.
// The widget tree supplies the frame's semantic children; this module only
// decorates those nodes.

import type {
  WindowFrameCommand,
  WindowFrameCommandResult,
  WindowFrameAppearance,
  WindowFrameAuthoredGeometry,
  WindowFrameEventSink,
  WindowFrameGeometry,
  WindowFrameIdentity,
  WindowFrameOptions,
  WindowFramePaperAppearance,
  WindowFrameProjectionInput,
  PreparedWindowFrameProjection,
  WindowFramePositionClamp,
  WindowFrameRect,
  WindowFrameTitleEdit,
} from "./window-frame-contract.ts";
import {
  normalizeWindowFrameGeometry,
  resolveWindowFrameLength,
  validateWindowFrameBodySize,
} from "./window-frame-contract.ts";
import { windowFramePartPresentation } from "./window-frame-contract.ts";
import { snapToCell, snapWithElastic } from "./window-frame-math.ts";
import { windowHandle, type WindowHandle } from "../window.ts";
import { windowHostOf } from "../compositor.ts";

import {
  FRAME_DEFAULTS,
  FRAME_EDGE,
  FRAME_SHADOW,
  FRAME_CONTROL_PATHS,
  FRAME_CONTROL_RULE,
  FRAME_INACTIVE_PAINT,
  FRAME_INACTIVE_OPACITY,
  FRAME_RESIZE_GRIP,
  WINDOW_BODY_VIEWPORT_LAYOUT,
} from "./frame-defaults.ts";
import {
  WINDOW_BODY_HOST_CLASS,
  WINDOW_BODY_HOST_SELECTOR,
  WINDOW_CONTROL_HOST_SELECTOR,
} from "./host-classes.ts";
import { Z_LAYERS } from "../z-bands.ts";

export { WINDOW_BODY_HOST_CLASS, WINDOW_BODY_HOST_SELECTOR } from "./host-classes.ts";

const frameMask = (path: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${path}"/></svg>`)}`;

/** Native descendants that always own pointer interaction instead of starting
 * a window drag. Document titles deliberately are not in this list: their
 * click-versus-drag intent is resolved by the movement threshold below. */
export const WINDOW_DRAG_BLOCK_SELECTOR =
  "input,textarea,button,select,[contenteditable],.yore-resize,[data-no-drag]";

export const WINDOW_DRAG_START_DISTANCE = 4;

export function windowDragStarted(deltaX: number, deltaY: number): boolean {
  return Math.hypot(deltaX, deltaY) >= WINDOW_DRAG_START_DISTANCE;
}

/** Titlebar pointerdown preventDefault() keeps the body field focused, but it
 * also suppresses the browser click. A press that never crossed the drag
 * threshold has to synthesize that click on pointerup so document menus open. */
export function shouldDispatchDocumentTitleClick(input: {
  readonly pending: boolean;
  readonly dragging: boolean;
  readonly eventType: string;
}): boolean {
  return input.pending && !input.dragging && input.eventType === "pointerup";
}

export function documentTitleFromDragTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const title = target.closest<HTMLElement>("[data-document-title]");
  if (!title || title.querySelector(".yore-title-label[contenteditable]")) return null;
  return title;
}

const DOCUMENT_TITLE_MULTI_CLICK_MS = 400;

export function documentTitleContainsPoint(
  title: Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom">,
  point: { readonly clientX: number; readonly clientY: number },
): boolean {
  return (
    point.clientX >= title.left &&
    point.clientX <= title.right &&
    point.clientY >= title.top &&
    point.clientY <= title.bottom
  );
}

export function documentTitleClickDetail(
  previous: { readonly timeStamp: number } | null,
  timeStamp: number,
): number {
  return previous && timeStamp - previous.timeStamp <= DOCUMENT_TITLE_MULTI_CLICK_MS ? 2 : 1;
}

/** Mouse pointerup can be lost (release off-window before capture, a
 *  rebind mid-press). A later hover must not inherit that armed gesture. */
export function windowDragMouseReleased(pointer: {
  readonly pointerType: string;
  readonly buttons: number;
}): boolean {
  return pointer.pointerType === "mouse" && pointer.buttons === 0;
}

export const WINDOW_FRAME_CSS = `
/* A window arrives tipped slightly back (hinged on its top edge, bottom
 * away from the viewer) and clear, settling flat as it fills in; it leaves
 * the same way in reverse. The transition in force is the one on the state
 * being entered: leaving (.visible removed) runs at 0.25s, arriving at 0.5s.
 * Keep in step with WINDOW_FADE_{IN,OUT}_MS in sdk/platform/compositor.ts
 * and window-effects-fade.ts, which draw the same picture under
 * html-in-canvas hosts (where CSS on the frame never reaches the screen). */
.yore-window.fade-in {
  opacity: 0;
  transform-origin: 50% 0;
  transform: perspective(1200px) rotateX(-6deg);
  transition: opacity 0.25s ease, transform 0.25s ease, background 0.2s ease;
}
.yore-window.fade-in.visible {
  opacity: 1;
  transform: perspective(1200px) rotateX(0deg);
  transition: opacity 0.5s ease, transform 0.5s ease, background 0.2s ease;
}
.yore-window.fade-in.visible:not(.active) {
  opacity: ${FRAME_INACTIVE_OPACITY};
}
.yore-window.minimized {
  /* !important: the frame's display:flex is set INLINE at construction
   * (flexCol), so a plain display:none here silently loses — a window
   * mounted with minimized:true (Amp's Sequencer) rendered visible while
   * carrying the class. Classic yore-window had no inline display, so its
   * plain rule worked; here the override is mandatory. */
  display: none !important;
}
/* A live consumer (a taskbar preview) is showing this off-desktop window: the
 * compositor keeps it laid out so it can rasterize. It stays out of the screen
 * composite, inert, and unhittable. Minimized only: a window on another virtual
 * desktop has no taskbar button, so nothing can preview it. */
.yore-window.minimized.yore-host-live {
  display: flex !important;
}
.yore-window.settling {
  transition:
    transform 0.16s cubic-bezier(0.2, 0.85, 0.3, 1),
    width 0.16s cubic-bezier(0.2, 0.85, 0.3, 1),
    opacity 0.5s ease;
}
.yore-window:not(.active) .yore-titlebar {
  background: rgb(${FRAME_INACTIVE_PAINT.background.rgb.join(" ")} / ${FRAME_INACTIVE_PAINT.background.opacity}) !important;
}
.yore-window:not(.active) .yore-title {
  background: rgb(${FRAME_INACTIVE_PAINT.background.rgb.join(" ")} / ${FRAME_INACTIVE_PAINT.background.opacity}) !important;
}
[data-document-title]:has(.yore-title-label[contenteditable]) {
  /* Rename mode is text editing, not a menu affordance. Preserve the classic
   * behavior by suppressing document-title hover/press washes until editing
   * ends, while leaving the ordinary title background intact. */
  --yore-hover-background: var(--bg-button) !important;
  --yore-pressed-background: var(--bg-button) !important;
}
.yore-window[data-dirty] .yore-close:active {
  background: color-mix(in srgb, rgb(200, 60, 60) 38%, var(--bg-button)) !important;
}
.yore-window[data-dirty] .yore-close {
  /* WinButton supplies the neutral fill inline, so the semantic dirty state
   * must win that declaration while leaving clean close buttons untouched. */
  background: color-mix(in srgb, rgb(200, 60, 60) 28%, var(--bg-button)) !important;
}
.yore-window[data-dirty] .yore-close::after {
  background-color: rgb(200, 60, 60);
}
:is(.yore-close, .yore-minimize, .yore-maximize, .yore-collapse)::after,
:is(.yore-close, .yore-minimize, .yore-maximize, .yore-collapse)::before {
  content: "";
  position: absolute;
  opacity: 0;
  transition: opacity 0.15s ease;
}
:is(.yore-close, .yore-minimize, .yore-maximize, .yore-collapse):hover::after {
  opacity: 1;
}
.yore-close::after {
  inset: 0;
  background-color: rgb(var(--c-fg));
  mask: url("${frameMask(FRAME_CONTROL_PATHS.close)}") center/contain no-repeat;
  -webkit-mask: url("${frameMask(FRAME_CONTROL_PATHS.close)}") center/contain no-repeat;
}
.yore-minimize::after {
  left: ${FRAME_CONTROL_RULE.inset}px;
  right: ${FRAME_CONTROL_RULE.inset}px;
  bottom: 1px;
  height: ${FRAME_CONTROL_RULE.thickness}px;
  background: currentColor;
}
.yore-maximize::after {
  inset: 1px;
  background-color: currentColor;
  mask: url("${frameMask(FRAME_CONTROL_PATHS.maximize)}") center/contain no-repeat;
  -webkit-mask: url("${frameMask(FRAME_CONTROL_PATHS.maximize)}") center/contain no-repeat;
}
.yore-collapse::after {
  left: ${FRAME_CONTROL_RULE.inset}px;
  right: ${FRAME_CONTROL_RULE.inset}px;
  top: 50%;
  height: ${FRAME_CONTROL_RULE.thickness}px;
  background: currentColor;
  transform: translateY(-50%);
}
.yore-window.collapsed .yore-collapse::after {
  display: none;
}
.yore-window.collapsed .yore-collapse::before {
  left: ${FRAME_CONTROL_RULE.inset}px;
  right: ${FRAME_CONTROL_RULE.inset}px;
  top: 50%;
  height: ${FRAME_CONTROL_RULE.thickness}px;
  background: transparent;
  transform: translateY(-50%);
  box-shadow: 0 -${FRAME_CONTROL_RULE.collapsedOffset}px 0 currentColor, 0 ${FRAME_CONTROL_RULE.collapsedOffset}px 0 currentColor;
}
.yore-window.collapsed .yore-collapse:hover::before {
  opacity: 1;
}
.yore-window.collapsed .yore-resize,
.yore-window.maximized .yore-resize {
  display: none;
}
.yore-window.maximized {
  border-width: 0 !important;
  box-shadow: none !important;
}
.yore-window.maximized > ${WINDOW_BODY_HOST_SELECTOR}::after {
  content: none;
}

/* Accepted frame state derives the generic hidden/muted part presentation
 * shared with retained layout and semantic eligibility. These private markers
 * realize that projection above authored inline display/pointer paint. Paper
 * color/stripe rules below remain DOM presentation debt for the next paired
 * paint slice. Its shadow scrollbar half remains in app-styles.ts. */
[data-yore-frame-projected-hidden] {
  display: none !important;
}
[data-yore-frame-projected-muted] {
  opacity: 0 !important;
  pointer-events: none !important;
}
/* Close glyph recolor (accent, not --c-fg) — the box border/fill are set
 * inline above; the glyph itself is the close control's pseudo-element
 * mask, which CSS must own. Not .active-dependent, but co-located with the
 * rest of the paper block; wins over the base rule by source order (same
 * specificity, no !important needed since neither side is inline). */
.yore-window[skin="paper"] .yore-close::after {
  background-color: rgb(var(--c-accent));
}
/* Active titlebar: punch the stripe pattern up from 0.25 to 0.5 so the
 * accent reads as a clearly colored header strip. Both properties are set
 * inline at construction (the default 0.25 stripe + the accent border-
 * bottom), so overriding them for the active+paper case needs !important —
 * same reasoning as the general inactive-titlebar
 * {background: none !important}" rule above. */
.yore-window[skin="paper"].active .yore-titlebar {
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
.yore-window[skin="paper"] .yore-title {
    background: color-mix(in srgb, rgb(var(--c-accent)) 28%, black) !important;
    color: color-mix(in srgb, rgb(var(--c-accent)) 60%, white) !important;
  }
  .yore-window[skin="paper"] .yore-close {
    background: color-mix(in srgb, rgb(var(--c-accent)) 28%, black) !important;
  }
}
/* Client-side-decorated guest surface (a wayland CSD app — e.g. a GTK
 * headerbar window). The guest draws its OWN frame, rounded corners, and
 * drop shadow inside its buffer (which carries transparent margins), so the
 * host window must contribute no chrome — the background/border/box-shadow
 * would otherwise show through those transparent margins as a white "double
 * frame" around the guest window. The wayland compositor shell tags the
 * mounted window POST-mount (sdk/lib/linux/internal/wayland-window-host.ts adds .wl-csd),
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
.yore-window.wl-csd .yore-titlebar {
  display: none !important;
}
/* Late CSD flip (geometry insets after an SSD mount) must also drop pc's
 * resize grip — it is created at mount when noResize is false. */
.yore-window.wl-csd .yore-resize {
  display: none !important;
}
/* Bottom accent is a body ::after so it paints above full-bleed content
 * (Stickies' ruled textarea) and overflow still clips it on collapse.
 * CSD and mobile have to kill the overlay, not a body background. */
${WINDOW_BODY_HOST_SELECTOR}::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: var(--yore-frame-edge-width);
  background: var(--yore-frame-edge-color);
  pointer-events: none;
  z-index: 1;
}
.yore-window.wl-csd > ${WINDOW_BODY_HOST_SELECTOR}::after {
  content: none;
}
/* The accent is frame chrome: a printed window body is content only. */
@media print {
  ${WINDOW_BODY_HOST_SELECTOR}::after {
    content: none;
  }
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
   sheet keeps the leftover app-body half — paper scrollbars and
   touch-target toolbar/statusbar sizing for legacy class hosts). */
/* !important: the titlebar's display:flex comes from .flexRow() at
 * construction (inline) — same reasoning as the paper-skin titlebar-hide
 * rule above — so a plain display:none here would never win. Applied to
 * the resize handle too for the same inline-style-precedence safety.
 * Dialogs are excluded IN THE SELECTOR: classic yore-dialog.css re-showed
 * the dialog titlebar (the close X is the primary touch dismissal) by
 * out-specifying a plain hide rule, but specificity can't beat this
 * !important — so the exception moves into the hide itself and the
 * dialog titlebar simply keeps its inline display:flex. */
html.mobile .yore-window:not(.yore-dialog) > .yore-titlebar {
  display: none !important;
}
html.mobile .yore-window > .yore-resize {
  display: none !important;
}
/* border/box-shadow are committed INLINE at construction (this.border(...)/
 * this.shadow(...) above) — same reasoning as the wl-csd !important block
 * above. */
html.mobile .yore-window {
  border-width: 0 !important;
  box-shadow: none !important;
}
html.mobile .yore-window > ${WINDOW_BODY_HOST_SELECTOR}::after {
  content: none;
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
.yore-window[group]:not([group-lead]) .yore-close,
.yore-window[group]:not([group-lead]) .yore-minimize,
.yore-window[group]:not([group-lead]) .yore-maximize {
  display: none;
}
.yore-window[group]:not([group-lead])[independent-close] .yore-close {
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
 * Dialogs (sdk/system/dialog.js's alert/confirm/prompt/custom) and the Run launcher
 * (shell/run-dialog.js) are mountWindow windows tagged .yore-dialog / .yore-run-
 * dialog on the light-DOM .yore-window frame — the body content (message,
 * buttons) is built as sdk/gui toolkit widgets with every visual property a
 * fluent call (see sdk/system/dialog.js's header), so only the FRAME rules below —
 * chrome selectors no widget call can reach — survive. Sizing: shrink-to-fit
 * (noResize) but clamped so alerts aren't too narrow and long messages don't
 * run edge-to-edge. The file picker widens this via
 * .yore-window.yore-file-picker-dialog in css/yore-file-picker-dialog.css. */
.yore-window.yore-dialog {
  min-width: 280px;
  max-width: 440px;
  max-height: calc(100vh - 32px);
}

/* A resizable dialog (customDialog's \`resize\` option) opens at the size it
 * asked for and keeps whatever the grip gives it: no alert-sized cap, and a
 * body that lays out as a column so its content can fill the frame. */
.yore-window.yore-dialog.yore-dialog-resizable {
  max-width: none;
  max-height: calc(100vh - 32px);
}
.yore-window.yore-dialog-resizable .yore-window-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
html.mobile .yore-window.yore-dialog.yore-dialog-resizable {
  width: auto;
  height: auto;
  min-width: 0;
  min-height: 0;
}

/* No roll-up affordance on a dialog — the frame always stamps a
 * .yore-collapse button, so suppress it. Close is the only chrome button
 * (minimize/maximize are suppressed at mount via noMinimize/noMaximize). */
.yore-window.yore-dialog .yore-collapse { display: none; }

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
.yore-window.yore-dialog:not(.active) .yore-titlebar,
.yore-window.yore-run-dialog:not(.active) .yore-titlebar {
  background: repeating-linear-gradient(
    0deg, transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px
  ) !important;
}
.yore-window.yore-dialog:not(.active) .yore-title,
.yore-window.yore-run-dialog:not(.active) .yore-title { background: var(--bg-button) !important; }

/* Mobile: dialogs become full-screen windows — phone-sized screens have no
 * room for a centered popover that's smaller than the viewport. The dialog
 * itself spans edge-to-edge with the buttons pinned to the bottom (the
 * button-row metrics are set inline by the toolkit widgets — see
 * sdk/system/dialog.js's mobile branch — so only the frame/titlebar/close overrides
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
html.mobile .yore-dialog .yore-titlebar {
  height: 44px !important;
  padding: 0 8px !important;
  flex: 0 0 auto;
}
html.mobile .yore-dialog .yore-title {
  font-size: 16px;
  height: auto !important;
  line-height: 1.2 !important;
  padding: 4px 12px !important;
}
/* Touch-first: the X is the primary dismissal (no Esc / backdrop), so
 * enlarge the shared close button to a 36px tap target and force the glyph
 * visible (no hover on touch). */
html.mobile .yore-dialog .yore-close {
  width: 36px !important;
  height: 36px !important;
  left: 6px !important;
  border-color: rgb(var(--c-accent) / 0.35);
}
html.mobile .yore-dialog .yore-close::after {
  inset: 9px;
  opacity: 1;
}
`;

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
        ".yore-window, #yore-taskbar, #yore-start-menu, .yore-desktop-icon, .yore-surface, .yore-context-menu, .yore-popup, dialog.yore-dialog-sheet, .yore-dialog-sheet-dim",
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

function frameOf(element: HTMLElement): WindowFrameRect {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

/** Authored window layout box. `getBoundingClientRect` goes stale while a
 *  host is skipped for wobble (the hit-test transform stops updating), and
 *  drag-end snap would then write the start position back. */
function layoutFrameOf(element: HTMLElement): WindowFrameRect {
  return windowHandle(element).frame();
}

function authoredLength(value: string): WindowFrameAuthoredGeometry["left"] {
  const source = value.trim();
  if (source === "") return null;
  const suffix = source.endsWith("%") ? "%" : source.endsWith("px") ? "px" : null;
  if (suffix === null) throw new Error(`Unsupported authored frame length: ${source}`);
  const number = Number(source.slice(0, -suffix.length));
  if (!Number.isFinite(number)) throw new Error(`Invalid authored frame length: ${source}`);
  return suffix === "%" ? { unit: "percent", value: number } : number;
}

function authoredGeometry(element: HTMLElement): WindowFrameAuthoredGeometry {
  const zIndex = element.style.zIndex.trim();
  const parsedZ = zIndex === "" ? null : Number(zIndex);
  if (parsedZ !== null && (!Number.isFinite(parsedZ) || !Number.isInteger(parsedZ)))
    throw new Error(`Invalid authored frame z-index: ${zIndex}`);
  return {
    left: authoredLength(element.style.left),
    top: authoredLength(element.style.top),
    width: authoredLength(element.style.width),
    height: authoredLength(element.style.height),
    zIndex: parsedZ,
  };
}

function cssLength(value: WindowFrameGeometry["left"]): string {
  if (value === null || value === undefined) return "";
  return typeof value === "number" ? `${value}px` : `${value.value}%`;
}

function normalizeDomGeometry(
  element: HTMLElement,
  geometry: WindowFrameGeometry,
): WindowFrameGeometry {
  const normalized = normalizeWindowFrameGeometry(geometry);
  const containing = element.offsetParent ?? element.parentElement;
  const width = containing?.clientWidth ?? 0;
  const height = containing?.clientHeight ?? 0;
  resolveWindowFrameLength(normalized.left, width);
  resolveWindowFrameLength(normalized.top, height);
  resolveWindowFrameLength(normalized.width, width);
  resolveWindowFrameLength(normalized.height, height);
  return normalized;
}

function setGeometry(element: HTMLElement, geometry: WindowFrameGeometry): void {
  const normalized = normalizeDomGeometry(element, geometry);
  const frame: Record<string, string | number | null> = {};
  for (const key of ["left", "top", "width", "height"] as const) {
    if (!(key in normalized)) continue;
    const value = normalized[key];
    frame[key] = value === null ? null : typeof value === "number" ? value : cssLength(value);
  }
  if ("zIndex" in normalized) frame.zIndex = normalized.zIndex ?? null;
  windowHandle(element).setFrame(frame);
}

function setIdentity(element: HTMLElement, identity: WindowFrameIdentity): void {
  element.setAttribute("app", identity.app);
  if (identity.classNames) {
    for (const value of identity.classNames.split(/\s+/)) if (value) element.classList.add(value);
  }
  if (identity.instanceKey != null) element.dataset.instanceKey = String(identity.instanceKey);
  if (identity.trayId) element.dataset.trayId = identity.trayId;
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

function paperColor(value: WindowFramePaperAppearance["palette"]["paper"]): string {
  return `rgb(${value.rgb.join(" ")} / ${value.opacity})`;
}

function setPaperAppearance(
  element: HTMLElement,
  appearance: WindowFramePaperAppearance | undefined,
): void {
  if (!appearance) {
    delete element.dataset.color;
    for (const property of [
      "--c-accent",
      "--sticky-paper",
      "--sticky-ink",
      "--sticky-line-color",
      "--paper-thumb",
    ])
      element.style.removeProperty(property);
    return;
  }
  const { palette } = appearance;
  if (appearance.colorId === null) delete element.dataset.color;
  else element.dataset.color = appearance.colorId;
  element.style.setProperty("--c-accent", palette.accent.rgb.join(" "));
  element.style.setProperty("--sticky-paper", paperColor(palette.paper));
  element.style.setProperty("--sticky-ink", paperColor(palette.ink));
  element.style.setProperty("--sticky-line-color", paperColor(palette.lineColor));
  element.style.setProperty("--paper-thumb", paperColor(palette.thumb));
}

function frameHidesBodyEdge(element: HTMLElement, options: WindowFrameOptions): boolean {
  return (
    options.mobile === true ||
    element.classList.contains("wl-csd") ||
    document.documentElement.classList.contains("mobile")
  );
}

function paintBodyBottomEdge(body: HTMLElement, hidden: boolean): void {
  const edge = `rgb(var(--c-accent) / ${FRAME_EDGE.color.opacity})`;
  body.style.position = "relative";
  body.style.overflowX = WINDOW_BODY_VIEWPORT_LAYOUT.overflowX;
  body.style.overflowY = WINDOW_BODY_VIEWPORT_LAYOUT.overflowY;
  // Color/width stay on the host so FRAME_EDGE remains the source of truth;
  // the ::after overlay (WINDOW_FRAME_CSS) is what actually paints on top.
  body.style.setProperty("--yore-frame-edge-color", hidden ? "transparent" : edge);
  body.style.setProperty("--yore-frame-edge-width", hidden ? "0px" : `${FRAME_EDGE.width}px`);
}

/** The grip marks on every realized `window-resize` part — a live frame's
 *  handle and a `WindowFramePreview`'s alike. */
export function paintResizeGrip(handle: HTMLElement): void {
  handle.style.backgroundRepeat = "no-repeat";
  handle.style.backgroundPosition = "center";
  handle.style.backgroundImage = `light-dark(${FRAME_RESIZE_GRIP.light}, ${FRAME_RESIZE_GRIP.dark})`;
}

function setLeadingLabel(element: HTMLElement, value: string): void {
  const first = element.firstChild;
  if (first?.nodeType === Node.TEXT_NODE) first.nodeValue = value;
  else element.prepend(element.ownerDocument.createTextNode(value));
}

/** The private attachment held by an application-window renderer node. */
export class DomWindowFrameAttachment {
  private readonly listeners: Array<() => void> = [];
  private partListeners: Array<() => void> = [];
  private titlebar: HTMLElement | null = null;
  private titleLabel: HTMLElement | null = null;
  private resizeHandle: HTMLElement | null = null;
  private bodyHost: HTMLElement | null = null;
  private bodyAmbiguous = false;
  private titleEditDispose: (() => void) | null = null;
  private dragClamp: WindowFramePositionClamp | null = null;
  private snapSource: (() => boolean) | null = null;
  private lastTitleClick: { timeStamp: number } | null = null;
  private pendingDrag: {
    pointerId: number;
    x: number;
    y: number;
    frame: WindowFrameRect;
    title: HTMLElement | null;
  } | null = null;
  private drag: {
    pointerId: number;
    x: number;
    y: number;
    frame: WindowFrameRect;
  } | null = null;
  private resize: { x: number; y: number; frame: WindowFrameRect } | null = null;
  private collapseDispose: (() => void) | null = null;
  private collapseGeneration = 0;
  private collapsedExpandedHeight: string | null = null;
  private motionGeneration = 0;
  private motionPreviousTransition: string | null = null;
  private resizeMetrics: {
    minWidth: number;
    minHeight: number;
    maxWidth: number;
    maxHeight: number;
    aspect: { ratio: number; chromeWidth: number; chromeHeight: number } | null;
  } | null = null;
  /** Guest content-box limits (xdg min/max). 0 on an axis means unbounded. */
  private contentSizeLimits: {
    minWidth: number;
    minHeight: number;
    maxWidth: number;
    maxHeight: number;
  } | null = null;
  private frameProjectionIssuedRevision = 0;
  private frameProjectionAcceptedRevision = 0;
  private frameProjectionToken: object | null = null;
  private frameProjectionAcceptedState: WindowFrameProjectionInput["state"] | null = null;
  private appearancePending = true;
  private disposed = false;

  constructor(
    readonly element: HTMLElement,
    private readonly options: WindowFrameOptions,
    private readonly eventSink: WindowFrameEventSink,
  ) {
    ensureFrameStyles();
    (
      element as HTMLElement & {
        setContentSizeLimits?: (limits: DomWindowFrameAttachment["contentSizeLimits"]) => void;
      }
    ).setContentSizeLimits = (limits) => {
      this.contentSizeLimits = limits;
    };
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
      ["alwaysOnTop", "always-on-top"],
      ["noResize", "no-resize"],
      ["noClose", "no-close"],
      ["noMinimize", "no-minimize"],
      ["noMaximize", "no-maximize"],
      ["noTitlebar", "no-titlebar"],
      ["noActivate", "no-activate"],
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
    if (options.paper) element.setAttribute("skin", "paper");
    if (options.mobile) element.setAttribute("mobile", "");
    // A newly mounted frame is presentation-staged until reveal/admission.
    // Keep native descendants out of focus navigation during that interval.
    element.inert = true;
    element.style.position = "absolute";
    element.style.display = "flex";
    element.style.flexDirection = "column";
    element.style.boxSizing = FRAME_DEFAULTS.layout.boxSizing;
    element.style.overflowX = FRAME_DEFAULTS.layout.overflowX;
    element.style.overflowY = FRAME_DEFAULTS.layout.overflowY;
    for (const side of ["top", "right", "left"] as const)
      element.style.setProperty(
        `border-${side}`,
        `${FRAME_EDGE.width}px ${FRAME_EDGE.pattern} rgb(var(--c-accent) / ${FRAME_EDGE.color.opacity})`,
      );
    element.style.borderBottomWidth = "0";
    element.style.background = `var(--bg-${FRAME_DEFAULTS.paint.background.token})`;
    element.style.boxShadow = `${FRAME_SHADOW.offsetX}px ${FRAME_SHADOW.offsetY}px ${FRAME_SHADOW.blur}px rgb(var(--c-accent) / ${FRAME_SHADOW.color.opacity})`;
    const band = options.alwaysOnTop ? "alwaysOnTop" : "windowBase";
    element.style.zIndex = String(Z_LAYERS[band]);
    setGeometry(element, {
      left: options.left,
      top: options.top,
      width: options.width,
      height: options.height,
    });
    this.bindDragTracking();
  }

  applyPaperAppearance(appearance: WindowFramePaperAppearance | undefined): void {
    setPaperAppearance(this.element, appearance);
  }

  /** Bind semantic frame children after the parent's reconciliation pass. */
  bindChildren(
    children: ReadonlyMap<string, HTMLElement>,
    directBodies: readonly HTMLElement[],
  ): void {
    for (const dispose of this.partListeners.splice(0)) dispose();
    const oldBody = this.bodyHost;
    const oldTitleLabel = this.titleLabel;
    const nextBody = directBodies.length === 1 ? directBodies[0] : null;
    if (oldBody !== nextBody) {
      this.collapseGeneration++;
      this.collapseDispose?.();
      this.collapseDispose = null;
      if (oldBody) oldBody.inert = false;
    }
    const listenerStart = this.listeners.length;
    this.titlebar = children.get("window-titlebar") ?? null;
    this.titleLabel = children.get("window-title-label") ?? null;
    if (oldTitleLabel && oldTitleLabel !== this.titleLabel) this.titleEditDispose?.();
    this.resizeHandle = children.get("window-resize") ?? null;
    this.bodyAmbiguous = directBodies.length > 1;
    this.bodyHost = nextBody;
    if (this.bodyHost) {
      const viewport = WINDOW_BODY_VIEWPORT_LAYOUT;
      this.bodyHost.classList.add(WINDOW_BODY_HOST_CLASS);
      this.bodyHost.style.flex = `${viewport.grow} ${viewport.shrink} auto`;
      this.bodyHost.style.minWidth = `${viewport.minWidth.value}px`;
      this.bodyHost.style.minHeight = `${viewport.minHeight.value}px`;
      this.bodyHost.style.display = "flex";
      this.bodyHost.style.flexDirection = viewport.mode;
      this.bodyHost.inert = this.element.classList.contains("collapsed");
      if (this.bodyHost.inert) this.bodyHost.style.height = "0px";
      if (this.options.mobile) this.bodyHost.setAttribute("mobile", "");
      paintBodyBottomEdge(this.bodyHost, frameHidesBodyEdge(this.element, this.options));
    }
    if (!this.options.noActivate) {
      this.listen(this.element, "pointerdown", (event) => {
        const target = event.target as Element;
        if (!target.closest(WINDOW_CONTROL_HOST_SELECTOR))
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
        // Close carries its button's rect so the close effect can start there.
        this.eventSink({
          type: "intent",
          intent:
            intent === "close" ? { type: intent, anchor: frameOf(control) } : { type: intent },
        });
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
        if (!target.closest(`[data-document-title],${WINDOW_CONTROL_HOST_SELECTOR}`))
          this.eventSink({ type: "intent", intent: { type: "collapse" } });
      });
    }
    if (this.resizeHandle && !(this.options.mobile && !this.options.utility))
      this.bindResize(this.resizeHandle);
    if (!(this.options.mobile && !this.options.utility))
      this.bindDrag(this.options.dragAnywhere || !this.titlebar ? this.element : this.titlebar);
    this.partListeners = this.listeners.splice(listenerStart);
  }

  /** Frame-owned move/up/cancel/lost-capture. These must outlive titlebar
   *  rebinds — `bindChildren` disposes part listeners, and a lost pointerup
   *  used to leave pendingDrag armed so the next hover moved the window. */
  private bindDragTracking(): void {
    this.listen(this.element, "pointermove", (event) => {
      const pointer = event as PointerEvent;
      if (
        (this.pendingDrag?.pointerId === pointer.pointerId ||
          this.drag?.pointerId === pointer.pointerId) &&
        windowDragMouseReleased(pointer)
      ) {
        this.finishPointerDrag(pointer, { snap: Boolean(this.drag) });
        return;
      }
      if (!this.drag) {
        const pending = this.pendingDrag;
        if (!pending || pending.pointerId !== pointer.pointerId) return;
        const deltaX = pointer.clientX - pending.x;
        const deltaY = pointer.clientY - pending.y;
        if (!windowDragStarted(deltaX, deltaY)) return;
        this.pendingDrag = null;
        this.drag = {
          pointerId: pending.pointerId,
          x: pending.x,
          y: pending.y,
          frame: pending.frame,
        };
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
          frame: layoutFrameOf(this.element),
          delta: { x: next.left - this.drag.frame.left, y: next.top - this.drag.frame.top },
        },
      });
      event.preventDefault();
    });
    this.listen(this.element, "pointerup", (event) => {
      this.finishPointerDrag(event as PointerEvent, { snap: true });
    });
    this.listen(this.element, "pointercancel", (event) => {
      this.finishPointerDrag(event as PointerEvent, { snap: false });
    });
    this.listen(this.element, "lostpointercapture", (event) => {
      this.finishPointerDrag(event as PointerEvent, { snap: Boolean(this.drag) });
    });
  }

  private bindDrag(source: HTMLElement | null): void {
    if (!source) return;
    this.listen(source, "pointerdown", (event) => {
      const target = event.target as Element;
      if (!this.options.dragAnywhere && target.closest(WINDOW_CONTROL_HOST_SELECTOR)) return;
      if (target.closest(WINDOW_DRAG_BLOCK_SELECTOR)) return;
      const pointer = event as PointerEvent;
      if (pointer.button !== 0) return;
      // A titlebar drag moves the window without becoming the focused
      // control. Preventing the pointer's focus default preserves the
      // active field/button, but it also suppresses the browser click —
      // finishPointerDrag synthesizes one when the press never dragged.
      event.preventDefault();
      this.pendingDrag = {
        pointerId: pointer.pointerId,
        x: pointer.clientX,
        y: pointer.clientY,
        frame: layoutFrameOf(this.element),
        title: documentTitleFromDragTarget(target),
      };
      // Capture immediately so a release off the frame still ends the
      // gesture. Waiting for the move threshold left pendingDrag armed.
      this.element.setPointerCapture?.(pointer.pointerId);
    });
  }

  private finishPointerDrag(pointer: PointerEvent, options: { snap: boolean }): void {
    const pending = this.pendingDrag;
    const wasPending = pending?.pointerId === pointer.pointerId;
    const dragging = this.drag?.pointerId === pointer.pointerId;
    if (!wasPending && !dragging) return;
    const title = shouldDispatchDocumentTitleClick({
      pending: wasPending,
      dragging,
      eventType: pointer.type,
    })
      ? pending?.title
      : null;
    this.pendingDrag = null;
    if (dragging) {
      const current = layoutFrameOf(this.element);
      if (options.snap && this.snapSource?.())
        setGeometry(this.element, {
          left: snapToCell(current.left, 10),
          top: snapToCell(current.top, 10),
        });
      this.drag = null;
      this.element.style.transition = "";
      this.element.classList.remove("dragging");
      if (options.snap) this.element.classList.add("settling");
      document.documentElement.classList.remove("yore-window-dragging");
      this.element.classList.remove("snapped");
      delete this.element.dataset.snapRegion;
      if (options.snap) setTimeout(() => this.element.classList.remove("settling"), 200);
      const frame = layoutFrameOf(this.element);
      this.eventSink({ type: "drag-end", gesture: { frame } });
      this.eventSink({ type: "geometry-settled", frame });
    }
    if (this.element.hasPointerCapture?.(pointer.pointerId))
      this.element.releasePointerCapture(pointer.pointerId);
    if (title?.isConnected && documentTitleContainsPoint(title.getBoundingClientRect(), pointer)) {
      const detail = documentTitleClickDetail(this.lastTitleClick, pointer.timeStamp);
      this.lastTitleClick = { timeStamp: pointer.timeStamp };
      const init: MouseEventInit = {
        bubbles: true,
        cancelable: true,
        view: title.ownerDocument.defaultView,
        detail,
      };
      title.dispatchEvent(new MouseEvent("click", init));
      if (detail > 1) {
        const label = this.titleLabel?.isConnected
          ? this.titleLabel
          : title.querySelector<HTMLElement>(".yore-title-label");
        (label ?? title).dispatchEvent(new MouseEvent("dblclick", init));
      }
    } else {
      this.lastTitleClick = null;
    }
  }

  private bindResize(handle: HTMLElement): void {
    this.listen(handle, "pointerdown", (event) => {
      const pointer = event as PointerEvent;
      this.resize = { x: pointer.clientX, y: pointer.clientY, frame: layoutFrameOf(this.element) };
      const content = this.measureContentMin();
      let minWidth =
        this.options.minWidth === "content" ? content.width : (this.options.minWidth ?? 220);
      let minHeight =
        this.options.minHeight === "content" ? content.height : (this.options.minHeight ?? 60);
      let maxWidth = Number.POSITIVE_INFINITY;
      let maxHeight = Number.POSITIVE_INFINITY;
      const limits = this.contentSizeLimits;
      if (limits) {
        const chromeWidth = this.resize.frame.width - (this.bodyHost?.offsetWidth ?? 0);
        const chromeHeight = this.resize.frame.height - (this.bodyHost?.offsetHeight ?? 0);
        if (limits.minWidth > 0) minWidth = Math.max(minWidth, limits.minWidth + chromeWidth);
        if (limits.minHeight > 0) minHeight = Math.max(minHeight, limits.minHeight + chromeHeight);
        if (limits.maxWidth > 0) maxWidth = limits.maxWidth + chromeWidth;
        if (limits.maxHeight > 0) maxHeight = limits.maxHeight + chromeHeight;
      }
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
      this.resizeMetrics = { minWidth, minHeight, maxWidth, maxHeight, aspect };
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
      const width = Math.min(
        metrics.maxWidth,
        Math.max(metrics.minWidth, this.resize.frame.width + dx),
      );
      const height = metrics.aspect
        ? Math.round((width - metrics.aspect.chromeWidth) * metrics.aspect.ratio) +
          metrics.aspect.chromeHeight
        : Math.min(metrics.maxHeight, Math.max(metrics.minHeight, this.resize.frame.height + dy));
      setGeometry(this.element, { width, height });
      if (this.options.resizeY && this.bodyHost)
        this.bodyHost.style.height = `${height - (this.titlebar?.offsetHeight ?? 0)}px`;
      this.eventSink({ type: "resize-move", gesture: { frame: layoutFrameOf(this.element) } });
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
      this.eventSink({ type: "resize-end", gesture: { frame: layoutFrameOf(this.element) } });
      this.eventSink({ type: "geometry-settled", frame: layoutFrameOf(this.element) });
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

  private sizeBody(width: number, height: number): void {
    validateWindowFrameBodySize(width, height);
    const body = this.bodyHost;
    if (!body || this.bodyAmbiguous) throw new Error("Window frame requires one attached body");
    const resize = () => {
      const frameCssSize = (axis: "width" | "height", borderBoxSize: number): number => {
        const style = getComputedStyle(this.element);
        if (style.boxSizing !== "content-box") return borderBoxSize;
        const edges =
          axis === "width"
            ? (parseFloat(style.paddingLeft) || 0) +
              (parseFloat(style.paddingRight) || 0) +
              (parseFloat(style.borderLeftWidth) || 0) +
              (parseFloat(style.borderRightWidth) || 0)
            : (parseFloat(style.paddingTop) || 0) +
              (parseFloat(style.paddingBottom) || 0) +
              (parseFloat(style.borderTopWidth) || 0) +
              (parseFloat(style.borderBottomWidth) || 0);
        return borderBoxSize - edges;
      };
      for (let pass = 0; pass < 4; pass++) {
        const style = getComputedStyle(body);
        const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
        const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
        const dw = width - (body.clientWidth - padX);
        const dh = height - (body.clientHeight - padY);
        if (Math.abs(dw) <= 0.500_001 && Math.abs(dh) <= 0.500_001) return;
        setGeometry(this.element, {
          width: Math.round(frameCssSize("width", this.element.offsetWidth + dw)),
          height: Math.round(frameCssSize("height", this.element.offsetHeight + dh)),
        });
      }
      const style = getComputedStyle(body);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      if (
        Math.abs(width - (body.clientWidth - padX)) > 0.500_001 ||
        Math.abs(height - (body.clientHeight - padY)) > 0.500_001
      )
        throw new Error("Window body size cannot be realized");
    };
    if (!this.element.classList.contains("collapsed")) {
      const widthSnapshot = {
        value: this.element.style.getPropertyValue("width"),
        priority: this.element.style.getPropertyPriority("width"),
      };
      const heightSnapshot = {
        value: this.element.style.getPropertyValue("height"),
        priority: this.element.style.getPropertyPriority("height"),
      };
      try {
        resize();
      } catch (error) {
        if (widthSnapshot.value)
          this.element.style.setProperty("width", widthSnapshot.value, widthSnapshot.priority);
        else this.element.style.removeProperty("width");
        if (heightSnapshot.value)
          this.element.style.setProperty("height", heightSnapshot.value, heightSnapshot.priority);
        else this.element.style.removeProperty("height");
        throw error;
      }
      return;
    }

    const property = (element: HTMLElement, name: string) => ({
      value: element.style.getPropertyValue(name),
      priority: element.style.getPropertyPriority(name),
    });
    const restore = (
      element: HTMLElement,
      name: string,
      snapshot: { readonly value: string; readonly priority: string },
    ) => {
      if (snapshot.value) element.style.setProperty(name, snapshot.value, snapshot.priority);
      else element.style.removeProperty(name);
    };
    const snapshot = {
      frameWidth: property(this.element, "width"),
      frameHeight: property(this.element, "height"),
      frameTransition: property(this.element, "transition"),
      bodyHeight: property(body, "height"),
      bodyTransition: property(body, "transition"),
      bodyInert: body.inert,
      collapsedExpandedHeight: this.collapsedExpandedHeight,
      collapsedFromHeight: this.element.getAttribute("data-collapsed-from-height"),
    };
    let succeeded = false;
    try {
      this.element.style.setProperty("transition", "none", "important");
      body.style.setProperty("transition", "none", "important");
      this.element.classList.remove("collapsed");
      body.inert = false;
      body.style.removeProperty("height");
      if (snapshot.collapsedExpandedHeight)
        this.element.style.height = snapshot.collapsedExpandedHeight;
      else this.element.style.removeProperty("height");
      resize();
      this.collapsedExpandedHeight = this.element.style.height;
      this.element.dataset.collapsedFromHeight = String(this.element.offsetHeight);
      succeeded = true;
    } finally {
      if (succeeded) {
        this.collapseGeneration++;
        this.collapseDispose?.();
        this.collapseDispose = null;
      }
      this.element.classList.add("collapsed");
      body.inert = true;
      restore(body, "height", succeeded ? { value: "0px", priority: "" } : snapshot.bodyHeight);
      restore(body, "transition", snapshot.bodyTransition);
      restore(this.element, "height", snapshot.frameHeight);
      restore(this.element, "transition", snapshot.frameTransition);
      if (!succeeded) {
        restore(this.element, "width", snapshot.frameWidth);
        body.inert = snapshot.bodyInert;
        this.collapsedExpandedHeight = snapshot.collapsedExpandedHeight;
        if (snapshot.collapsedFromHeight === null)
          this.element.removeAttribute("data-collapsed-from-height");
        else this.element.setAttribute("data-collapsed-from-height", snapshot.collapsedFromHeight);
      }
    }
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
        if (this.bodyHost)
          paintBodyBottomEdge(this.bodyHost, frameHidesBodyEdge(this.element, this.options));
        return { type: "none" };
      case "set-owner":
        // Ownership is resolved by the DOM renderer, which has the mounted
        // semantic-id → native-node table. This attachment only accepts the
        // command as part of the closed frame protocol.
        return { type: "none" };
      case "detach":
        return { type: "none" };
      case "set-geometry": {
        const geometry = normalizeDomGeometry(this.element, command.geometry);
        this.cancelMotion();
        if (this.element.classList.contains("collapsed") && "height" in geometry) {
          this.collapsedExpandedHeight = cssLength(geometry.height);
          const { height: _height, ...rest } = geometry;
          setGeometry(this.element, rest);
        } else {
          setGeometry(this.element, geometry);
        }
        return { type: "none" };
      }
      case "move-to":
        return {
          type: "completion",
          completion: this.moveTo(command.left, command.top, command.durationMs),
        };
      case "read-frame":
        return { type: "frame", frame: layoutFrameOf(this.element) };
      case "read-authored-geometry": {
        const geometry = authoredGeometry(windowHostOf(this.element) ?? this.element);
        return {
          type: "authored-geometry",
          geometry: this.element.classList.contains("collapsed")
            ? { ...geometry, height: authoredLength(this.collapsedExpandedHeight ?? "") }
            : geometry,
        };
      }
      case "set-geometry-persistence-key":
        windowHandle(this.element).setGeomKey(command.key);
        return { type: "none" };
      case "on-context-menu":
        return {
          type: "dispose",
          dispose: windowHandle(this.element).onContextMenu(command.handler),
        };
      case "set-title":
        this.element.setAttribute("label", command.title ?? "");
        if (this.titleLabel) setLeadingLabel(this.titleLabel, command.title ?? "");
        return { type: "none" };
      case "set-key-handler":
        return { type: "none" };
      case "begin-title-edit":
        return { type: "title-edit", dispose: this.beginTitleEdit(command.edit) };
      case "set-body-size": {
        this.sizeBody(command.width, command.height);
        return { type: "none" };
      }
      case "activate":
        this.eventSink({ type: "intent", intent: { type: "activate" } });
        return { type: "none" };
      case "set-drag-clamp":
        this.dragClamp = command.clamp;
        return { type: "none" };
      case "set-snap-to-grid":
        this.snapSource = command.source;
        return { type: "none" };
    }
  }

  applyAuthoredLayout(write: () => void, heightChanged: boolean): void {
    if (!heightChanged || !this.element.classList.contains("collapsed")) {
      write();
      return;
    }
    const collapsedHeight = this.element.style.height;
    write();
    this.collapsedExpandedHeight = this.element.style.height;
    this.element.style.height = collapsedHeight;
  }

  acceptsProjectionRevision(revision: number): boolean {
    return !this.disposed && this.frameProjectionAcceptedRevision === revision;
  }

  prepareProjection(
    input: WindowFrameProjectionInput,
    attachmentIsCurrent: () => boolean,
  ): PreparedWindowFrameProjection {
    if (
      !Number.isSafeInteger(input.revision) ||
      input.revision <= this.frameProjectionIssuedRevision ||
      input.expectedAcceptedRevision !== this.frameProjectionAcceptedRevision
    )
      throw new Error("DOM Window frame projection revision is stale");
    const body = this.bodyHost;
    if (!body) throw new Error("DOM Window frame projection requires a realized body");
    const previousRevision = this.frameProjectionAcceptedRevision;
    const previousState = this.frameProjectionAcceptedState;
    const capturedBody = body;
    const capturedFrame = windowHostOf(this.element) ?? this.element;
    const capturedTitlebar = this.titlebar;
    const capturedResize = this.resizeHandle;
    const token = {};
    this.frameProjectionIssuedRevision = input.revision;
    this.frameProjectionToken = token;
    const snapshot = {
      className: this.element.className,
      closed: this.element.getAttribute("data-closed"),
      attention: this.element.getAttribute("attention"),
      noTaskButton: this.element.getAttribute("no-task-button"),
      sticky: this.element.getAttribute("sticky"),
      appearancePending: this.appearancePending,
      rootInert: this.element.inert,
      bodyInert: body.inert,
      rootStyle: this.element.getAttribute("style"),
      frameStyle: capturedFrame.getAttribute("style"),
      frameBacking:
        capturedFrame instanceof HTMLCanvasElement
          ? { width: capturedFrame.width, height: capturedFrame.height }
          : null,
      bodyStyle: body.getAttribute("style"),
      titlebarProjectedHidden:
        capturedTitlebar?.getAttribute("data-yore-frame-projected-hidden") ?? null,
      resizeProjectedMuted: capturedResize?.getAttribute("data-yore-frame-projected-muted") ?? null,
      collapsedFromHeight: this.element.getAttribute("data-collapsed-from-height"),
      collapsedExpandedHeight: this.collapsedExpandedHeight,
    };
    let committed = false;
    let rolledBack = false;
    const valid = (acceptedRevision: number) =>
      !this.disposed &&
      attachmentIsCurrent() &&
      this.bodyHost === capturedBody &&
      (windowHostOf(this.element) ?? this.element) === capturedFrame &&
      this.titlebar === capturedTitlebar &&
      this.resizeHandle === capturedResize &&
      this.frameProjectionToken === token &&
      this.frameProjectionIssuedRevision === input.revision &&
      this.frameProjectionAcceptedRevision === acceptedRevision;
    const validate = (acceptedRevision: number): void => {
      if (!valid(acceptedRevision))
        throw new Error("DOM Window frame projection lifetime is stale");
    };
    const restoreAttribute = (name: string, value: string | null): void => {
      if (value === null) this.element.removeAttribute(name);
      else this.element.setAttribute(name, value);
    };
    return {
      commit: () => {
        if (committed || rolledBack) throw new Error("DOM Window frame projection is settled");
        validate(previousRevision);
        const { state } = input;
        if (state.visible && this.appearancePending) {
          if (this.element.classList.contains("fade-in")) void this.element.offsetWidth;
          this.appearancePending = false;
        }
        this.element.classList.toggle("visible", state.visible);
        this.element.classList.toggle("minimized", state.minimized);
        this.element.classList.toggle("active", state.active);
        this.element.classList.toggle("maximized", state.maximized);
        this.element.classList.toggle("yore-ws-hidden", state.offDesktop);
        this.element.toggleAttribute("attention", state.attention);
        this.element.toggleAttribute("sticky", state.pinned);
        this.element.toggleAttribute("no-task-button", state.taskButtonHidden || state.pinned);
        const titlebarPresentation = windowFramePartPresentation(
          this.options,
          state,
          "window-titlebar",
        );
        const resizePresentation = windowFramePartPresentation(
          this.options,
          state,
          "window-resize",
        );
        capturedTitlebar?.toggleAttribute(
          "data-yore-frame-projected-hidden",
          titlebarPresentation.hidden === true,
        );
        capturedResize?.toggleAttribute(
          "data-yore-frame-projected-muted",
          resizePresentation.opacity === 0 || resizePresentation.pointerEvents === "none",
        );
        // Hiding a focused native title descendant may synchronously dispatch
        // focus observations. Continue only while this exact projection owns
        // the bound chrome and accepted renderer revision.
        validate(previousRevision);
        // Stacking is authored geometry. The window manager assigns a unique
        // z-index on raise; rewriting the band floor here put every regular
        // window back at 100, so focus no longer painted or hit-tested in front.
        if (state.closed) this.element.dataset.closed = "1";
        else delete this.element.dataset.closed;
        this.setCollapsed(state.collapsed);
        validate(previousRevision);
        // Focus exclusion is the final native write. Earlier collapse geometry
        // reads force layout and can otherwise flush the browser's pending
        // inert blur while this projection still holds the prior revision.
        this.element.inert = !state.visible || state.minimized || state.closed || state.offDesktop;
        validate(previousRevision);
        this.frameProjectionAcceptedRevision = input.revision;
        this.frameProjectionAcceptedState = state;
        committed = true;
      },
      rollback: () => {
        if (rolledBack) return;
        if (!valid(committed ? input.revision : previousRevision)) return;
        this.collapseGeneration++;
        this.collapseDispose?.();
        this.collapseDispose = null;
        this.element.className = snapshot.className;
        restoreAttribute("data-closed", snapshot.closed);
        restoreAttribute("attention", snapshot.attention);
        restoreAttribute("no-task-button", snapshot.noTaskButton);
        restoreAttribute("sticky", snapshot.sticky);
        if (capturedTitlebar) {
          if (snapshot.titlebarProjectedHidden === null)
            capturedTitlebar.removeAttribute("data-yore-frame-projected-hidden");
          else
            capturedTitlebar.setAttribute(
              "data-yore-frame-projected-hidden",
              snapshot.titlebarProjectedHidden,
            );
        }
        if (capturedResize) {
          if (snapshot.resizeProjectedMuted === null)
            capturedResize.removeAttribute("data-yore-frame-projected-muted");
          else
            capturedResize.setAttribute(
              "data-yore-frame-projected-muted",
              snapshot.resizeProjectedMuted,
            );
        }
        this.appearancePending = snapshot.appearancePending;
        if (snapshot.rootStyle === null) this.element.removeAttribute("style");
        else this.element.setAttribute("style", snapshot.rootStyle);
        if (capturedFrame !== this.element) {
          if (snapshot.frameStyle === null) capturedFrame.removeAttribute("style");
          else capturedFrame.setAttribute("style", snapshot.frameStyle);
          if (capturedFrame instanceof HTMLCanvasElement && snapshot.frameBacking) {
            if (capturedFrame.width !== snapshot.frameBacking.width)
              capturedFrame.width = snapshot.frameBacking.width;
            if (capturedFrame.height !== snapshot.frameBacking.height)
              capturedFrame.height = snapshot.frameBacking.height;
            (capturedFrame as { requestPaint?: () => void }).requestPaint?.();
            const screen = document.getElementById("yore-screen");
            if (screen instanceof HTMLCanvasElement && screen !== capturedFrame)
              (screen as { requestPaint?: () => void }).requestPaint?.();
          }
        }
        if (snapshot.bodyStyle === null) body.removeAttribute("style");
        else body.setAttribute("style", snapshot.bodyStyle);
        restoreAttribute("data-collapsed-from-height", snapshot.collapsedFromHeight);
        this.collapsedExpandedHeight = snapshot.collapsedExpandedHeight;
        this.element.inert = snapshot.rootInert;
        body.inert = snapshot.bodyInert;
        if (previousState) {
          body.style.removeProperty("transition");
          this.element.style.removeProperty("transition");
          if (previousState.collapsed) body.style.height = "0px";
          else body.style.removeProperty("height");
        }
        this.frameProjectionAcceptedRevision = previousRevision;
        this.frameProjectionAcceptedState = previousState;
        rolledBack = true;
      },
      publish: () => {
        if (!committed || rolledBack || !valid(input.revision)) return;
      },
    };
  }

  private setCollapsed(collapsed: boolean): void {
    const body = this.bodyHost;
    if (!body) return;
    const wasCollapsed = this.element.classList.contains("collapsed");
    if (collapsed === wasCollapsed) {
      body.inert = collapsed;
      return;
    }
    this.collapseDispose?.();
    this.collapseDispose = null;
    const generation = ++this.collapseGeneration;
    const titlebarHeight = this.titlebar?.getBoundingClientRect().height ?? 0;
    const borders = this.element.offsetHeight - this.element.clientHeight;
    const collapsedHeight = titlebarHeight + borders;
    const frame = windowHostOf(this.element) ?? this.element;
    const authoredFrameHeight = authoredGeometry(frame).height;
    const hadHeight = authoredFrameHeight !== null;
    const startHeightTransition = () => {
      // Height lives on the HOST when wrapped. A transition on the window
      // child never moves the composite box — collapse then snaps the
      // backing store to the titlebar on the first setFrame.
      frame.style.transition = "height 0.15s ease";
      if (frame !== this.element) this.element.style.transition = "height 0.15s ease";
      void frame.offsetHeight;
      void this.element.offsetHeight;
    };
    const clearHeightTransition = () => {
      frame.style.removeProperty("transition");
      this.element.style.removeProperty("transition");
    };
    if (wasCollapsed) {
      this.element.classList.remove("collapsed");
      body.inert = false;
      const stored = parseFloat(this.element.dataset.collapsedFromHeight ?? "");
      const expandedHeight = this.collapsedExpandedHeight;
      const authoredHeight = authoredLength(expandedHeight ?? "");
      const containing = frame.offsetParent ?? frame.parentElement;
      const resolvedHeight = resolveWindowFrameLength(
        authoredHeight,
        containing?.clientHeight ?? 0,
      );
      const target =
        typeof resolvedHeight === "number"
          ? Math.max(0, resolvedHeight - collapsedHeight)
          : stored
            ? Math.max(0, stored - collapsedHeight)
            : body.scrollHeight;
      body.style.height = "0px";
      void body.offsetHeight;
      body.style.transition = "height 0.15s ease";
      body.style.height = `${target}px`;
      if (expandedHeight !== null) {
        startHeightTransition();
        setGeometry(this.element, {
          height: authoredHeight,
        });
        delete this.element.dataset.collapsedFromHeight;
      }
      this.collapsedExpandedHeight = null;
      let dispose: () => void = () => {};
      const finish = () => {
        if (this.collapseGeneration !== generation || this.element.classList.contains("collapsed"))
          return;
        body.style.removeProperty("height");
        body.style.removeProperty("transition");
        dispose();
        this.collapseDispose = null;
        clearHeightTransition();
      };
      const onEnd = (event: TransitionEvent) => {
        if (event.target !== body || event.propertyName !== "height") return;
        finish();
      };
      body.addEventListener("transitionend", onEnd);
      const fallback = window.setTimeout(finish, 200);
      dispose = () => {
        body.removeEventListener("transitionend", onEnd);
        window.clearTimeout(fallback);
      };
      this.collapseDispose = dispose;
      return;
    }
    const fullHeight = this.element.offsetHeight;
    const oldHeight = body.offsetHeight;
    body.style.height = `${oldHeight}px`;
    void body.offsetHeight;
    this.element.classList.add("collapsed");
    body.inert = true;
    body.style.transition = "height 0.15s ease";
    body.style.height = "0px";
    if (hadHeight) {
      this.collapsedExpandedHeight = cssLength(authoredFrameHeight);
      this.element.dataset.collapsedFromHeight = String(fullHeight);
      startHeightTransition();
      setGeometry(this.element, { height: collapsedHeight });
    }
    let dispose: () => void = () => {};
    const finish = () => {
      if (this.collapseGeneration !== generation || !this.element.classList.contains("collapsed"))
        return;
      body.style.removeProperty("transition");
      dispose();
      this.collapseDispose = null;
      clearHeightTransition();
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.target !== body || event.propertyName !== "height") return;
      finish();
    };
    body.addEventListener("transitionend", onEnd);
    const fallback = window.setTimeout(finish, 200);
    dispose = () => {
      body.removeEventListener("transitionend", onEnd);
      window.clearTimeout(fallback);
    };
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
    this.disposed = true;
    this.frameProjectionToken = null;
    this.cancelMotion();
    this.pendingDrag = null;
    this.drag = null;
    document.documentElement.classList.remove("yore-window-dragging");
    this.titleEditDispose?.();
    this.collapseGeneration++;
    this.collapseDispose?.();
    this.collapseDispose = null;
    for (const dispose of this.partListeners.splice(0)) dispose();
    for (const dispose of this.listeners.splice(0)) dispose();
  }
}
