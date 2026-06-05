// The RENDERING contract a platform target implements.
//
// A platform target (js/platform/<target>/) materializes the inert ElementSpec
// scene into host nodes and owns the reactive mount seams. The DOM target's impl
// lives in js/platform/dom/renderer/. This file is the ABSTRACT contract — it is
// type-only (DOM-banned at the value level like js/ui), so it carries no runtime
// code and never touches the DOM itself.
//
// The surface/float types below are the DOM target's concrete shapes. A non-DOM
// backend (canvas, native, remote) re-points RenderSurface / FloatHandle to its
// own scene-node types and provides its own mount ops — the inert ElementSpec
// scene (js/ui) and the widget spec builders are unchanged. (Materializing a spec
// into a node — `realize` — is now PRIVATE to the DOM target: the contract exposes
// only mount ops that return opaque handles, never a raw node.)
//
// Spec inputs are typed `unknown`, not WidgetTree: the renderer's input is the
// UNTRUSTED value an app returns across the SES membrane, which the renderer
// treats as untrusted and validates (the authoring type is WidgetTree, in js/ui).
import type { ElementSpec } from "/js/ui/primitives.ts";
import type { DrawSurface, BoxHandle } from "/js/ui/types.ts";

/**
 * The leaf node-ops a platform target provides to the agnostic reconciler — the
 * five primitive mutations realize() performs on materialized nodes. The DOM
 * target's impl (js/platform/dom/renderer/) maps these to document.createElement
 * / createTextNode / setAttribute("class") / appendChild / applyElementSpec; a
 * non-DOM backend supplies its own. The reconciler itself (realize + child
 * reconciliation) is parameterized over this interface and touches no DOM.
 */
export interface NodeOps<N> {
  /** Create an element node for `tag` (the reconciler has already vetted it). */
  createElement(tag: string): N;
  /** Create a text/leaf node carrying `value` (also used for reactive-slot markers). */
  createText(value: string): N;
  /** Set the resolved style/class handle on a node. */
  setClass(node: N, cls: string): void;
  /** Append `child` as the last child of `parent`. */
  appendChild(parent: N, child: N): void;
  /** Apply the inert spec's native attrs / events / host extras to a freshly created node. */
  applyElementSpec(node: N, spec: ElementSpec): void;
}

/** The surface a widget tree mounts into. DOM target: a per-window `ShadowRoot`. */
export type RenderSurface = ShadowRoot;

/** The per-mount style scope handed to the renderer. DOM target: an emotion `css()`. */
export type CssScope = (style: object) => string;

/**
 * A body-level floating layer (menu / dialog / toast). The agnostic layer drives
 * it through opaque box handles — `box` is the positioned wrapper (placement +
 * click-outside containment), `contentBox` the styled child (data-state / maxHeight
 * mutations). Never the realized nodes, so the float surface stays node-free.
 */
export interface FloatHandle {
  box: BoxHandle;
  contentBox: BoxHandle;
  dispose: () => void;
}

/**
 * The opaque handle a full-window visual (wallpaper / screensaver) mount yields —
 * the agnostic layer's only reference to the host drawing surface. Returns plain
 * numbers / inert DrawSurface / void; never the host canvas or its 2D context, so
 * a compartment draw callback cannot walk `ctx.canvas.ownerDocument.defaultView`
 * to reach the host realm. (DOM impl closes over an HTMLCanvasElement; a native
 * backend wraps its own surface.)
 */
export interface VisualHandle {
  /** Backing-store dimensions in device pixels. */
  size(): { w: number; h: number };
  /**
   * Project the host 2D surface into a frozen inert DrawSurface and invoke `fn`
   * for one paint. `scale` (optional) applies an absolute transform first (DPR),
   * so the callback draws in CSS pixels. No host ctx ever crosses out.
   */
  draw(fn: (s: DrawSurface) => void, opts?: { scale?: number }): void;
  /** Subscribe to backing-store resizes (device px); returns an unsubscribe fn. */
  onResize(cb: (size: { w: number; h: number }) => void): () => void;
}

/**
 * The opaque handle a host-chrome mount (taskbar / start-menu / desktop) yields.
 * The chrome compartment emits an inert spec; the platform realizes it into a
 * body-level layer and hands back this handle — the agnostic boot never touches
 * the realized node. `mountIntoSlot` realizes a second spec into a named slot of
 * this chrome's tree (the taskbar's clock compartment fills `[data-clock-slot]`).
 */
export interface ChromeHandle {
  /** Realize `spec` and replace the `slotSelector` placeholder in this chrome's
   *  tree with it. `slotSelector` is a plain data-attr selector string — no node
   *  crosses; the platform owns the find + replace. */
  mountIntoSlot(slotSelector: string, spec: unknown): void;
  /** Remove this chrome layer from the document. */
  dispose(): void;
}

/**
 * A mounted window host: the body-level div, its shadow root, and the disposer.
 * Every floating/positioned window (an app window, a dialog, a menu) mounts into
 * one of these; `dispose` tears down the mount and removes the host from the body.
 */
export interface WindowHostHandle {
  host: HTMLElement;
  shadow: ShadowRoot;
  dispose: () => void;
}

/**
 * The rendering seam. Materialize the inert scene + own the reactive mounts. The
 * DOM impl is js/platform/dom/renderer/ (realize + applyElementSpec + the Solid
 * universal-renderer node-ops + emotion/shadow scoping).
 */
export interface Renderer {
  /** Mount a reactive widget tree into a surface with its style scope; returns dispose. */
  mountWidget(appRoot: () => unknown, surface: RenderSurface, css: CssScope): () => void;
  /** Mount a body-level floater (menu/toast/popover) at stacking index `z`. The
   *  caller supplies `z` from the WM (the single z-authority — popupZ()); the
   *  primitive holds no z opinion. */
  mountInBody(spec: unknown, z: number): FloatHandle;
  /** Mount a host-chrome compartment's inert spec as a body-level layer (taskbar /
   *  start-menu / desktop). Realizes against the global style scope + appends to
   *  the body internally, returning a ChromeHandle — the agnostic boot never sees
   *  the realized node. */
  mountChrome(spec: unknown): ChromeHandle;
  /**
   * Mount `specThunk`'s widget tree into a FRESH body-level shadow host — the
   * shared window backend primitive (an app window, a dialog, a menu all mount
   * through this). Resolves once the reset sheet is adopted + the tree mounted.
   * Callers own positioning/z/measure/dismiss; this holds no opinion about them.
   */
  mountWindowHost(specThunk: () => unknown): Promise<WindowHostHandle>;
  // ── Full-window visual mount (wallpaper / screensaver) ─────────────────────
  // A visual is a full-window surface mounted at a background/saver z-band — a
  // specialization of the mount-at-z host-I/O. Mutually exclusive (starting one
  // stops the prior). The DOM impl (js/platform/dom/surfaces/) owns the canvas +
  // grid-hide + DPR resize + the host→inert DrawSurface projection (the same
  // sanitizer the windowed Canvas primitive uses); the VisualHandle is the only
  // reference handed back, so no host canvas/ctx crosses out.
  // (FUTURE: express as mountInBody(a Canvas spec) + js/runtime mutual-exclusion
  // policy, once the visual draw-loop is driven by the Canvas primitive.)
  /** Start a visual; returns an opaque VisualHandle. `stopFn` runs if displaced. */
  startVisual(id: string, kind: "wallpaper" | "saver", stopFn: () => void): VisualHandle;
  /** Stop the active visual (restores the default background). */
  stopVisual(): void;
  /** The active visual's id, or null. */
  currentVisualId(): string | null;
}
