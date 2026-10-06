// bars.ts — the toolkit's Bars widgets, a Wren module of their own
// ("gui/bars") so a program that does not use them does not compile them.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * Toolbars, their buttons and the bars and strips around a window's content: `Toolbar`, `ToolButton`, `StatusBar`, `Tabs`, `Segmented`, `NavGroup`… — the Toolbox's Bars group.
 *
 * They are widgets like any other (`gui/toolkit`'s `Widget` is their base);
 * this module only groups them.
 *
 * @example
 * ```wren
 * import "gui/bars" for Toolbar, ToolButton
 * var bar = Toolbar.new().child(ToolButton.new().icon("play").tooltip("Start"))
 * ```
 *
 * @example
 * ```ts
 * import { Toolbar, ToolButton } from "../../sdk/gui/toolkit.ts";
 * const bar = new Toolbar().child(new ToolButton().icon("play").tooltip("Start"));
 * ```
 *
 * @wren-service
 */
export { LabeledToolButton } from "./internal/widgets/labeled-tool-button.ts";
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
export { ToolButton } from "./internal/widgets/tool-button.ts";
export { ViewToggle, type ViewToggleOption } from "./internal/widgets/view-toggle.ts";
export { Toolbar } from "./internal/widgets/toolbar.ts";
export { MenuButton } from "./internal/widgets/menu-button.ts";
export { StatusBar } from "./internal/widgets/status-bar.ts";
