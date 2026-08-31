// Retained Sidebar widget (#950).

import type { Signal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RLabel } from "./label.ts";
import { RSectionHeader } from "./section-header.ts";
import { type ContextPressSample, RWidget, rAccent, rForeground } from "./widget.ts";

export interface RSidebarItemSpec {
  readonly id: string;
  readonly label: string | RWidget;
  readonly count?: number;
  readonly trailing?: RWidget;
  readonly disabled?: boolean;
  readonly configure?: (item: RWidget) => void;
  readonly onContext?: (event: ContextPressSample) => void;
}

export interface RSidebarGroup {
  readonly header?: string;
  readonly items: readonly RSidebarItemSpec[];
  readonly extra?: RWidget;
}

export type SidebarItemSpec = RSidebarItemSpec;
export type SidebarGroup = RSidebarGroup;

/** A retained navigation rail composed from boxes, labels, and semantic
 * button rows. Selection stays signal-driven and re-clicks still call
 * `onChange`, matching the legacy sidebar contract. */
export class RSidebar extends RBox {
  constructor(
    groups: readonly RSidebarGroup[],
    current: Signal<string> | Signal<string | null>,
    opts: { onChange?: (value: string) => void } = {},
  ) {
    super();
    this.flexCol()
      .scrollY()
      .thinScrollbar()
      .padY(6)
      .bg(rAccent(0.03))
      .noSelect()
      .flexNone()
      .minW(0)
      .semantics({ role: "navigation" });

    const pick = (id: string): void => {
      (current as Signal<string>).set(id);
      opts.onChange?.(id);
    };
    for (const group of groups) {
      const section = new RBox().flexCol();
      if (group.header !== undefined) {
        section.child(new RSectionHeader(group.header).size(11).padT(8).padX(12).padB(2));
      }
      for (const item of group.items) section.child(this.#item(item, current, pick));
      if (group.extra) section.child(group.extra);
      this.child(section);
    }
  }

  #item(
    item: RSidebarItemSpec,
    current: Signal<string> | Signal<string | null>,
    pick: (id: string) => void,
  ): RBox {
    const enabled = !item.disabled;
    const row = new RBox()
      .flexRow()
      .justify("between")
      .gap(8)
      .padY(3)
      .padX(12)
      .color(rForeground(0.85))
      .size(13)
      .semantics({
        role: "button",
        focusable: enabled,
        tabIndex: enabled ? 0 : -1,
        disabled: !enabled,
      });
    item.configure?.(row);
    if (enabled) {
      row
        .cursor("pointer")
        .hover((style) => style.bg(rAccent(0.08)))
        .focusStyle((style) => style.outline(rAccent(0.85), 1, -3, "dotted"))
        .selected({ get: () => current.get() === item.id }, (style) =>
          style.bg(rAccent(0.22)).color(rForeground()).weight("bold"),
        )
        .onClick(() => pick(item.id))
        .onKeyEvent((event) => {
          if (
            event.kind !== "down" ||
            (event.key !== "Enter" && event.key !== " ") ||
            event.composing
          ) {
            return;
          }
          pick(item.id);
          return { type: "consume" };
        });
      if (item.onContext) {
        row.onContextPress((event) => {
          item.onContext?.(event);
          return { type: "prevent-default" };
        });
      }
    } else {
      row.opacity(0.4).cursor("default").noPointer();
    }

    if (typeof item.label !== "string") row.child(item.label);
    else if (item.count === undefined && !item.trailing) row.text(item.label);
    else row.child(new RLabel(item.label));
    if (item.count !== undefined) {
      row.child(new RLabel(String(item.count)).opacity(0.55).tabularNums().size(11));
    }
    if (item.trailing) row.child(item.trailing);
    return row;
  }
}
