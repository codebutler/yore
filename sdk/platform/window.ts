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
// The former selector/element helper module is retired. Callers that need
// state use `flag(...)`; native lookup is confined to this platform boundary.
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
// the semantic Window widget, where policy binders subscribe at mount.)

import { pointerSampleFrom, type Dispose, type PointerSample } from "./dom.ts";

/** The class carried by a renderer-owned application-window frame (the
 *  `<yore-window>` custom element is retired).
 *  Deliberately private: the tree-wide `document.querySelectorAll(WINDOW_SEL)`
 *  native renderer owns the corresponding class and selector. Other platform
 *  adapters keep private copies where they must inspect the native tree. */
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
  /** Window-shaded — rolled up to its titlebar. Restore geometry is private
   *  renderer/policy state rather than a flag exposed to programs. */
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

/** Native-only transitional/mechanical markers. Accepted semantic frame state
 * is written through Window.applyFrameState and projected by the renderer. */
export type WindowDeferredFlagPatch = Partial<
  Pick<WindowFlags, "snapped" | "animating" | "userClosed" | "dirty" | "detached">
>;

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
  // DPR-sized, matching compositor.ts's syncBackingStore + drawChild's
  // device coordinates. Those three have to agree: a CSS-sized backing store
  // here renders the window at half size on a Retina display.
  //
  // Use the USED box, not style.width/height. Collapse writes the titlebar
  // height onto style immediately and interpolates only the computed value
  // — sizing the backing store from style snapped the bitmap to a shade
  // on the first frame (expand still "worked" because the host jumped to
  // full size and the body grew inside it).
  const dpr = window.devicePixelRatio || 1;
  const box = host.getBoundingClientRect();
  const cssW = box.width > 0 ? box.width : parseFloat(host.style.width) || 1;
  const cssH = box.height > 0 ? box.height : parseFloat(host.style.height) || 1;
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

export interface WindowTitleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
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

type WindowCloseAction = (window?: WindowHandle) => void;
type Teardown = () => void | Promise<void>;

interface WindowPolicyState {
  closeAction: WindowCloseAction | null;
  dialogDismiss: (() => void) | null;
  modalTeardown: Teardown | undefined;
  sheetTeardown: Teardown | undefined;
  geomKey: string | undefined;
}

const policyStates = new WeakMap<WindowHandle, WindowPolicyState>();

function policyState(handle: WindowHandle): WindowPolicyState {
  let state = policyStates.get(handle);
  if (!state) {
    state = {
      closeAction: null,
      dialogDismiss: null,
      modalTeardown: undefined,
      sheetTeardown: undefined,
      geomKey: undefined,
    };
    policyStates.set(handle, state);
  }
  return state;
}

export interface WindowTransientState {
  animating: boolean;
  snapRegion: string | null;
}

/**
 * One mounted desktop window, as everything above `sdk/platform/` sees it.
 *
 * Identity-comparable (see the interning note in the module header): hold it in
 * a `Set`, key a `WeakMap` with it, `filter(w => w !== other)` — all behave
 * exactly as the element-keyed code they replace.
 */
export class WindowHandle {
  #transientState: (() => WindowTransientState) | null = null;

  /** Share policy state with the semantic owner; DOM markers are projections. */
  bindTransientState(read: () => WindowTransientState): void {
    this.#transientState = read;
  }

  /** @internal — construct via `windowHandle()`, never directly: a second
   *  handle for the same window would break every identity-keyed collection. */
  private constructor(private readonly win: HTMLElement) {}

  /** @internal — native realization hook for renderer capabilities. Programs
   * never receive this element; platform adapters use the interned handle to
   * keep native ownership below the semantic window boundary. */
  _platformElement(): HTMLElement {
    return this.win;
  }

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
    const state = this.#transientState?.();
    if (state && name === "animating") return state.animating;
    if (state && name === "snapped") return state.snapRegion !== null;
    const spec = FLAG_STORAGE[name];
    if (spec.kind === "class") return this.win.classList.contains(spec.key);
    if (spec.kind === "data") return !!this.win.dataset[spec.key];
    return this.win.hasAttribute(spec.key);
  }

  /** Set the flags named in `patch`; untouched flags keep their value. Writes
   *  the exact legacy marker (`"1"` for a `data-*`, `""` for a bare attribute)
   *  so CSS and the un-ported readers see no difference. */
  setFlags(patch: WindowDeferredFlagPatch): void {
    for (const k of Object.keys(patch) as Array<keyof WindowDeferredFlagPatch>) {
      const v = patch[k];
      if (v === undefined) continue;
      const state = this.#transientState?.();
      if (state && k === "animating") state.animating = v;
      if (state && k === "snapped" && !v) state.snapRegion = null;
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
    return this.#transientState
      ? this.#transientState().snapRegion
      : this.win.dataset.snapRegion || null;
  }
  setSnapRegion(region: string | null): void {
    const state = this.#transientState?.();
    if (state) state.snapRegion = region;
    if (region == null) delete this.win.dataset.snapRegion;
    else this.win.dataset.snapRegion = region;
  }

  /** The virtual desktop assigned to this frame, or undefined until the
   *  workspace policy first stamps it. Workspace identity is a semantic
   *  window value; the renderer keeps its legacy data marker private. */
  workspace(): number | undefined {
    const value = this.win.dataset.workspace;
    if (value == null) return undefined;
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  /** Assign this frame to a virtual desktop. */
  setWorkspace(index: number | undefined): void {
    if (index == null) delete this.win.dataset.workspace;
    else this.win.dataset.workspace = String(index);
  }

  // ── geometry ────────────────────────────────────────────────────────────
  /** The authored frame in CSS px. A dimension that was never written inline
   *  falls back to the layout box (`offsetWidth` / `offsetHeight`), which
   *  ignores CSS transforms. `getBoundingClientRect` would fold a mid-reveal
   *  scale into the size `sizeToContent` treats as authored geometry. */
  frame(): FrameRect {
    const box = this.frameEl();
    const style = box.style;
    return {
      left: parseFloat(style.left) || 0,
      top: parseFloat(style.top) || 0,
      width: parseFloat(style.width) || box.offsetWidth || 0,
      height: parseFloat(style.height) || box.offsetHeight || 0,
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
   * matrix (compositor.ts). This used to multiply by devicePixelRatio to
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

  /** Apply a renderer-owned transition to the outer frame box. */
  private applyTransition(value: string): void {
    this.frameEl().style.transition = value;
  }

  /** Apply a transient compositor transform to the outer frame box. */
  private applyTransform(value: string, origin = "center"): void {
    const frame = this.frameEl();
    frame.style.transformOrigin = origin;
    frame.style.transform = value;
  }

  /** Force layout of the outer frame before a transition write. */
  private forceFrameLayout(): void {
    void this.frameEl().offsetHeight;
  }

  /** Clear a transient frame transform and its origin. */
  private clearTransform(): void {
    const frame = this.frameEl();
    frame.style.transform = "";
    frame.style.transformOrigin = "";
  }

  /** Run the renderer-owned affine window animation used by taskbar morphs. */
  runFrameAnimation(spec: {
    readonly target: FrameRect;
    readonly direction: "minimize" | "restore";
    readonly durationMs: number;
  }): Promise<void> {
    const from = this.screenRect();
    const dx = spec.target.left + spec.target.width / 2 - (from.left + from.width / 2);
    const dy = spec.target.top + spec.target.height / 2 - (from.top + from.height / 2);
    const sx = from.width ? spec.target.width / from.width : 0.1;
    const sy = from.height ? spec.target.height / from.height : 0.1;
    const transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;
    if (spec.direction === "minimize") {
      this.applyTransition(`transform ${spec.durationMs}ms ease`);
      this.forceFrameLayout();
      this.applyTransform(transform);
    } else {
      this.applyTransition("none");
      this.applyTransform(transform);
      this.forceFrameLayout();
      this.applyTransition(`transform ${spec.durationMs}ms ease`);
      this.applyTransform("");
    }
    return new Promise((resolve) => {
      setTimeout(() => {
        this.clearTransform();
        this.applyTransition("");
        resolve();
      }, spec.durationMs);
    });
  }

  /**
   * Animate a frame to geometry authored by `apply`, keeping the real window
   * live throughout. Width and height transition on both the outer host and
   * its DOM child, so content reflows and canvas surfaces repaint instead of
   * stretching a frozen snapshot during maximize/restore.
   */
  runFrameResizeAnimation(apply: () => void, durationMs: number): Promise<void> {
    if (durationMs <= 0) {
      apply();
      return Promise.resolve();
    }

    const frame = this.frameEl();
    const hosted = frame !== this.win;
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
    const computedGeometry = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        left: style.left === "auto" ? `${rect.left}px` : style.left,
        top: style.top === "auto" ? `${rect.top}px` : style.top,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      };
    };

    const startFrame = computedGeometry(frame);
    const startWindow = hosted ? computedGeometry(this.win) : null;
    const oldFrameTransition = property(frame, "transition");
    const oldWindowTransition = hosted ? property(this.win, "transition") : null;

    apply();

    const targetFrame = computedGeometry(frame);
    const targetWindow = hosted ? computedGeometry(this.win) : null;
    const authoredFrame = Object.fromEntries(
      ["left", "top", "width", "height"].map((name) => [name, property(frame, name)]),
    ) as Record<string, { readonly value: string; readonly priority: string }>;
    const authoredWindow = hosted
      ? (Object.fromEntries(
          ["width", "height"].map((name) => [name, property(this.win, name)]),
        ) as Record<string, { readonly value: string; readonly priority: string }>)
      : null;

    frame.style.transition = "none";
    for (const name of ["left", "top", "width", "height"] as const)
      frame.style.setProperty(name, startFrame[name]);
    if (hosted && startWindow) {
      this.win.style.transition = "none";
      this.win.style.width = startWindow.width;
      this.win.style.height = startWindow.height;
    }
    this.forceFrameLayout();

    const easing = "cubic-bezier(0.2, 0.85, 0.3, 1)";
    frame.style.transition = ["left", "top", "width", "height"]
      .map((name) => `${name} ${durationMs}ms ${easing}`)
      .join(", ");
    if (hosted)
      this.win.style.transition = ["width", "height"]
        .map((name) => `${name} ${durationMs}ms ${easing}`)
        .join(", ");
    for (const name of ["left", "top", "width", "height"] as const)
      frame.style.setProperty(name, targetFrame[name]);
    if (hosted && targetWindow) {
      this.win.style.width = targetWindow.width;
      this.win.style.height = targetWindow.height;
    }

    return new Promise((resolve) => {
      setTimeout(() => {
        frame.style.transition = "none";
        if (hosted) this.win.style.transition = "none";
        for (const name of ["left", "top", "width", "height"])
          restore(frame, name, authoredFrame[name]!);
        if (hosted && authoredWindow) {
          restore(this.win, "width", authoredWindow.width!);
          restore(this.win, "height", authoredWindow.height!);
        }
        this.forceFrameLayout();
        restore(frame, "transition", oldFrameTransition);
        if (hosted && oldWindowTransition) restore(this.win, "transition", oldWindowTransition);
        if (frame instanceof HTMLCanvasElement) requestHostPaints(frame);
        resolve();
      }, durationMs);
    });
  }

  /** Set the outer frame height used by desktop maximize/snap policy. */
  applyHeight(height: number): void {
    this.setFrame({ height });
  }

  // ── chrome / per-window presentation ────────────────────────────────────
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
  /** Group members may opt into independent click-to-raise ordering. */
  independentStack(): boolean {
    return this.win.hasAttribute("independent-stack");
  }
  /** Whether policy may maximize or snap this frame. */
  canMaximize(): boolean {
    return !this.win.hasAttribute("no-maximize");
  }
  /** Whether this frame participates in activation/focus policy. */
  canActivate(): boolean {
    return !this.win.hasAttribute("no-activate");
  }
  /** True for the root window in a docked multi-window group. */
  clusterLead(): boolean {
    return this.win.hasAttribute("group-lead");
  }

  /** Update the persisted dock relationship for this cluster member. */
  setDock(targetName: string, side: string, align?: string): void {
    this.win.dataset.dockTo = targetName;
    this.win.dataset.dockSide = side;
    if (align) this.win.dataset.dockAlign = align;
  }

  /** Cluster topology values kept behind the opaque frame capability. */
  dockTarget(): string | null {
    return this.win.dataset.dockTo ?? null;
  }
  dockSide(): string | null {
    return this.win.dataset.dockSide ?? null;
  }
  dockAlign(): string {
    return this.win.dataset.dockAlign ?? "start";
  }
  dockFitHeight(): boolean {
    return this.win.hasAttribute("dock-fit-height");
  }
  dockFitWidth(): boolean {
    return this.win.getAttribute("dock-fit-width") !== "false";
  }
  setEdgeCovered(covered: boolean): void {
    if (covered) this.win.dataset.edgeCovered = "1";
    else delete this.win.dataset.edgeCovered;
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

  /**
   * Guest content-box size limits for the resize grip (xdg_toplevel min/max).
   * A 0 on an axis means unbounded. The frame adds its own chrome on top.
   */
  setContentSizeLimits(
    limits: {
      minWidth: number;
      minHeight: number;
      maxWidth: number;
      maxHeight: number;
    } | null,
  ): void {
    (
      this.win as HTMLElement & {
        setContentSizeLimits?: (
          value: {
            minWidth: number;
            minHeight: number;
            maxWidth: number;
            maxHeight: number;
          } | null,
        ) => void;
      }
    ).setContentSizeLimits?.(limits);
  }

  /** Toggle the guest-client decoration mode used by Wayland surfaces. */
  setClientDecorated(on: boolean): void {
    this.win.classList.toggle("wl-csd", on);
    this.win.toggleAttribute("no-titlebar", on);
    this.win.toggleAttribute("no-resize", on);
  }

  /** Control overflow on the implementation-owned body host. */
  setBodyOverflow(value: string): void {
    const body = this.win.querySelector<HTMLElement>(".yore-window-body");
    if (body) body.style.overflow = value;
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

  setCloseAction(action: WindowCloseAction | null): void {
    policyState(this).closeAction = action;
  }

  closeAction(): WindowCloseAction | null {
    return policyState(this).closeAction;
  }

  setDialogDismissAction(action: (() => void) | null): void {
    policyState(this).dialogDismiss = action;
  }

  dialogDismiss(): void {
    policyState(this).dialogDismiss?.();
  }

  setModalTeardown(teardown: Teardown | undefined): void {
    policyState(this).modalTeardown = teardown;
  }

  restoreModalTeardown(teardown: Teardown): boolean {
    const state = policyState(this);
    if (state.modalTeardown !== undefined) return false;
    state.modalTeardown = teardown;
    return true;
  }

  takeModalTeardown(): Teardown | undefined {
    const state = policyState(this);
    const teardown = state.modalTeardown;
    state.modalTeardown = undefined;
    return teardown;
  }

  setSheetTeardown(teardown: Teardown | undefined): void {
    policyState(this).sheetTeardown = teardown;
  }

  restoreSheetTeardown(teardown: Teardown): boolean {
    const state = policyState(this);
    if (state.sheetTeardown !== undefined) return false;
    state.sheetTeardown = teardown;
    return true;
  }

  takeSheetTeardown(): Teardown | undefined {
    const state = policyState(this);
    const teardown = state.sheetTeardown;
    state.sheetTeardown = undefined;
    return teardown;
  }

  setStatusOpen(open: boolean): void {
    this.win.toggleAttribute("data-status-open", open);
  }

  instanceKey(): string | undefined {
    return this.win.dataset.instanceKey;
  }

  minId(): string | null {
    return this.win.dataset.minId ?? null;
  }

  /** Let renderer-owned visibility transitions restart after a state write. */
  settleVisibility(): void {
    void this.win.offsetWidth;
  }

  setGeomKey(key: string | null): void {
    policyState(this).geomKey = key == null ? undefined : key;
  }

  geomKey(): string | undefined {
    return policyState(this).geomKey;
  }

  /** Runs `fn` when the window's state or what the window list shows of it
   *  changes: open/closed/minimized/active, the title, the taskbar caption
   *  and the icon. A retitle alone (Text's Save As, a document rename) must
   *  reach the taskbar and awareness, not wait for the next focus change. */
  onFlagsChange(fn: () => void): Dispose {
    const observer = new MutationObserver(fn);
    observer.observe(this.win, {
      attributes: true,
      attributeFilter: [
        "class",
        "data-closed",
        "label",
        "task-label",
        "data-task-label",
        "icon",
        "data-icon-img",
      ],
    });
    return () => observer.disconnect();
  }

  /** In-place editing of the titlebar label — see `TitleEditOpts`. The
   *  frame (`sdk/gui/window-surface.ts`, which owns the label DOM) registers
   *  the implementation at construction; the handle is the program-facing
   *  contract. A window with no titlebar label returns a no-op Dispose.
   *  W6 converts `installDocumentRename` onto this. */
  beginTitleEdit(opts: TitleEditOpts): Dispose {
    if (this.titleEditProvider) return this.titleEditProvider(opts);
    const label = this.win.querySelector<HTMLElement>(
      ".yore-titlebar > .yore-title > .yore-title-label",
    );
    if (!label) return () => {};
    const prior = label.textContent ?? "";
    let done = false;
    label.textContent = opts.initial;
    label.setAttribute("contenteditable", "plaintext-only");
    const selection = document.getSelection();
    const range = document.createRange();
    range.selectNodeContents(label);
    selection?.removeAllRanges();
    selection?.addRange(range);
    label.focus();
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      label.removeAttribute("contenteditable");
      const value = label.textContent?.trim() ?? "";
      label.textContent = commit ? value : prior;
      label.removeEventListener("keydown", onKey);
      label.removeEventListener("blur", onBlur);
      if (commit) opts.onCommit(value);
      else opts.onCancel();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    };
    const onBlur = () => finish((label.textContent ?? "").trim() !== opts.initial);
    label.addEventListener("keydown", onKey);
    label.addEventListener("blur", onBlur);
    return () => finish(false);
  }

  /** Read the title region's viewport rectangle as values. */
  titleRect(): WindowTitleRect | null {
    const title = this.win.querySelector<HTMLElement>(".yore-titlebar > .yore-title");
    if (!title) return null;
    const rect = title.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  }

  /** Observe title clicks without handing a native event to policy code. */
  onTitleClick(fn: (clickCount: number) => void): Dispose {
    const title = this.win.querySelector<HTMLElement>(".yore-titlebar > .yore-title");
    if (!title) return () => {};
    const listener = (event: MouseEvent) => {
      event.stopPropagation();
      if (this.win.querySelector(".yore-title-label[contenteditable]")) return;
      fn(event.detail);
    };
    title.addEventListener("click", listener);
    return () => title.removeEventListener("click", listener);
  }

  /** Observe title double-clicks without exposing the title-label element. */
  onTitleDoubleClick(fn: () => void): Dispose {
    const label = this.win.querySelector<HTMLElement>(
      ".yore-titlebar > .yore-title > .yore-title-label",
    );
    if (!label) return () => {};
    const listener = (event: MouseEvent) => {
      event.stopPropagation();
      event.preventDefault();
      if (label.isContentEditable) return;
      fn();
    };
    label.addEventListener("dblclick", listener);
    return () => label.removeEventListener("dblclick", listener);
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
    // Removal through the handle is the one path that can retire the window
    // synchronously. The shared MutationObserver would otherwise report the
    // disconnect a microtask later, and until then the window manager still
    // lists a window whose semantic Window is already unmounted — any
    // windows-changed handler reading its frame state in between threw
    // "widget is not mounted" (seen on every HMR quit + relaunch).
    this._sweepDisconnect();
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
   *  permanent wrap into a nested `yore-win-host` canvas (compositor's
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
      this.win.addEventListener("contextmenu", (e) => fn(pointerSampleFrom(e as MouseEvent)), {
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
 * replacement for element-style guards on a value that may now arrive as
 * either (a `parent` option, after `elementWindow()` started returning
 * handles).
 */
export function windowAt(v: unknown): WindowHandle | null {
  if (v instanceof WindowHandle) return v;
  const node = v as { classList?: DOMTokenList } | null | undefined;
  if (!node || !node.classList || !node.classList.contains(WINDOW_CLASS)) return null;
  return windowHandle(v);
}
