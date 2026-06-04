// The platform CONTRACT umbrella + the active-platform registry.
//
// A platform target (js/platform/<target>/) implements Platform and registers it
// through its SINGLE provider (e.g. provideDomPlatform() in js/platform/dom/). The
// host reads services through activePlatform(); swapping targets (dom → canvas →
// native) is one provider call at boot. This module is realm-agnostic and carries
// no DOM — it is value-DOM-banned like js/ui, so a target's concrete node types
// never leak into the contract.
import type { Renderer } from "./renderer.ts";
import type { DialogHost, MenuHost } from "./dialog.ts";
import type { VisualHost } from "./surfaces.ts";
import type { OverlayHost } from "./overlay.ts";
import type { InputHost } from "./input.ts";
import type { Projection } from "./projection.ts";
import type { WindowingHost } from "./windowing.ts";

export type { Renderer, RenderNode, RenderSurface, CssScope, FloatHandle } from "./renderer.ts";
export type { DialogHost, MenuHost, DialogConfig, DialogButton, DialogButtonVariant, OpenMenuOpts, PopupKind, MenuEntry, MenuItem, MenuHeader, MenuSeparator } from "./dialog.ts";
export type { VisualHost } from "./surfaces.ts";
export type { OverlayHost, ToastOpts, ToastHandle } from "./overlay.ts";
export type { InputHost, ViewportSize, DragPoint, MarqueeRect, MarqueeTarget, DragOpts, MarqueeOpts, KeyEvent } from "./input.ts";
export type { Projection } from "./projection.ts";
export type { WindowingHost, Geometry, DragBridge } from "./windowing.ts";

/**
 * Every host service a platform target provides, assembled by its provider into
 * one object. Grows as subsystems migrate into platform/<target>/:
 *   windowing (geometry/scrim/drag) · pointer/keyboard/viewport · overlay —
 *   each a sub-interface in platform/contract/.
 */
export interface Platform {
  readonly renderer: Renderer;
  readonly dialog: DialogHost;
  readonly menu: MenuHost;
  readonly visual: VisualHost;
  readonly overlay: OverlayHost;
  readonly input: InputHost;
  readonly projection: Projection;
  readonly windowing: WindowingHost;
}

let active: Platform | null = null;

/** Register the active platform — called once at boot by the target's provider. */
export function setActivePlatform(platform: Platform): void {
  active = platform;
}

/**
 * The active platform's services. Throws if boot has not provided one yet —
 * a provide*Platform() call must run before any host rendering/mechanics.
 */
export function activePlatform(): Platform {
  if (!active) {
    throw new Error("[platform] no platform registered — call provideDomPlatform() at boot first");
  }
  return active;
}
