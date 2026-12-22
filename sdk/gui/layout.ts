// layout.ts — the toolkit's Layout widgets, a Wren module of their own
// ("gui/layout") so a program that does not use them does not compile them.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * Panes and groups: `SplitView`, `ListDetail`, `TabbedPane`, `Frame`,
 * `FormRow` and `Spacer` — the Toolbox's Layout group.
 *
 * They are widgets like any other (`gui/toolkit`'s `Widget` is their base);
 * this module only groups them. The plain container is `gui/toolkit`'s `Box`.
 *
 * @example
 * ```wren
 * import "gui/layout" for SplitView
 * import "gui/toolkit" for Text
 * var split = SplitView.new(Text.new("List"), Text.new("Detail"))
 * ```
 *
 * @example
 * ```ts
 * import { SplitView, Text } from "../../sdk/gui/toolkit.ts";
 * const split = new SplitView(new Text("List"), new Text("Detail"));
 * ```
 *
 * @wren-service
 */
export { Frame, type FrameLook } from "./internal/widgets/frame.ts";
export { FormRow, type FormRowOptions } from "./internal/widgets/form-row.ts";
export {
  ListDetail,
  type ListDetailOptions,
  type ListDetailOpts,
} from "./internal/widgets/list-detail.ts";
export { Spacer } from "./internal/widgets/spacer.ts";
export {
  SplitView,
  type SplitViewOptions,
  type SplitViewOpts,
} from "./internal/widgets/split-view.ts";
export { TabbedPane } from "./internal/widgets/tabbed-pane.ts";
