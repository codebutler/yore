// sdk/platform/window.ts — the interned window handle (#627 Phase 4 / #874 W1).
//
// A desktop window is an element. That fact is the window system's single
// biggest layering leak: every program that wants a window's geometry, its
// state, or its identity has had to hold an `HTMLElement` (or an `unknown`
// with the element still inside it) and poke `style` / `classList` / `dataset`
// directly. This module is where that fact stops. Platform is the ONLY layer
// that knows a window is an element; everything above holds a `WindowHandle`.
//
// ── Interning is a correctness precondition, not a nicety ────────────────────
// `windowHandle()` mints exactly ONE handle per window element and caches it in
// a `WeakMap`, so `a === b` iff they name the same window. Five identity-keyed
// collections in the window layer depend on that — the window-manager's
// `activeStack` array, its `windows` Set, `windowOwners`, its observer map, and
// gui-app's `instances`/`instanceValues` WeakMaps. A non-interned wrapper would
// silently break all of them (symptoms: two taskbar buttons for one window;
// closing A closes B). `window.test.ts` pins it.
//
// ── What lives here ──────────────────────────────────────────────────────────
// * frame geometry, including the hosted-canvas indirection — absorbed WHOLE
//   from `js/window-frame.ts`, which is deleted (its four subtly-different
//   reads are `frame()`/`liveFrame()`/`screenRect()`/`styleRect()` now, and the
//   hosting distinction stops leaking to callers)
// * identity, and the typed `WindowFlags` state model — the enumerated
//   vocabulary that the window layer's ~100 `classList` calls and ~100
//   `dataset` writes have been using as storage, change-notification, and CSS
//   trigger all at once. W1 defines and implements it; the wholesale conversion
//   of those call sites is W5's (see docs/superpowers/specs/2026-08-12-627-
//   window-mechanics-policy-split.md). Any window class/dataset key NOT in
//   `FLAG_STORAGE` (or a typed field like `snapRegion`) is a finding.
//
// ── What did NOT move (honest scope, #874 W1) ────────────────────────────────
// `js/window-manager/window-el.ts` is UNTOUCHED. The design doc has W1 absorb
// it too, but it has 20+ importers across the tree (every taskbar/desktop/
// scripting/game file that runs `document.querySelectorAll(WINDOW_SEL)` or asks
// "is this window minimized"), and the epic forbids a compatibility re-export —
// so absorbing it means either a shim or dragging 20 unrelated files into this
// wave. Neither is acceptable, so its selector, its `closestWindow`/`isWindowEl`
// predicates, and its `WindowEl` expando interface all stay where they are.
// Those predicates become `handle.flag(...)` reads in the wave that carries
// their callers (W3/W5), and the expandos become handle-keyed WeakMaps in W6.
//
// ── The hosted-frame indirection (why geometry is not just `el.style`) ───────
// When permanent html-in-canvas hosts are active, each window lives inside a
// `yore-win-host` canvas; left/top/width/height/z-index belong on THAT host,
// not the child (the child is `position:static` and fills the host). Callers
// MUST go through the handle instead of poking `win.style` — there is no CSSOM
// interceptor. With hosts off, the frame box IS the window and these are
// ordinary style writes. Above this module the distinction is invisible.
//
// ── Not here yet (stated plainly) ────────────────────────────────────────────
// `onFlagsChange`, `onDesktopPointerDown()`, and the chrome setters are part
// of the handle's designed surface but have NO caller until W3/W5 put the
// window-manager and window-actions onto handles. They land in the wave that
// consumes them, per this project's "widen the surface only when a real
// caller appears" rule — an unused API here would be a guess at a shape, not
// a seam. (W2 landed `onGeomSettled`'s listener registry + `emitGeomSettled`,
// `onDisconnect`, and `desktopRoot()` — the frame inversion consumes all
// three. The gesture/INTENT value events live on the frame widget itself,
// `sdk/gui/window-surface.ts`, where the policy binders subscribe at mount.)

import { pointerSampleFrom, type Dispose, type PointerSample } from "./dom.ts";

/** The class a mounted window's frame element carries (a `WindowSurface`'s
 *  `.yore-window` div — the `<yore-window>` custom element is retired).
 *  Deliberately private: the tree-wide `document.querySelectorAll(WINDOW_SEL)`
 *  callers still import the selector from `js/window-manager/window-el.ts`,
 *  because turning those queries into registry reads is W3's job and moving
 *  the constant alone would only relocate them. `sdk/platform/dom.ts` and
 *  `sdk/platform/engine-host.ts` keep their own private copies of the literal
 *  for the same reason they always have (no `js/` import from platform). */
const WINDOW_CLASS = "yore-window";

/** Class on the `<canvas>` that hosts a window when html-in-canvas hosting is
 *  on — see the hosted-frame note in the module header. */
export const WIN_HOST_CLASS = "yore-win-host";

/** A window frame rectangle in CSS pixels. Deliberately NOT `sdk/platform/dom.ts`'s
 *  `Rect` (which carries `right`/`bottom` from `getBoundingClientRect`): frame
 *  geometry is authored as left/top/width/height and round-trips through
 *  `setFrame` in exactly that shape. */
export interface FrameRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A partial frame write. Numbers are CSS px; strings pass through verbatim
 *  (`"50%"`, `"auto"`); `null` removes the property. Only the keys PRESENT are
 *  touched — `setFrame({ left: 10 })` leaves size and z-index alone. */
export type FrameGeom = {
  left?: string | number | null;
  top?: string | number | null;
  width?: string | number | null;
  height?: string | number | null;
  zIndex?: string | number | null;
};

/** The authored frame as raw CSS strings — what the frame box's inline style
 *  literally holds. The maximize/snap path stashes one of these and writes it
 *  back verbatim, so an empty string ("never authored") must survive the
 *  round-trip; `frame()` (numbers) would collapse that to 0. */
export interface FrameSnapshot {
  left: string;
  top: string;
  width: string;
  height: string;
  zIndex: string;
}

/** The complete enumerated state a window frame can be in. This is the typed
 *  replacement for the class/dataset soup — every entry maps to exactly one
 *  legacy marker in `FLAG_STORAGE` below, and that table is the audit: a class
 *  or `data-*` key on a window that is not in it is a finding, not a feature. */
export interface WindowFlags {
  /** Frontmost/focused window (drives the `.active` frame chrome). */
  active: boolean;
  /** Minimized to the taskbar. */
  minimized: boolean;
  /** Maximized to the working area. */
  maximized: boolean;
  /** Snapped/tiled to a screen region (see `snapRegion`). */
  snapped: boolean;
  /**
   * Window-shaded — rolled up to its titlebar (`WindowSurface.toggleCollapse`).
   *
   * The saved pre-collapse height that expanding restores (`WindowSurface`'s
   * `data-collapsed-from-height`) deliberately gets NO typed field here, unlike
   * `snapRegion`. It is not a state the window is IN; it is the value needed to
   * LEAVE one — the exact role `_preMaxRect` plays for maximize/snap, which is
   * likewise absent from this enumeration (it is a `WindowEl` expando, and the
   * expandos become handle-keyed WeakMaps in W6 — see the module header). The
   * region, by contrast, earns a field because two OTHER modules read it
   * (`js/window-actions.ts`'s same-region toggle, the window-manager's re-tile);
   * the collapse height has exactly one reader — the frame's own
   * `toggleCollapse`, which writes and consumes it within one animation. Giving
   * it a platform accessor with no caller would be guessing at a shape W5/W6
   * will settle when it unifies this with `_preMaxRect`'s restore bookkeeping.
   */
  collapsed: boolean;
  /** Faded in and painting — the `.fade-in.visible` pair; a window without it
   *  rests at `opacity: 0`. */
  visible: boolean;
  /** Hidden/closed (mid fade-out, or mounted `startClosed`). */
  closed: boolean;
  /** A show/hide/minimize animation is in flight. */
  animating: boolean;
  /** The user closed it (as opposed to a programmatic hide) — restores the
   *  cluster open-state on next launch. */
  userClosed: boolean;
  /** Has unsaved changes (drives the close-confirm prompt). */
  dirty: boolean;
  /** Requesting attention (flashes its taskbar button). */
  attention: boolean;
  /** Detached from its cluster lead. */
  detached: boolean;
  /** Parked on a non-current virtual desktop. */
  offDesktop: boolean;
}

type FlagStorage =
  | { kind: "class"; key: string }
  | { kind: "data"; key: string }
  | { kind: "attr"; key: string };

/**
 * Where each flag physically lives today. Exported (and tested) because it IS
 * the enumeration — the risk in converting ~200 `classList`/`dataset` writes is
 * not any single edit, it is that the *set* of markers was never written down
 * anywhere. The values are the legacy spellings verbatim; changing one changes
 * what CSS matches.
 */
export const FLAG_STORAGE: { readonly [K in keyof WindowFlags]: FlagStorage } = {
  active: { kind: "class", key: "active" },
  minimized: { kind: "class", key: "minimized" },
  maximized: { kind: "class", key: "maximized" },
  snapped: { kind: "class", key: "snapped" },
  collapsed: { kind: "class", key: "collapsed" },
  visible: { kind: "class", key: "visible" },
  // `yore-ws-hidden` (virtual desktops) is a class, not `data-workspace` —
  // membership is the dataset field, this is the parked-ness it implies.
  offDesktop: { kind: "class", key: "yore-ws-hidden" },
  closed: { kind: "data", key: "closed" },
  animating: { kind: "data", key: "animating" },
  userClosed: { kind: "data", key: "userClosed" },
  detached: { kind: "data", key: "detached" },
  // `data-dirty` is written as a plain attribute (value "1") by
  // window-actions' `setWindowDirty`, and `document-window.ts` reads it with
  // `hasAttribute`. Same storage either way; spelled as an attr so the write
  // keeps its exact legacy form.
  dirty: { kind: "attr", key: "data-dirty" },
  attention: { kind: "attr", key: "attention" },
};

const FLAG_KEYS = Object.keys(FLAG_STORAGE) as (keyof WindowFlags)[];

/**
 * z-index is unitless — the px formatter would write `101px`, which browsers
 * reject (computed stays `auto`, so stacking silently falls back to DOM order).
 * Exported for the bun gate; `setFrame` is the only runtime caller.
 */
export function formatZIndex(v: string | number | null | undefined): string | null {
  if (v == null || v === "") return null;
  return String(v);
}

function cssLen(v: string | number | null | undefined): string | null {
  if (v == null || v === "") return null;
  return typeof v === "number" ? `${v}px` : String(v);
}

function setProp(el: HTMLElement, prop: string, v: string | number | null | undefined) {
  const css = cssLen(v);
  if (css == null) el.style.removeProperty(prop);
  else el.style.setProperty(prop, css);
}

function syncHostBacking(host: HTMLCanvasElement) {
  // DPR-sized, matching js/html-canvas.ts's syncBackingStore + drawChild's
  // device coordinates. Those three have to agree: a CSS-sized backing store
  // here renders the window at half size on a Retina display.
  const dpr = window.devicePixelRatio || 1;
  const cssW = parseFloat(host.style.width) || host.getBoundingClientRect().width || 1;
  const cssH = parseFloat(host.style.height) || host.getBoundingClientRect().height || 1;
  const w = Math.max(1, Math.ceil(cssW * dpr));
  const h = Math.max(1, Math.ceil(cssH * dpr));
  if (host.width !== w) host.width = w;
  if (host.height !== h) host.height = h;
}

function requestHostPaints(host: HTMLCanvasElement) {
  (host as { requestPaint?: () => void }).requestPaint?.();
  const screen = document.getElementById("yore-screen");
  if (screen instanceof HTMLCanvasElement && screen !== host) {
    (screen as { requestPaint?: () => void }).requestPaint?.();
  }
}

/** Options for `WindowHandle.beginTitleEdit` — in-place titlebar-label
 *  editing (document rename). Platform/frame own the contenteditable,
 *  select-all range, focus, and Enter/Escape/blur mechanics; the program
 *  supplies the seed text and receives a string. */
export interface TitleEditOpts {
  /** Seed text, already stripped of the dirty marker by the program. */
  initial: string;
  /** Enter, or blur with a changed value. The label has already been
   *  restored to a non-editable state before this fires. */
  onCommit(next: string): void;
  /** Escape, or blur with an unchanged value. */
  onCancel(): void;
}

export interface WindowKeySample {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
  inText: boolean;
  inLocalControl?: boolean;
  preventDefault(): void;
}

/** The intern cache: one handle per window element for the element's lifetime
 *  (WeakMap — entries are collectable once the element is unreachable). Both
 *  entry points (`windowHandle()` and `WindowHandle._mint`) consult and
 *  populate THIS map, so duplicate minting is impossible by construction. */
const handles = new WeakMap<object, WindowHandle>();

/**
 * One mounted desktop window, as everything above `sdk/platform/` sees it.
 *
 * Identity-comparable (see the interning note in the module header): hold it in
 * a `Set`, key a `WeakMap` with it, `filter(w => w !== other)` — all behave
 * exactly as the element-keyed code they replace.
 */
export class WindowHandle {
  /** @internal — construct via `windowHandle()`, never directly: a second
   *  handle for the same window would break every identity-keyed collection. */
  private constructor(private readonly win: HTMLElement) {}

  /** @internal — the interning factory's construction point. Interns HERE
   *  (an @internal marker can't restrict a public static during the staged
   *  migration), so even a stray direct call cannot mint a second handle for
   *  an already-interned window: it returns the cached one. `windowHandle()`
   *  remains the public entry — it adds the handle-passthrough and
   *  non-object guards this raw path deliberately lacks. */
  static _mint(win: HTMLElement): WindowHandle {
    let h = handles.get(win);
    if (!h) {
      h = new WindowHandle(win);
      handles.set(win, h);
    }
    return h;
  }

  // ── node access (the platform boundary) ─────────────────────────────────
  /** This window's frame element for existing DOM-owning code that still
   *  operates directly on the native frame. */
  node(): HTMLElement {
    return this.win;
  }

  /** The element that owns this window's desktop frame geometry — the host
   *  `<canvas>` when html-in-canvas hosting is on, otherwise the window itself.
   *  Above platform, prefer the geometry methods; this exists for the DOM-side
   *  animation code (the sheet slide's transition + rAF bookkeeping) that W4/W6
   *  port. */
  frameNode(): HTMLElement {
    return this.frameEl();
  }

  private frameEl(): HTMLElement {
    const p = this.win.parentElement;
    if (p instanceof HTMLCanvasElement && p.classList.contains(WIN_HOST_CLASS)) return p;
    return this.win;
  }

  /** True when this window is wrapped in an html-in-canvas host (so its
   *  geometry lives on the host, not the window element). */
  isHosted(): boolean {
    return this.frameEl() !== this.win;
  }

  // ── identity ────────────────────────────────────────────────────────────
  /** The window's unique `name` (set at mount from the manifest title — stored
   *  as `name` because HTML's `title` would render a native tooltip). */
  name(): string {
    return this.win.getAttribute("name") ?? "";
  }
  /** The user-facing titlebar label override, falling back to the window name. */
  label(): string {
    return this.win.getAttribute("label") ?? this.name();
  }
  /** The owning app id (`app="calc"`). */
  app(): string | null {
    return this.win.getAttribute("app");
  }
  /** The cluster group id shared by a multi-window app (`group="amp"`). */
  group(): string | null {
    return this.win.getAttribute("group");
  }

  // ── state ───────────────────────────────────────────────────────────────
  /** The window's complete typed state. Reads live storage each call — cheap
   *  (attribute/class reads), and never stale. */
  flags(): Readonly<WindowFlags> {
    const out = {} as WindowFlags;
    for (const k of FLAG_KEYS) out[k] = this.flag(k);
    return out;
  }

  /** One flag, without materializing the whole record. */
  flag(name: keyof WindowFlags): boolean {
    const spec = FLAG_STORAGE[name];
    if (spec.kind === "class") return this.win.classList.contains(spec.key);
    if (spec.kind === "data") return !!this.win.dataset[spec.key];
    return this.win.hasAttribute(spec.key);
  }

  /** Set the flags named in `patch`; untouched flags keep their value. Writes
   *  the exact legacy marker (`"1"` for a `data-*`, `""` for a bare attribute)
   *  so CSS and the un-ported readers see no difference. */
  setFlags(patch: Partial<WindowFlags>): void {
    for (const k of FLAG_KEYS) {
      const v = patch[k];
      if (v === undefined) continue;
      const spec = FLAG_STORAGE[k];
      if (spec.kind === "class") this.win.classList.toggle(spec.key, v);
      else if (spec.kind === "data") {
        if (v) this.win.dataset[spec.key] = "1";
        else delete this.win.dataset[spec.key];
      } else if (v) this.win.setAttribute(spec.key, spec.key === "data-dirty" ? "1" : "");
      else this.win.removeAttribute(spec.key);
    }
  }

  /**
   * WHICH region a snapped window is tiled to ("left", "top-right", …), or null
   * when it isn't snapped. Deliberately NOT folded into `WindowFlags`: `snapped`
   * is a boolean, and the region drives two behaviors a boolean would silently
   * lose — same-region re-snap toggles the window back out, and the WM re-tiles
   * every snapped window from this value when the working area changes. A
   * typed field, so the enumeration in `FLAG_STORAGE` stays honest about being
   * booleans-only.
   */
  snapRegion(): string | null {
    return this.win.dataset.snapRegion || null;
  }
  setSnapRegion(region: string | null): void {
    if (region == null) delete this.win.dataset.snapRegion;
    else this.win.dataset.snapRegion = region;
  }

  // ── geometry ────────────────────────────────────────────────────────────
  /** The authored frame in CSS px, falling back to the frame's layout box for
   *  a dimension that was never authored. The layout coordinates every drag,
   *  clamp, cascade, and dock computation works in. */
  frame(): FrameRect {
    const f = this.frameStyle();
    const box = this.frameEl();
    const r = box.getBoundingClientRect();
    return {
      left: parseFloat(f.left) || 0,
      top: parseFloat(f.top) || 0,
      width: parseFloat(f.width) || r.width || 0,
      height: parseFloat(f.height) || r.height || 0,
    };
  }

  /** The authored frame as raw CSS strings — see `FrameSnapshot`. */
  frameStyle(): FrameSnapshot {
    const box = this.frameEl();
    return {
      left: box.style.left,
      top: box.style.top,
      width: box.style.width,
      height: box.style.height,
      zIndex: box.style.zIndex,
    };
  }

  /**
   * The live (possibly mid-transition) frame position in CSS px. `frame()`
   * reads inline style, which jumps to the END value the moment a CSS
   * left/top transition is assigned — sheet glue and dim sync must use this so
   * they track a parent while it slides to make room.
   */
  liveFrame(): FrameRect {
    const box = this.frameEl();
    const cs = getComputedStyle(box);
    const left = parseFloat(cs.left);
    const top = parseFloat(cs.top);
    const width = parseFloat(cs.width);
    const height = parseFloat(cs.height);
    if (Number.isFinite(left) && Number.isFinite(top)) {
      return {
        left,
        top,
        width: width > 0 ? width : box.offsetWidth || 0,
        height: height > 0 ? height : box.offsetHeight || 0,
      };
    }
    return this.frame();
  }

  /**
   * The frame's box in screen (viewport) space — the HOST canvas's box when
   * hosted, not the window's box inside it. Effects (genie, maximize morph)
   * capture the host bitmap and must place their overlay on THIS rect.
   */
  screenRect(): FrameRect {
    const r = this.frameEl().getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }

  /**
   * The screen box IMPLIED by the authored frame styles under the
   * drawElementImage hit-test matrix (`transform-origin: 0 0` + a pure CSS-px
   * translate). Use when the live transform is stale — right after `setFrame`
   * while the host is skipped from the screen composite, so `onpaint` hasn't
   * refreshed `style.transform`. Matches `screenRect()` once paint catches up.
   *
   * The authored sizes ARE the screen sizes: the DPR lives in the host's
   * backing store and in drawChild's draw coordinates, never in the hit-test
   * matrix (js/html-canvas.ts). This used to multiply by devicePixelRatio to
   * cancel a DPR scale that shouldn't have been there — which is also why every
   * window painted 2× on a Retina display.
   */
  styleRect(): FrameRect {
    const box = this.frameEl();
    const width = parseFloat(box.style.width);
    const height = parseFloat(box.style.height);
    if (!(width > 0) || !(height > 0)) return this.screenRect();
    const left = parseFloat(box.style.left);
    const top = parseFloat(box.style.top);
    return {
      left: Number.isFinite(left) ? left : 0,
      top: Number.isFinite(top) ? top : 0,
      width,
      height,
    };
  }

  /**
   * Write frame geometry. Hosted windows: position/z-index go to the host
   * only; width/height update both host and child (and refresh the host
   * bitmap). Unhosted: ordinary style writes on the window.
   */
  setFrame(geom: FrameGeom): void {
    const box = this.frameEl();
    const hosted = box !== this.win;
    let sized = false;

    if ("left" in geom) setProp(box, "left", geom.left);
    if ("top" in geom) setProp(box, "top", geom.top);
    if ("zIndex" in geom) {
      const z = formatZIndex(geom.zIndex);
      if (z == null) box.style.removeProperty("z-index");
      else box.style.setProperty("z-index", z);
    }

    if ("width" in geom) {
      setProp(box, "width", geom.width);
      if (hosted) setProp(this.win, "width", geom.width);
      sized = true;
    }
    if ("height" in geom) {
      setProp(box, "height", geom.height);
      if (hosted) setProp(this.win, "height", geom.height);
      sized = true;
    }

    if (hosted && box instanceof HTMLCanvasElement) {
      if (sized) syncHostBacking(box);
      requestHostPaints(box);
    }
  }

  /** Move the authored desktop frame with an optional typed transition. */
  moveTo(left: number, top: number, durationMs = 0): Promise<void> {
    const duration = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
    if (duration === 0) {
      this.setFrame({ left, top });
      return Promise.resolve();
    }

    const box = this.frameEl();
    const previous = box.style.getPropertyValue("transition");
    box.style.setProperty(
      "transition",
      `left ${duration}ms ease-in-out, top ${duration}ms ease-in-out`,
    );
    requestAnimationFrame(() => this.setFrame({ left, top }));
    return new Promise((resolve) => {
      setTimeout(() => {
        box.style.setProperty("transition", previous);
        resolve();
      }, duration + 30);
    });
  }

  // ── chrome / per-window presentation ────────────────────────────────────
  /** The structural frame skin (`skin="paper"` — Stickies' note look), or null
   *  for the standard frame. */
  skin(): string | null {
    return this.win.getAttribute("skin");
  }
  setSkin(skin: string | null): void {
    if (skin == null) this.win.removeAttribute("skin");
    else this.win.setAttribute("skin", skin);
  }

  /** The window's color id (`data-color`) — the skin's palette selector, read
   *  back by the app that owns the window and by its context menu. */
  colorId(): string | undefined {
    return this.win.dataset.color;
  }
  setColorId(id: string | undefined): void {
    if (id === undefined) delete this.win.dataset.color;
    else this.win.dataset.color = id;
  }

  /** "Pinned" — stays put and keeps no taskbar button (`sticky` +
   *  `no-task-button`, which the taskbar reads when deciding to build one). */
  pinned(): boolean {
    return this.win.hasAttribute("sticky");
  }
  /** Raised in the dedicated always-on-top z band. */
  alwaysOnTop(): boolean {
    return this.win.hasAttribute("always-on-top");
  }
  /** Whether policy may maximize or snap this frame. */
  canMaximize(): boolean {
    return !this.win.hasAttribute("no-maximize");
  }
  /** True for the root window in a docked multi-window group. */
  clusterLead(): boolean {
    return this.win.hasAttribute("group-lead");
  }
  setPinned(on: boolean): void {
    if (on) {
      this.win.setAttribute("sticky", "");
      this.win.setAttribute("no-task-button", "");
    } else {
      this.win.removeAttribute("sticky");
      this.win.removeAttribute("no-task-button");
    }
  }

  /** Update the persisted dock relationship for this cluster member. */
  setDock(targetName: string, side: string): void {
    this.win.dataset.dockTo = targetName;
    this.win.dataset.dockSide = side;
  }

  /** Paint the transient frame state used while cluster members are carried. */
  setDragVisual(phase: "dragging" | "settling"): void {
    this.win.style.transition = phase === "dragging" ? "none" : "";
    this.win.classList.toggle("dragging", phase === "dragging");
    this.win.classList.toggle("settling", phase === "settling");
  }

  clearSettlingVisual(): void {
    this.win.classList.remove("settling");
  }

  /** Set a CSS custom property on the frame. Custom properties inherit through
   *  the shadow boundary, so this is how a per-window palette reaches both the
   *  frame chrome and the app body (Stickies' paper colors). */
  setStyleVar(name: string, value: string): void {
    this.win.style.setProperty(name, value);
  }

  /** Set the semantic title through the frame owner's installed title hook. */
  setTitle(title: string): void {
    (this.win as HTMLElement & { setTitle?: (value: string) => void }).setTitle?.(title);
  }

  /** Size the app body while keeping frame chrome in the calculation. */
  setBodySize(width: number, height: number): void {
    (
      this.win as HTMLElement & { setBodySize?: (width: number, height: number) => void }
    ).setBodySize?.(width, height);
  }

  /** Toggle the guest-client decoration mode used by Wayland surfaces. */
  setClientDecorated(on: boolean): void {
    this.win.classList.toggle("wl-csd", on);
    this.win.toggleAttribute("no-titlebar", on);
    this.win.toggleAttribute("no-resize", on);
  }

  /** Include or exclude this window from task-button discovery. */
  setTaskButtonHidden(hidden: boolean): void {
    this.win.toggleAttribute("no-task-button", hidden);
  }

  /** Control overflow on the implementation-owned body host. */
  setBodyOverflow(value: string): void {
    const body = this.win.querySelector<HTMLElement>("yore-body");
    if (body) body.style.overflow = value;
  }

  /** Install the program-level key handler without exposing KeyboardEvent. */
  setKeyHandler(handler: ((event: WindowKeySample) => boolean | void) | null): void {
    const frame = this.win as HTMLElement & {
      _keyHandler?: ((event: KeyboardEvent) => boolean | void) | null;
      setKeyHandler?: (handler: ((event: KeyboardEvent) => boolean | void) | null) => void;
    };
    const nativeHandler = handler
      ? (event: KeyboardEvent) => {
          const target = event.composedPath()[0];
          const inText =
            target instanceof HTMLElement &&
            (target.matches("input, textarea, select") || target.isContentEditable);
          const inLocalControl = event
            .composedPath()
            .some(
              (candidate) =>
                candidate instanceof Element && candidate.hasAttribute("data-yore-local-keys"),
            );
          return handler({
            key: event.key,
            ctrl: event.ctrlKey,
            meta: event.metaKey,
            alt: event.altKey,
            shift: event.shiftKey,
            inText,
            inLocalControl,
            preventDefault: () => event.preventDefault(),
          });
        }
      : null;
    if (frame.setKeyHandler) frame.setKeyHandler(nativeHandler);
    else frame._keyHandler = nativeHandler;
  }

  /** Activate/raise through the frame owner's installed policy hook. */
  activate(): void {
    (this.win as HTMLElement & { activate?: () => void }).activate?.();
  }

  /** Remove this frame immediately after its owning policy has completed teardown. */
  destroy(): void {
    this.win.remove();
  }

  /** Transform-free layout size for placement policy. */
  offsetSize(): { width: number; height: number } {
    const frame = this.frameEl();
    return { width: frame.offsetWidth, height: frame.offsetHeight };
  }

  observeSize(fn: (width: number, height: number) => void): Dispose {
    const frame = this.frameEl();
    const observer = new ResizeObserver(() => {
      const { offsetWidth: width, offsetHeight: height } = frame;
      fn(width, height);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }

  setIcon(icon: string | null): void {
    if (icon == null) this.win.removeAttribute("icon");
    else this.win.setAttribute("icon", icon);
  }

  /** Override the taskbar button caption (`task-label`). Null restores the
   *  titlebar label. The taskbar watches this attribute live. */
  setTaskLabel(label: string | null): void {
    if (label == null) this.win.removeAttribute("task-label");
    else this.win.setAttribute("task-label", label);
  }

  setIconImage(imageUrl: string | null | undefined): void {
    if (imageUrl) this.win.dataset.iconImg = imageUrl;
    else delete this.win.dataset.iconImg;
  }

  setCloseAction(action: ((win?: unknown) => unknown) | null): void {
    (
      this.win as HTMLElement & { _closeAction?: ((win?: unknown) => unknown) | null }
    )._closeAction = action;
  }

  setDialogDismissAction(action: (() => void) | null): void {
    (this.win as HTMLElement & { _onDialogDismiss?: (() => void) | null })._onDialogDismiss =
      action;
  }

  dialogDismiss(): void {
    (this.win as HTMLElement & { _onDialogDismiss?: () => void })._onDialogDismiss?.();
  }

  setModalTeardown(teardown: (() => void | Promise<void>) | undefined): void {
    (this.win as HTMLElement & { _modalTeardown?: () => void | Promise<void> })._modalTeardown =
      teardown;
  }

  takeModalTeardown(): (() => void | Promise<void>) | undefined {
    const frame = this.win as HTMLElement & { _modalTeardown?: () => void | Promise<void> };
    const teardown = frame._modalTeardown;
    frame._modalTeardown = undefined;
    return teardown;
  }

  setSheetTeardown(teardown: (() => void | Promise<void>) | undefined): void {
    (this.win as HTMLElement & { _sheetTeardown?: () => void | Promise<void> })._sheetTeardown =
      teardown;
  }

  takeSheetTeardown(): (() => void | Promise<void>) | undefined {
    const frame = this.win as HTMLElement & { _sheetTeardown?: () => void | Promise<void> };
    const teardown = frame._sheetTeardown;
    frame._sheetTeardown = undefined;
    return teardown;
  }

  setStatusOpen(open: boolean): void {
    this.win.toggleAttribute("data-status-open", open);
  }

  instanceKey(): string | undefined {
    return this.win.dataset.instanceKey;
  }

  setGeomKey(key: string | null): void {
    const frame = this.win as HTMLElement & { _geomKey?: string };
    if (key == null) delete frame._geomKey;
    else frame._geomKey = key;
  }

  geomKey(): string | undefined {
    return (this.win as HTMLElement & { _geomKey?: string })._geomKey;
  }

  onFlagsChange(fn: () => void): Dispose {
    const observer = new MutationObserver(fn);
    observer.observe(this.win, { attributes: true, attributeFilter: ["class", "data-closed"] });
    return () => observer.disconnect();
  }

  /** In-place editing of the titlebar label — see `TitleEditOpts`. The
   *  frame (`sdk/gui/window-surface.ts`, which owns the label DOM) registers
   *  the implementation at construction; the handle is the program-facing
   *  contract. A window with no titlebar label returns a no-op Dispose.
   *  W6 converts `installDocumentRename` onto this. */
  beginTitleEdit(opts: TitleEditOpts): Dispose {
    return this.titleEditProvider ? this.titleEditProvider(opts) : () => {};
  }
  private titleEditProvider: ((opts: TitleEditOpts) => Dispose) | null = null;
  /** @internal — the frame registers its label-edit implementation here. */
  _setTitleEditProvider(fn: (opts: TitleEditOpts) => Dispose): void {
    this.titleEditProvider = fn;
  }

  // ── lifecycle ───────────────────────────────────────────────────────────
  /** Whether the window is still attached to the document. */
  isConnected(): boolean {
    return this.win.isConnected;
  }

  /** Detach the window from the DOM. */
  remove(): void {
    this.win.remove();
  }

  // ── events ──────────────────────────────────────────────────────────────
  /** End-of-gesture geometry settle — fires once when a drag or resize
   *  finishes (not per move), and when the cluster policy settles a carried
   *  sibling. A direct listener registry on the interned handle: the
   *  `yore-window-geom-changed` CustomEvent it replaced is DELETED (#874 W2 —
   *  no string contract survives). The callback receives the settled frame. */
  onGeomSettled(fn: (frame: FrameRect) => void): Dispose {
    (this.geomSettleFns ??= new Set()).add(fn);
    return () => {
      this.geomSettleFns?.delete(fn);
    };
  }

  /** @internal — the ANNOUNCE side of `onGeomSettled`. Called by the frame
   *  (`sdk/gui/window-surface.ts`) at drag/resize settle, and by the cluster
   *  drag policy for the sibling windows it carried. Programs OBSERVE
   *  settles; they do not announce them. */
  emitGeomSettled(): void {
    if (!this.geomSettleFns?.size) return;
    const frame = this.frame();
    for (const fn of this.geomSettleFns) fn(frame);
  }
  private geomSettleFns: Set<(frame: FrameRect) => void> | null = null;

  /** Fires ONCE when the window leaves the document for good. Backed by one
   *  shared platform observer (see `sweepDisconnected`), with the same
   *  deferred `isConnected` recheck the retired frame-side watcher had, so a
   *  permanent wrap into a nested `yore-win-host` canvas (html-canvas's
   *  `wrapWindow` — the element never leaves the document) can't false-fire.
   *  The window-manager's registry uses this to unregister on removal. */
  onDisconnect(fn: () => void): Dispose {
    (this.disconnectFns ??= new Set()).add(fn);
    disconnectWatched.add(this);
    ensureDisconnectObserver();
    return () => {
      const fns = this.disconnectFns;
      if (!fns) return;
      fns.delete(fn);
      // Last listener gone: stop sweeping this handle on every DOM mutation
      // (a still-CONNECTED window would otherwise stay in the watched set for
      // the life of the page — `_sweepDisconnect` only ever drops a handle
      // once its element has actually left the document).
      if (fns.size === 0) {
        this.disconnectFns = null;
        unwatchDisconnect(this);
      }
    };
  }
  private disconnectFns: Set<() => void> | null = null;

  /** @internal — the shared disconnect observer's per-handle sweep step. */
  _sweepDisconnect(): void {
    if (this.win.isConnected) return;
    unwatchDisconnect(this);
    const fns = this.disconnectFns;
    this.disconnectFns = null;
    if (fns) for (const fn of fns) fn();
  }

  /** Right-click anywhere inside the window, as a `PointerSample` (never a raw
   *  MouseEvent) — the caller decides whether to `preventDefault()`. */
  onContextMenu(fn: (p: PointerSample) => void): Dispose {
    return (() => {
      const controller = new AbortController();
      this.node().addEventListener("contextmenu", (e) => fn(pointerSampleFrom(e as MouseEvent)), {
        signal: controller.signal,
      });
      return () => controller.abort();
    })();
  }
}

// ── Disconnect watching (one observer for every watched window) ──────────────
// A plain `.yore-window` div has no custom-element disconnectedCallback, so
// removal is detected by re-checking every watched handle's `isConnected`
// after any DOM mutation, deferred by a microtask — moved here from the
// frame's own MutationObserver (#874 W2) so the frame never names the
// observer and every consumer shares one. Lazily armed: a page that never
// watches (headless bun tests import this module) never touches `document`.
const disconnectWatched = new Set<WindowHandle>();
let disconnectObserver: MutationObserver | null = null;
function ensureDisconnectObserver(): void {
  if (disconnectObserver) return;
  disconnectObserver = new MutationObserver(() => {
    queueMicrotask(() => {
      for (const h of disconnectWatched) h._sweepDisconnect();
    });
  });
  disconnectObserver.observe(document.body, { childList: true, subtree: true });
}
/** Drop a handle from the sweep, tearing the shared observer down with the
 *  last watcher — nothing is left observing every DOM mutation once no window
 *  is watched. `ensureDisconnectObserver` re-arms it on the next
 *  `onDisconnect`. */
function unwatchDisconnect(h: WindowHandle): void {
  disconnectWatched.delete(h);
  if (disconnectWatched.size === 0 && disconnectObserver) {
    disconnectObserver.disconnect();
    disconnectObserver = null;
  }
}

/** The desktop surface windows mount into — `#content`, falling back to the
 *  body on a page without the desktop markup (harness pages). The frame's
 *  mount target; programs place windows through the handle, never here. */
export function desktopRoot(): HTMLElement {
  return document.getElementById("content") ?? document.body;
}

/**
 * The handle for a window element — minting it on first call and returning the
 * SAME handle forever after (see the interning note in the module header).
 *
 * Takes `unknown` because most callers hold a window they were handed across an
 * opaque boundary (`mountWindow`'s result, `appWindows()`, a `.hostEl()`
 * handout). The one cast lives here. Use `windowAt()` when the value might not
 * be a window at all.
 *
 * Two guards, both for misuse that used to fail late and far away:
 * * an argument that IS already a handle comes straight back out, so
 *   `windowHandle(h) === h`. It matched nothing in the element-keyed WeakMap
 *   otherwise, and minted a SECOND handle whose "element" was a `WindowHandle`
 *   — nothing failed at that point; it exploded the first time some method
 *   touched `classList`/`dataset`. `windowAt()` below has always opened with
 *   this guard, and the two have to agree on the same input. `elementWindow()`
 *   returning a handle (#874 W1) made the slip easy to write.
 * * a non-object argument throws here, naming this function, instead of
 *   surfacing as a `WeakMap` "Invalid value used as weak map key" TypeError
 *   from platform internals with no hint about which caller was wrong.
 */
export function windowHandle(win: unknown): WindowHandle {
  if (win instanceof WindowHandle) return win;
  if (win === null || typeof win !== "object") {
    throw new Error(
      `windowHandle: expected a window element, got ${win === null ? "null" : typeof win}`,
    );
  }
  return WindowHandle._mint(win as HTMLElement);
}

/**
 * The handle for `v` when `v` IS a window frame (or already a handle) — null
 * for anything else, including a descendant of a window. The handle-aware
 * replacement for `isWindowEl`-style guards on a value that may now arrive as
 * either (a `parent` option, after `elementWindow()` started returning
 * handles).
 */
export function windowAt(v: unknown): WindowHandle | null {
  if (v instanceof WindowHandle) return v;
  const node = v as { classList?: DOMTokenList } | null | undefined;
  if (!node || !node.classList || !node.classList.contains(WINDOW_CLASS)) return null;
  return windowHandle(v);
}
