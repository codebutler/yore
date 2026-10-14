// Retained tabs value contract (#950).

import type { WidgetNode } from "../../widget-kernel.ts";

/** One tab: the value it selects, its label, an optional glyph before the
 *  label, and a widget after the label (a badge). */
export interface TabOption<T extends string> {
  /** What selecting the tab makes the strip's value. */
  readonly value: T;
  /** The tab's text (an icon-only tab's tooltip and accessible name). */
  readonly label: string;
  /** A glyph before the label. */
  readonly icon?: string;
  /** Show only the glyph; the label becomes the tooltip and the name. */
  readonly iconOnly?: boolean;
  /** Sit at the strip's far end, apart from the tabs before it (a Find tab). */
  readonly end?: boolean;
  /** A widget after the label, such as a count badge. */
  readonly trailing?: WidgetNode;
}

/** How a tab strip is drawn.
 *  - `connected` — the classic tab control: the strip sits on the top edge of
 *    a framed panel and the selected tab joins it. Opt-in, for property
 *    sheets and dialogs; only `TabbedPane` can draw it, because it owns the
 *    panel.
 *  - `connected-bottom` — the same framed control with its strip below the
 *    page and its selected tab opening upward into the page.
 *  - `strip` — tabs on a tinted bar with a rule under it, no panel: section
 *    navigation or a fixed option strip over a body. The default of both
 *    `Tabs` and `TabbedPane`.
 *  - `subtle` — a lighter strip for sub-panels inside a larger surface (dock
 *    panels, an editor's console, a sidebar's modes). */
export type TabsVariant = "connected" | "connected-bottom" | "strip" | "subtle";

/** How a tab strip is drawn. */
export interface TabsOptions {
  /** The look: "strip" (the default), "subtle", or — TabbedPane only — "connected" or "connected-bottom". */
  readonly variant?: TabsVariant;
  /** The same as `variant: "subtle"`. */
  readonly subtle?: boolean;
}
