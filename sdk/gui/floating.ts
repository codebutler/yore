// floating.ts — the toolkit's floating layer, a Wren module of its own
// ("gui/floating") so a program that does not use it does not compile it.
// TypeScript imports these from toolkit.ts, which re-exports this file.

/**
 * The floating layer: `Surface` (a body-level layer placed by the desktop's z bands), `Popover` (anchored to a widget) and `Overlay` (over a whole window or the desktop).
 *
 * Menus, popovers, dialogs and full-screen overlays are Surfaces, never DOM
 * a program appends; they are widgets like any other (`gui/toolkit`'s
 * `Widget` is their base), and this module only groups them.
 *
 * @example
 * ```wren
 * import "gui/floating" for Popover
 * import "gui/toolkit" for Text
 * var tip = Popover.new({
 *   "anchor": {"left": 100, "top": 100, "right": 160, "bottom": 120},
 *   "content": Text.new("Saved")
 * })
 * ```
 *
 * @example
 * ```ts
 * import { Popover, Text } from "../../sdk/gui/toolkit.ts";
 * const tip = new Popover({
 *   anchor: { left: 100, top: 100, right: 160, bottom: 120 },
 *   content: new Text("Saved"),
 * });
 * ```
 *
 * @wren-service
 */
export { Surface, type SurfaceOptions } from "./internal/widgets/surface.ts";
export { Overlay, type OverlayOptions } from "./internal/widgets/overlay.ts";
export { Popover, type PopoverOptions } from "./internal/widgets/popover.ts";
