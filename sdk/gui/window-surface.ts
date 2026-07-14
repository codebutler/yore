// window-surface.ts — a plain-element reproduction of the `cb-window` custom
// element (js/components/cb-window.js) as a toolkit widget.
//
// Phase 3a of the shell-migration epic. This file is a NON-BREAKING
// foundation: nothing in the app constructs a `WindowSurface` yet — no
// `mountWindow` call site is touched, `app-mount.js` is untouched, and
// `<cb-window>` keeps running the real desktop. `WindowSurface` exists so
// Phase 3c can swap `mountWindow`'s DOM backend from the custom element to
// this class without changing any app-facing API (`setKeyHandler`, `$root`,
// `setTitle`, `setBodySize`, `applyHeight`, `activate`, `toggleCollapse` all
// keep their exact cb-window signatures/semantics — see each method's doc
// comment for the one-line diff against the original).
//
// ── Surface vs. #content mount ──
// `sdk/gui/surface.ts`'s `Surface` is a `position: fixed` host that mounts
// into `document.body` — the floating-layer convention for menus/dialogs/
// popovers, which must escape every window's stacking context. A cb-window
// is the OPPOSITE: `position: absolute` inside `#content` (the desktop
// surface), sharing that container's stacking context with every other
// window and the desktop background/icons. Subclassing `Surface` directly
// would fight its `position: fixed` + `mountToBody()` — both wrong for a
// window. So `WindowSurface` extends `Box` (a plain positionable div) and
// only BORROWS `Surface`'s z-band table (`Z_BANDS` from surface.ts), which
// already documents 1:1 parity with cb-window.js's own scheme (desktop 10,
// sticky 50, windowBase 100, alwaysOnTop 700, modal 800, taskbar 1000) —
// reusing the table instead of restating the numbers a third time.
//
// ── Cluster docking is OUT OF SCOPE (Phase 3b) ──
// cb-window.js's module-level cluster/dock helpers (reflowCluster,
// placeDocked, findDockTarget, ensureDefaultDocks, columnMembersFor, …) are
// NOT ported here. `WindowSurfaceOptions` still accepts `group`/`groupLead`/
// `dockTo`/`dockSide`/`dockAlign` and stamps them as `data-*` attributes so a
// later 3b cluster-layout pass has something to read, but no docking/reflow
// logic runs — a WindowSurface never repositions a sibling.
//
// ── WM integration (real, but partial) ──
// Two genuinely stateful, cross-window WM pieces are reused via a lazy
// dynamic import (`../../js/window-manager/index.js`) rather than
// reimplemented — the same "sdk/gui has no static js/ edge" seam
// surface.ts's Popover uses for js/app-styles.js / js/keyboard.js:
//   - `clampToViewport(win, left, top)` — the real drag-time viewport clamp
//     (working-area aware, struts-aware). It only reads `win.offsetWidth`
//     and the shared working-area/strut state, so it works unmodified on a
//     WindowSurface's plain `<div>`.
//   - `nextWindowZ`/`nextStickyZ`/`nextAlwaysOnTopZ` — the real z-index
//     counters, so a WindowSurface's z-index lands in the same monotonic
//     sequence as every live cb-window (interleaving correctly if both kinds
//     are ever on screen at once, e.g. mid-migration in 3c).
// What's NOT reused: `bringToFront`'s cross-window arbitration (dimming
// every OTHER `.active` window, group-member fan-out, shadow-overlap
// z-ordering). That function is written directly against
// `document.querySelectorAll("cb-window...")` — it cannot see a
// WindowSurface's `<div>` today. `activate()` below does the parts that are
// self-contained (raise this window's own z, mark `.active`) and exposes an
// `onActivate` hook so a caller (3c's mount bridge) can layer the real
// cross-window arbitration on top once the WM's selectors are generalized
// past the `cb-window` tag name. This is the single biggest known gap; see
// the class doc comment below for the full deviation ledger.
//
// ── Fade-in ──
// cb-window relies on TWO cooperating class pairs: the generic `.fade-in`
// utility (js/base-sheet.js — opacity 0 + scale(0.98) → `.visible` triggers
// the transition to opacity 1 / scale(1)) and cb-window.css's OWN base
// `opacity: 0` + a `.fade-in.visible:not(.active)` dim-to-0.92 override for
// inactive windows. Reproduced verbatim in `FRAME_CSS` below, keyed on
// `.tk-window` instead of the `cb-window` tag. `.visible` is deliberately
// NOT added automatically anywhere in this file — exactly like cb-window,
// where `app-mount.js` (not the element itself) decides when to flip it
// (fonts-loaded batch reveal vs. immediate post-boot reveal). The `el`
// field is public, so the same `el.classList.add("visible")` line that
// drives a cb-window today drives a WindowSurface unchanged.

import { Box, Widget, Span, type ClickInfo } from "./toolkit.ts";
import { Z_BANDS, type ZBand } from "./surface.ts";
import { snapToCell } from "./drag-math.ts";

// Desktop grid unit. Mirrors js/state.js's `CELL` (10) — a pure, effectively
// frozen constant, so it's hardcoded here rather than dynamically imported,
// the same call surface.ts makes for its own `EDGE_MARGIN` (matching
// js/menu.js's). Only genuinely STATEFUL cross-window pieces (z-counters,
// viewport clamp) go through the dynamic import below; a bare number does
// not need module-graph decoupling.
const CELL = 10;
const SETTLE_MS = 200;

// ── Lazy js/ seam (stateful WM pieces only — see the header comment) ──
interface WindowManagerModule {
  nextWindowZ(): number;
  nextStickyZ(): number;
  nextAlwaysOnTopZ(): number;
  clampToViewport(win: HTMLElement, left: number, top: number): { left: number; top: number };
}
let wmPromise: Promise<WindowManagerModule> | null = null;
function loadWindowManager(): Promise<WindowManagerModule> {
  return (wmPromise ??= import("../../js/window-manager/index.js") as Promise<WindowManagerModule>);
}

// Glyph mask URLs resolved against THIS module (mirrors surface.ts's
// CHECK_ICON) so they work under the /pc/ subpath.
const CLOSE_ICON = new URL("../../img/icons/pixelarticons/close.svg", import.meta.url).href;
const MAXIMIZE_ICON = new URL("../../img/icons/hackernoon/regular/expand.svg", import.meta.url)
  .href;

// ── Frame chrome CSS ──
// Pixel values copied verbatim from css/cb-window.css so a WindowSurface's
// resting frame is a byte-for-byte visual match (see the verification
// harness / png-diff). This is TOOLKIT-tier code (sdk/gui/, not
// js/apps/**), so `.rootCss()` — normally an app-forbidden escape hatch — is
// its sanctioned use: the few things inline fluent styles can't express
// (pseudo-elements for the button glyphs, the dark-mode media query for the
// resize-handle SVG, `:not(.active)`/`:hover` combinators). Keyed on
// `.tk-window*` classes instead of the `cb-window` tag so this sheet is
// inert wherever a real cb-window (or nothing) is on screen.
const FRAME_CSS = `
.tk-window.fade-in {
  opacity: 0;
  transform: scale(0.98);
  transition: opacity 0.5s ease, transform 0.5s ease, background 0.2s ease;
}
.tk-window.fade-in.visible {
  opacity: 1;
  transform: scale(1);
}
.tk-window.fade-in.visible:not(.active) {
  opacity: 0.92;
}
.tk-window.minimized {
  display: none;
}
.tk-window.settling {
  transition:
    transform 0.16s cubic-bezier(0.2, 0.85, 0.3, 1),
    width 0.16s cubic-bezier(0.2, 0.85, 0.3, 1),
    opacity 0.5s ease;
}
.tk-window-titlebar {
  cursor: var(--cursor-grab);
  touch-action: none;
}
.tk-window-titlebar:active {
  cursor: var(--cursor-grabbing);
}
.tk-window:not(.active) .tk-window-titlebar {
  background: none !important;
}
.tkw-btn {
  display: block;
  position: relative;
  flex: 0 0 auto;
  cursor: var(--cursor-pointer);
}
.tkw-btn:active {
  background: color-mix(in srgb, rgb(var(--c-fg)) 10%, var(--bg-button));
}
.tkw-btn::after,
.tkw-btn::before {
  content: "";
  position: absolute;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.tkw-btn:hover::after {
  opacity: 1;
}
.tkw-btn--close::after {
  inset: 0;
  background-color: rgb(var(--c-fg));
  mask: url(${CLOSE_ICON}) center/contain no-repeat;
  -webkit-mask: url(${CLOSE_ICON}) center/contain no-repeat;
}
.tkw-btn--min::after {
  left: 2px;
  right: 2px;
  bottom: 1px;
  height: 1px;
  background: currentColor;
}
.tkw-btn--max::after {
  inset: 1px;
  background-color: currentColor;
  mask: url(${MAXIMIZE_ICON}) center/contain no-repeat;
  -webkit-mask: url(${MAXIMIZE_ICON}) center/contain no-repeat;
}
.tkw-btn--collapse::after {
  left: 2px;
  right: 2px;
  top: 50%;
  height: 1px;
  background: currentColor;
  transform: translateY(-50%);
}
.tk-window.collapsed .tkw-btn--collapse::after {
  display: none;
}
.tk-window.collapsed .tkw-btn--collapse::before {
  left: 2px;
  right: 2px;
  top: 50%;
  height: 1px;
  background: transparent;
  transform: translateY(-50%);
  box-shadow: 0 -2px 0 currentColor, 0 2px 0 currentColor;
}
.tk-window.collapsed .tkw-btn--collapse:hover::before {
  opacity: 1;
}
.tk-window-resize {
  touch-action: none;
  background-repeat: no-repeat;
  background-position: center;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23284870' stroke-opacity='0.6' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>");
}
@media (prefers-color-scheme: dark) {
  .tk-window-resize {
    background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><path stroke='%23a0c8ff' stroke-opacity='0.5' stroke-width='1' fill='none' d='M2 9 L9 2 M5 9 L9 5 M8 9 L9 8'/></svg>");
  }
}
.tk-window.collapsed .tk-window-resize,
.tk-window.maximized .tk-window-resize {
  display: none;
}
`;

export interface WindowSurfaceOptions {
  /** Unique window identity — mirrors cb-window's `name` attribute. */
  name: string;
  /** Titlebar + taskbar label. Falls back to `name`. */
  label?: string;
  labelSuffix?: string;
  group?: string;
  groupLead?: boolean;
  minId?: string;
  /** Cluster-docking attributes, plumbed through as data-* only — no
   *  docking/reflow logic runs in 3a (see the header comment). */
  dockTo?: string;
  dockSide?: "top" | "bottom" | "left" | "right";
  dockAlign?: "start" | "center" | "end";

  noResize?: boolean;
  /** Vertical-only resize (cb-window's `resize-y`). */
  resizeY?: boolean;
  noClose?: boolean;
  noMinimize?: boolean;
  noMaximize?: boolean;
  noTitlebar?: boolean;
  dragAnywhere?: boolean;
  noActivate?: boolean;
  utility?: boolean;
  sticky?: boolean;
  alwaysOnTop?: boolean;

  /** Pixel floor, or `"content"` to measure the body's min-content size
   *  (cb-window's `min-width`/`min-height` sentinel). */
  minWidth?: number | "content";
  minHeight?: number | "content";
  /** "W/H" — resize keeps the body locked to this aspect (width drives). */
  aspectBody?: string;

  document?: boolean;
  documentIcon?: string;
  skin?: string;

  minimized?: boolean;
  width?: number;
  height?: number;
  left?: number;
  top?: number;

  /** Adopted into the body's shadow root. Mirrors cb-window's `_appSheets`
   *  instance field — also settable directly (`surface._appSheets =
   *  sheets`) for exact timing parity with app-mount.js's
   *  `win._appSheets = sheets` (set on the instance BEFORE the DOM
   *  insertion that triggers the real shadow attach — see
   *  `mountToContent`). */
  appSheets?: CSSStyleSheet[];

  onClose?: () => void;
  onMinimize?: () => void;
  onMaximize?: () => void;
  /** WM integration seam (see the header comment): called at the end of
   *  `activate()`, after this surface's own z/`.active` bookkeeping, so a
   *  caller can layer real cross-window arbitration (dim other windows,
   *  group fan-out) on top once the WM knows about WindowSurface elements. */
  onActivate?: (surface: WindowSurface) => void;
  onGeomChanged?: () => void;
}

/** A titlebar/window-control square button — the `cb-close`/`cb-minimize`/
 *  `cb-maximize`/`cb-collapse` glyph squares, reproduced as one shared shape
 *  (border + bg-button face, a `::after` glyph that fades in on hover). The
 *  glyph mask auto-scales to the box (center/contain), so utility mode just
 *  shrinks the box — no separate small-glyph CSS variant needed (a minor,
 *  deliberate simplification vs. cb-window.css's separate 7px `::before`/
 *  `::after` width override for utility windows). */
class WinButton extends Box {
  constructor(kind: "close" | "min" | "max" | "collapse", size: number) {
    super();
    this.cls("tkw-btn").cls(`tkw-btn--${kind}`);
    this.w(size).h(size);
    this.border("rgb(var(--c-fg) / 0.7)");
    this.bg("var(--bg-button)");
    this.color("rgb(var(--c-fg) / 0.7)");
    this.rootCss(FRAME_CSS);
  }
}

/** A plain-element reproduction of `<cb-window>` (js/components/cb-window.js)
 *  — the frame + titlebar + resize + drag/resize/collapse/activate behaviors,
 *  as a toolkit widget. See the file header for the full parity/deviation
 *  ledger; the short version:
 *   - API parity: `setKeyHandler`, `$root`, `setTitle`, `setBodySize`,
 *     `applyHeight`, `activate`, `toggleCollapse` match cb-window's names
 *     and semantics.
 *   - Instance-state seams kept for a 1:1 swap in 3c: `_contentRoot`,
 *     `_appSheets`, `_instance`, `_keyHandler`.
 *   - Cluster docking (reflow/placeDocked/findDockTarget) is NOT ported —
 *     Phase 3b.
 *   - Cross-window activation arbitration (bringToFront's dim-others /
 *     group fan-out) is NOT wired — this surface only knows its own state;
 *     see `onActivate`.
 *   - Document-window title chrome (file-icon / rename chevron / click
 *     target) is NOT built — only a `data-document` marker is stamped for a
 *     later phase to pick up.
 *   - The elastic sub-cell drag/resize feel is reproduced via
 *     `drag-math.ts`'s `snapWithElastic` (through `Widget.draggable`'s
 *     `snap` option), applied directly to the eased position/size.
 *     cb-window instead keeps the DOM at the pure snapped value and layers
 *     a separate `transform: translate()` for the sub-cell wobble, reset
 *     with a `.settling` transition on drop. Same motion curve, simpler
 *     DOM — see `wireDrag`/`wireResize`.
 */
export class WindowSurface extends Box {
  readonly name: string;
  _appSheets: CSSStyleSheet[] | null;
  _contentRoot: ShadowRoot | null = null;
  _instance: unknown = null;
  _keyHandler: ((e: KeyboardEvent) => boolean | void) | null = null;

  private opts: WindowSurfaceOptions;
  private titlebarEl: Box | null = null;
  private bodyHost: HTMLElement;
  private titleLabelSpan: Span | null = null;
  private mounted = false;
  private pendingBody: HTMLElement[] = [];
  private collapseHandler: ((e: TransitionEvent) => void) | null = null;
  private zSettled = false;

  constructor(opts: WindowSurfaceOptions) {
    super();
    this.opts = opts;
    this.name = opts.name;
    this._appSheets = opts.appSheets ?? null;

    this.cls("tk-window").cls("fade-in").rootCss(FRAME_CSS);
    this.el.dataset.name = opts.name;
    if (opts.group) this.el.dataset.group = opts.group;
    if (opts.groupLead) this.el.dataset.groupLead = "1";
    if (opts.dockTo) this.el.dataset.dockTo = opts.dockTo;
    if (opts.dockSide) this.el.dataset.dockSide = opts.dockSide;
    if (opts.dockAlign) this.el.dataset.dockAlign = opts.dockAlign;
    if (opts.minId) this.el.dataset.minId = opts.minId;
    if (opts.utility) this.el.dataset.utility = "1";
    if (opts.skin) this.el.dataset.skin = opts.skin;
    if (opts.document) this.el.dataset.document = "1";
    if (opts.resizeY) this.el.dataset.resizeY = "1";

    // ── Bare (non-`data-`) attributes ──
    // cb-window.js's window-manager/window-actions/cluster-dock queries read
    // these as PLAIN attributes (`[group="x"]`, `hasAttribute("sticky")`, …),
    // not `data-*`. Phase 3b generalized those queries to a shared
    // `:is(cb-window, .tk-window)` selector (js/window-manager/window-el.js),
    // so a WindowSurface has to carry the same bare attributes a `<cb-window>`
    // would for that union selector to keep matching identically once a
    // WindowSurface is actually constructed (Phase 3c) — this is pure
    // future-proofing today; nothing constructs one yet. Kept ALONGSIDE the
    // `data-*` mirror above (some callers, e.g. this class's own drag/dock
    // wiring, read the dataset form) rather than replacing it.
    this.el.setAttribute("name", opts.name);
    if (opts.group) this.el.setAttribute("group", opts.group);
    if (opts.groupLead) this.el.setAttribute("group-lead", "");
    if (opts.minId) this.el.setAttribute("min-id", opts.minId);
    if (opts.utility) this.el.setAttribute("utility", "");
    if (opts.document) this.el.setAttribute("document", "");
    if (opts.resizeY) this.el.setAttribute("resize-y", "");
    if (opts.sticky) this.el.setAttribute("sticky", "");
    if (opts.alwaysOnTop) this.el.setAttribute("always-on-top", "");
    if (opts.noResize) this.el.setAttribute("no-resize", "");
    if (opts.noClose) this.el.setAttribute("no-close", "");
    if (opts.noMinimize) this.el.setAttribute("no-minimize", "");
    if (opts.noMaximize) this.el.setAttribute("no-maximize", "");
    if (opts.noTitlebar) this.el.setAttribute("no-titlebar", "");
    if (opts.noActivate) this.el.setAttribute("no-activate", "");
    if (opts.dragAnywhere) this.el.setAttribute("drag-anywhere", "");
    this.el.setAttribute("label", opts.label ?? opts.name);

    this.absolute();
    this.flexCol();
    this.boxBorder();
    this.clip();
    this.border("rgb(var(--c-accent) / 0.55)");
    this.setInline("border-bottom-width", "0");
    this.bg("var(--bg-window)");
    this.shadow("2px 2px 0 rgb(var(--c-accent) / 0.2)");

    this.w(opts.width ?? 400);
    if (opts.height != null) this.h(opts.height);
    this.left(opts.left ?? 0);
    this.top(opts.top ?? 0);
    const band: ZBand = opts.sticky ? "sticky" : opts.alwaysOnTop ? "alwaysOnTop" : "windowBase";
    this.z(Z_BANDS[band]);
    void loadWindowManager().then((wm) => {
      if (this.zSettled) return; // activate() already assigned a real z
      const z = opts.sticky
        ? wm.nextStickyZ()
        : opts.alwaysOnTop
          ? wm.nextAlwaysOnTopZ()
          : wm.nextWindowZ();
      this.z(z);
    });

    if (opts.minimized) this.cls("minimized");

    // ── Titlebar ──
    const wantTitlebar = !opts.noTitlebar;
    if (wantTitlebar) {
      const tb = new Box()
        .cls("tk-window-titlebar")
        .flexRow()
        .justify("center")
        .relative()
        .h(opts.utility ? 14 : 20)
        .padX(6)
        .borderBottom("rgb(var(--c-accent) / 0.55)")
        .bg(
          "repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px)",
        );
      this.titlebarEl = tb;

      const btnSize = opts.utility ? 8 : 11;
      const barH = opts.utility ? 14 : 20;
      const btnTop = (barH - btnSize) / 2;
      const gap = opts.utility ? 10 : 14;
      const leftStart = opts.utility ? 4 : 6;

      const leftBtns: WinButton[] = [];
      if (!opts.noClose) {
        const b = new WinButton("close", btnSize);
        b.onClick(() => this.close());
        leftBtns.push(b);
      }
      if (!opts.noMinimize) {
        const b = new WinButton("min", btnSize);
        b.onClick(() => this.minimize());
        leftBtns.push(b);
      }
      if (!opts.noMaximize) {
        const b = new WinButton("max", btnSize);
        b.onClick(() => this.toggleMaximize());
        leftBtns.push(b);
      }
      leftBtns.forEach((b, i) => {
        b.absolute()
          .top(btnTop)
          .left(leftStart + i * gap);
        tb.child(b);
      });

      const titleSpan = new Span()
        .cls("tk-window-title")
        .font("'VT323', monospace")
        .size(opts.utility ? 11 : 16)
        .letterSpacing(0.05)
        .padX(10)
        .h(opts.utility ? 12 : 18)
        .lineHeight(opts.utility ? "12px" : "18px")
        .color("rgb(var(--c-fg) / 0.75)")
        .bg("var(--bg-button)")
        .maxW("calc(100% - 100px)")
        .ellipsis();
      if (!opts.document) titleSpan.upper();
      const labelText = new Span(opts.label ?? opts.name);
      this.titleLabelSpan = labelText;
      titleSpan.child(labelText);
      if (opts.labelSuffix) {
        titleSpan.child(new Span(opts.labelSuffix).cls("tk-window-title-suffix"));
      }
      tb.child(titleSpan);

      const collapseBtn = new WinButton("collapse", btnSize);
      collapseBtn
        .absolute()
        .top(btnTop)
        .right(opts.utility ? 4 : 6);
      collapseBtn.onClick(() => this.toggleCollapse());
      tb.child(collapseBtn);

      this.child(tb);

      tb.on("dblclick", (e) => {
        const path = (e as MouseEvent).composedPath();
        if (path.some((el) => el instanceof Element && el.closest?.(".tkw-btn"))) return;
        this.toggleCollapse();
      });
    }

    // ── Body ── a plain host div; the shadow root attaches lazily in
    // `mountToContent()` (see that method's comment for why).
    this.bodyHost = document.createElement("div");
    this.bodyHost.className = "tk-window-body";
    this.bodyHost.style.flex = "1 1 auto";
    this.bodyHost.style.minHeight = "0";
    this.bodyHost.style.display = "flex";
    this.bodyHost.style.flexDirection = "column";
    this.el.appendChild(this.bodyHost);

    // ── Resize handle ──
    if (!opts.noResize) {
      const r = new Box()
        .cls("tk-window-resize")
        .absolute()
        .bottom(0)
        .right(0)
        .w(10)
        .h(10)
        .cursor(opts.resizeY ? "ns-resize" : "nwse-resize")
        .z(10);
      this.child(r);
      this.wireResize(r);
    }

    if (!opts.noActivate) this.wireActivation();
    this.wireDrag();
  }

  // Reach the element's inline style directly for the handful of CSS
  // properties that have no public fluent Widget method (border-bottom-
  // width alone, as opposed to the full border shorthand). Only ever
  // called on `this` — never on a sibling/child widget, which would need
  // Widget's own (inaccessible-from-here) protected `set()`.
  private setInline(prop: string, value: string): void {
    this.el.style.setProperty(prop, value);
  }

  // ── Public API (cb-window parity) ──────────────────────────────────

  /** Same contract as CbWindow.setKeyHandler: the caller declares its
   *  handler once. A real WM integration (3c) would push/pop it on the
   *  keyboard broker stack on activate/deactivate; in 3a — with no
   *  cross-window activation wiring yet — this just stores the handler. */
  setKeyHandler(fn: (e: KeyboardEvent) => boolean | void): void {
    this._keyHandler = fn;
  }

  /** The shadow root on the body host. Falls back to the window's own
   *  element before mount, exactly like CbWindow.$root falls back to
   *  `this` before connect. */
  get $root(): ShadowRoot | HTMLElement {
    return this._contentRoot ?? this.el;
  }

  /** Retitle a live window — mirrors CbWindow.setTitle (updates the
   *  rendered label; the suffix span is untouched, matching the original's
   *  "preserves any .cb-title-suffix"). */
  setTitle(label: string | null | undefined): void {
    const text = label == null ? "" : String(label);
    this.el.setAttribute("label", text);
    this.titleLabelSpan?.text(text);
  }

  /** Size the window so the body's CONTENT box is exactly w×h — same
   *  self-correcting chrome-math loop as CbWindow.setBodySize. */
  setBodySize(w: number, h: number): void {
    if (!(w > 0) || !(h > 0)) return;
    const body = this.bodyHost;
    for (let pass = 0; pass < 4; pass++) {
      const cs = getComputedStyle(body);
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      const dw = w - (body.clientWidth - padX);
      const dh = h - (body.clientHeight - padY);
      if (Math.abs(dw) < 0.5 && Math.abs(dh) < 0.5) break;
      this.w(Math.round(this.el.offsetWidth + dw));
      this.h(Math.round(this.el.offsetHeight + dh));
    }
  }

  /** Set the outer height directly — the body host is a flex column, so a
   *  height:100%/flex child fills the space between chrome on its own
   *  (identical to CbWindow.applyHeight's comment). */
  applyHeight(h: number): void {
    this.h(h);
  }

  /** Raise this window: bump z within its band (real WM counters, see the
   *  header comment) and mark `.active`. Does NOT dim other windows or fan
   *  out to group members — that arbitration lives in `bringToFront` and
   *  isn't reachable from a WindowSurface yet (see the class doc comment).
   *  Calls `onActivate` last so 3c can layer the real cross-window logic. */
  activate(): void {
    this.zSettled = true;
    void loadWindowManager().then((wm) => {
      const z = this.opts.sticky
        ? wm.nextStickyZ()
        : this.opts.alwaysOnTop
          ? wm.nextAlwaysOnTopZ()
          : wm.nextWindowZ();
      this.z(z);
    });
    this.el.classList.add("active");
    this.opts.onActivate?.(this);
  }

  /** Direct active-flag setter — for a caller (3c's WM bridge) that already
   *  did its own cross-window arbitration and just needs to paint this
   *  window's state, without re-raising its z. */
  setActive(active: boolean): void {
    this.el.classList.toggle("active", active);
  }

  /** Window-shade toggle. Same visual contract as CbWindow.toggleCollapse
   *  (body height animates to 0 / natural, outer height mirrors it when the
   *  window has an explicit height) — WITHOUT the cluster-member-shifting
   *  half (shiftMembers/shiftPanelHeights/columnMembersFor), which is
   *  Phase-3b cluster-docking territory. A single (non-clustered) window
   *  collapses/expands identically to the original. */
  toggleCollapse(): void {
    const body = this.bodyHost;
    const isCollapsed = this.el.classList.contains("collapsed");

    if (this.collapseHandler) {
      body.removeEventListener("transitionend", this.collapseHandler as EventListener);
      this.collapseHandler = null;
    }

    const titlebarH = this.titlebarEl?.el.offsetHeight ?? 0;
    const bordersV = this.el.offsetHeight - this.el.clientHeight;
    const collapsedH = titlebarH + bordersV;
    const hadHeight = !!this.el.style.height;

    if (isCollapsed) {
      this.el.classList.remove("collapsed");
      const stored = parseFloat(this.el.dataset.collapsedFromHeight || "");
      const target = stored ? Math.max(0, stored - collapsedH) : body.scrollHeight;
      body.style.height = "0px";
      void body.offsetHeight;
      body.style.transition = "height 0.15s ease";
      body.style.height = target + "px";
      if (hadHeight) {
        this.el.style.transition = "height 0.15s ease";
        this.h(stored || collapsedH + target);
        delete this.el.dataset.collapsedFromHeight;
      }
      const onEnd = (e: TransitionEvent) => {
        if (e.propertyName !== "height") return;
        body.style.height = "";
        body.style.transition = "";
        body.removeEventListener("transitionend", onEnd);
        this.collapseHandler = null;
        this.el.style.transition = "";
      };
      this.collapseHandler = onEnd;
      body.addEventListener("transitionend", onEnd);
    } else {
      const fullOuterH = this.el.offsetHeight;
      const oldH = body.offsetHeight;
      body.style.height = oldH + "px";
      void body.offsetHeight;
      this.el.classList.add("collapsed");
      body.style.transition = "height 0.15s ease";
      body.style.height = "0px";
      if (hadHeight) {
        this.el.dataset.collapsedFromHeight = String(fullOuterH);
        this.el.style.transition = "height 0.15s ease";
        this.h(collapsedH);
      }
      const onEnd = (e: TransitionEvent) => {
        if (e.propertyName !== "height") return;
        body.style.transition = "";
        body.removeEventListener("transitionend", onEnd);
        this.collapseHandler = null;
        this.el.style.transition = "";
      };
      this.collapseHandler = onEnd;
      body.addEventListener("transitionend", onEnd);
    }
  }

  close(): void {
    this.opts.onClose?.();
  }
  minimize(): void {
    this.el.classList.add("minimized");
    this.opts.onMinimize?.();
  }
  toggleMaximize(): void {
    this.el.classList.toggle("maximized");
    this.opts.onMaximize?.();
  }

  /** Append a widget's element into the body shadow root (or queue it until
   *  `mountToContent` attaches the shadow). Not part of cb-window's API —
   *  cb-window's equivalent is "author-supplied light-DOM children before
   *  connect", which has no toolkit analog (widgets compose via `.child()`
   *  after construction) — this is the seam a 3c caller / this file's own
   *  verification harness uses to put content in the window. */
  body(w: Widget): this {
    this.own(() => w.dispose());
    if (this._contentRoot) this._contentRoot.appendChild(w.el);
    else this.pendingBody.push(w.el);
    return this;
  }

  /** Mount into `#content` (or a caller-supplied container — the
   *  verification harness and any host without a `#content` desktop pass
   *  one explicitly). Attaches the body's shadow root HERE — mirroring
   *  cb-window's connectedCallback timing, where `_appSheets` must be set
   *  on the instance before the element is inserted
   *  (`win._appSheets = sheets; document.body.appendChild(win)`).
   *  Idempotent. */
  mountToContent(container?: HTMLElement): this {
    if (this.mounted) return this;
    this.mounted = true;
    const target = container ?? document.getElementById("content") ?? document.body;
    const shadow = this.bodyHost.attachShadow({ mode: "open" });
    if (this._appSheets) shadow.adoptedStyleSheets = this._appSheets;
    this._contentRoot = shadow;
    for (const el of this.pendingBody) shadow.appendChild(el);
    this.pendingBody = [];
    target.appendChild(this.el);
    return this;
  }

  // ── Activation (pointerdown → activate, minus cross-window arbitration) ──
  private wireActivation(): void {
    let swallowClick = false;
    this.el.addEventListener("pointerdown", (e) => {
      const t = e.target as HTMLElement;
      if (t.closest(".tkw-btn--close, .tkw-btn--min, .tkw-btn--collapse")) return;
      const wasInactive = !this.el.classList.contains("active");
      this.activate();
      if (wasInactive && !t.closest(".tk-window-titlebar")) swallowClick = true;
    });
    this.el.addEventListener(
      "click",
      (e) => {
        if (swallowClick) {
          e.preventDefault();
          e.stopPropagation();
          swallowClick = false;
        }
      },
      true,
    );
  }

  // ── Drag ── (Widget.draggable() primitive + drag-math's snap — see the
  // class doc comment for how the motion differs from cb-window's separate
  // transform-overlay technique)
  private wireDrag(): void {
    const dragAnywhere = !!this.opts.dragAnywhere;
    const wholeWindowSource = !this.titlebarEl || dragAnywhere;
    const handle: Widget = wholeWindowSource ? this : (this.titlebarEl as Box);
    const ignoreParts = [".tkw-btn"];
    if (wholeWindowSource) {
      ignoreParts.push(
        "textarea",
        "input",
        "button",
        "select",
        '[contenteditable=""]',
        '[contenteditable="true"]',
        ".tk-window-resize",
        "[data-no-drag]",
      );
    }
    const ignore = ignoreParts.join(", ");

    let startLeft = 0;
    let startTop = 0;
    let clamp: ((l: number, t: number) => { left: number; top: number }) | null = null;
    void loadWindowManager().then((wm) => {
      clamp = (l, t) => wm.clampToViewport(this.el, l, t);
    });

    this.draggable({
      handle,
      ignore,
      snap: CELL,
      cursor: dragAnywhere ? "var(--cursor-grabbing)" : undefined,
      onStart: () => {
        startLeft = parseFloat(this.el.style.left) || 0;
        startTop = parseFloat(this.el.style.top) || 0;
        this.el.style.transition = "none";
        this.el.classList.add("dragging");
        if (dragAnywhere) document.documentElement.classList.add("cb-window-dragging");
      },
      onMove: (info) => {
        const rawL = startLeft + info.dx;
        const rawT = startTop + info.dy;
        const { left, top } = clamp ? clamp(rawL, rawT) : { left: rawL, top: rawT };
        this.left(left);
        this.top(top);
      },
      onEnd: () => {
        this.el.style.transition = "";
        this.el.classList.remove("dragging");
        this.el.classList.add("settling");
        if (dragAnywhere) document.documentElement.classList.remove("cb-window-dragging");
        // Snap fully onto the grid on release (cb-window resets its
        // transform-overlay to 0 here; we instead resolve the position
        // itself to the pure snapped value — see the class doc comment).
        const l = parseFloat(this.el.style.left) || 0;
        const t = parseFloat(this.el.style.top) || 0;
        this.left(snapToCell(l, CELL));
        this.top(snapToCell(t, CELL));
        setTimeout(() => this.el.classList.remove("settling"), SETTLE_MS);
        this.el.classList.remove("snapped");
        delete this.el.dataset.snapRegion;
        this.opts.onGeomChanged?.();
      },
    });
  }

  // ── Resize ── (same Widget.draggable() + drag-math reuse as drag)
  private wireResize(handleWidget: Box): void {
    let startW = 0;
    let startH = 0;
    let minW = 220;
    let minH = 60;
    let aspect: { r: number; chromeW: number; chromeH: number } | null = null;
    const yOnly = !!this.opts.resizeY;

    handleWidget.draggable({
      axis: yOnly ? "y" : "both",
      snap: CELL,
      onStart: () => {
        startW = this.el.offsetWidth;
        startH = this.el.offsetHeight;
        minW =
          this.opts.minWidth === "content"
            ? this.measureContentMin().w
            : (this.opts.minWidth as number) || 220;
        minH =
          this.opts.minHeight === "content"
            ? this.measureContentMin().h
            : (this.opts.minHeight as number) || 60;
        aspect = null;
        if (this.opts.aspectBody && !yOnly) {
          const [aw, ah] = this.opts.aspectBody.split("/").map(Number);
          if (aw > 0 && ah > 0) {
            aspect = {
              r: ah / aw,
              chromeW: startW - this.bodyHost.offsetWidth,
              chromeH: startH - this.bodyHost.offsetHeight,
            };
          }
        }
      },
      onMove: (info) => {
        const rawW = yOnly ? startW : Math.max(minW, startW + info.dx);
        const w = Math.max(minW, rawW);
        const h = aspect
          ? Math.round((w - aspect.chromeW) * aspect.r) + aspect.chromeH
          : Math.max(minH, startH + info.dy);
        if (!yOnly) this.w(w);
        if (yOnly) {
          const th = this.titlebarEl?.el.offsetHeight ?? 0;
          this.h(h);
          this.bodyHost.style.height = h - th + "px";
        } else {
          this.applyHeight(h);
        }
      },
      onEnd: () => {
        this.el.classList.add("settling");
        this.el.classList.remove("snapped");
        delete this.el.dataset.snapRegion;
        setTimeout(() => this.el.classList.remove("settling"), SETTLE_MS);
        this.opts.onGeomChanged?.();
      },
    });
  }

  // Same measurement technique as cb-window's measureContentMin: briefly
  // swap to min-content, read, restore — synchronous, no intermediate paint.
  private measureContentMin(): { w: number; h: number } {
    const body = this.bodyHost;
    const prev = {
      bodyW: body.style.width,
      bodyH: body.style.height,
      winW: this.el.style.width,
      winH: this.el.style.height,
    };
    body.style.width = "min-content";
    body.style.height = "min-content";
    this.el.style.width = "min-content";
    this.el.style.height = "min-content";
    const w = this.el.offsetWidth;
    const h = this.el.offsetHeight;
    body.style.width = prev.bodyW;
    body.style.height = prev.bodyH;
    this.el.style.width = prev.winW;
    this.el.style.height = prev.winH;
    return { w, h };
  }
}

export type { ClickInfo };
