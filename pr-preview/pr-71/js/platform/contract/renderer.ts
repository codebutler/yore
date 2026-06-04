// The RENDERING contract a platform target implements.
//
// A platform target (js/platform/<target>/) materializes the inert ElementSpec
// scene into host nodes and owns the reactive mount seams. The DOM target's impl
// lives in js/platform/dom/renderer/. This file is the ABSTRACT contract — it is
// type-only (DOM-banned at the value level like js/ui), so it carries no runtime
// code and never touches the DOM itself.
//
// The node/surface/float types below are the DOM target's concrete shapes. A
// non-DOM backend (canvas, native, remote) re-points RenderNode / RenderSurface /
// FloatHandle to its own scene-node types and provides its own realize/mount —
// the inert ElementSpec scene (js/ui) and the widget spec builders are unchanged.
//
// Spec inputs are typed `unknown`, not WidgetTree: the renderer's input is the
// UNTRUSTED value an app returns across the SES membrane, which realize() treats
// as untrusted and validates (the authoring type is WidgetTree, in js/ui).

/** A materialized scene node. DOM target: a real `Node`. */
export type RenderNode = Node;

/** The surface a widget tree mounts into. DOM target: a per-window `ShadowRoot`. */
export type RenderSurface = ShadowRoot;

/** The per-mount style scope handed to the renderer. DOM target: an emotion `css()`. */
export type CssScope = (style: object) => string;

/** A body-level floating layer (menu / dialog / toast). */
export interface FloatHandle {
  el: HTMLElement;
  contentEl: HTMLElement;
  dispose: () => void;
}

/**
 * The rendering seam. Materialize the inert scene + own the reactive mounts. The
 * DOM impl is js/platform/dom/renderer/ (realize + applyElementSpec + the Solid
 * universal-renderer node-ops + emotion/shadow scoping).
 */
export interface Renderer {
  /**
   * Materialize an inert spec (or leaf/array/thunk) into a host node, resolving
   * each `style:{}` against the given style scope (a per-mount/window scope, or
   * the global scope for body-level floaters).
   */
  realize(spec: unknown, scope: CssScope): RenderNode;
  /** Mount a reactive widget tree into a surface with its style scope; returns dispose. */
  mountWidget(appRoot: () => unknown, surface: RenderSurface, css: CssScope): () => void;
  /** Mount a body-level floater (menu/dialog/toast) above the windows. */
  mountInBody(spec: unknown): FloatHandle;
}
