// bars.ts — the toolkit's Bars widgets, a Wren module of their own
// ("gui/bars") so a program that does not use them does not compile them.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * Toolbars, their buttons and the bars and strips around a window's content: `Toolbar`, `StatusBar`, `Tabs`, `Segmented`, `NavGroup`… — the Toolbox's Bars group.
 *
 * They are widgets like any other (`gui/toolkit`'s `Widget` is their base);
 * this module only groups them.
 *
 * @example
 * ```wren
 * import "gui/bars" for Toolbar
 * import "gui/toolkit" for Button
 * var bar = Toolbar.new().child(Button.new().look("tool").icon("play").tooltip("Start"))
 * ```
 *
 * @example
 * ```ts
 * import { Toolbar, Button } from "../../sdk/gui/toolkit.ts";
 * const bar = new Toolbar().child(new Button().look("tool").icon("play").tooltip("Start"));
 * ```
 *
 * @wren-service
 */
export { StatusToggle } from "./internal/widgets/status-toggle.ts";
export {
  NavGroup,
  type NavGroupButton,
  type NavGroupOptions,
} from "./internal/widgets/nav-group.ts";
export { ToolbarSeparator } from "./internal/widgets/toolbar-separator.ts";
export {
  Segmented,
  type SegmentedOption,
  type SegmentedOptions as SegmentedOpts,
} from "./internal/widgets/segmented.ts";
export { Tabs } from "./internal/widgets/tabs.ts";
export { ViewToggle, type ViewToggleOption } from "./internal/widgets/view-toggle.ts";
export { Toolbar } from "./internal/widgets/toolbar.ts";
export { StatusBar } from "./internal/widgets/status-bar.ts";
