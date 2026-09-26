// Retained tabs value contract (#950).

import type { WidgetNode } from "../../widget-kernel.ts";

export interface TabOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly trailing?: WidgetNode;
}

/** How a tab strip is drawn.
 *  - `connected` — the classic tab control: the strip sits on the top edge of
 *    a framed panel and the selected tab joins it. Opt-in, for property
 *    sheets and dialogs; only `TabbedPane` can draw it, because it owns the
 *    panel.
 *  - `strip` — tabs on a tinted bar with a rule under it, no panel: section
 *    navigation or a fixed option strip over a body. The default of both
 *    `Tabs` and `TabbedPane`.
 *  - `subtle` — a lighter strip for sub-panels inside a larger surface (dock
 *    panels, an editor's console, a sidebar's modes). */
export type TabsVariant = "connected" | "strip" | "subtle";

export interface TabsOptions {
  readonly variant?: TabsVariant;
  /** Source-compatible spelling from the original public Tabs API. */
  readonly subtle?: boolean;
}
