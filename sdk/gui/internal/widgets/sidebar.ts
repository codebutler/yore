// Retained Sidebar widget (#950).

import { Style } from "../style.ts";
import type { Signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Label } from "./label.ts";
import { SectionHeader } from "./section-header.ts";
import { type ContextPressSample, Widget, accentColor, foregroundColor } from "./widget.ts";

export interface SidebarItemSpec {
  readonly id: string;
  readonly label: string | Widget;
  readonly count?: number;
  readonly trailing?: Widget;
  readonly disabled?: boolean;
  readonly configure?: (item: Widget) => void;
  readonly onContext?: (event: ContextPressSample) => void;
}

export interface SidebarGroup {
  readonly header?: string;
  readonly items: readonly SidebarItemSpec[];
  readonly extra?: Widget;
}

/** A retained navigation rail composed from boxes, labels, and semantic
 * button rows. Selection stays signal-driven and re-clicks still call
 * `onChange`, matching the legacy sidebar contract. */
export class Sidebar extends Box {
  constructor(
    groups: readonly SidebarGroup[],
    current: Signal<string> | Signal<string | null>,
    opts: { onChange?: (value: string) => void } = {},
  ) {
    super();
    this.flexCol()
      .scrollY()
      .thinScrollbar()
      .padY(6)
      .bg(accentColor(0.03))
      .noSelect()
      .flexNone()
      .minW(0)
      .semantics({ role: "navigation" });

    const pick = (id: string): void => {
      (current as Signal<string>).set(id);
      opts.onChange?.(id);
    };
    for (const group of groups) {
      const section = new Box().flexCol();
      if (group.header !== undefined) {
        section.child(new SectionHeader(group.header).size(11).padT(8).padX(12).padB(2));
      }
      for (const item of group.items) section.child(this.#item(item, current, pick));
      if (group.extra) section.child(group.extra);
      this.child(section);
    }
  }

  #item(
    item: SidebarItemSpec,
    current: Signal<string> | Signal<string | null>,
    pick: (id: string) => void,
  ): Box {
    const enabled = !item.disabled;
    const row = new Box()
      .flexRow()
      .justify("between")
      .gap(8)
      .padY(3)
      .padX(12)
      .color(foregroundColor(0.85))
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
        .hover(new Style().bg(accentColor(0.08)))
        .focusStyle(new Style().outline(accentColor(0.85), 1, -3, "dotted"))
        .bindSelected({ get: () => current.get() === item.id })
        .selectedStyle(new Style().bg(accentColor(0.22)).color(foregroundColor()).weight("bold"))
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
    else row.child(new Label(item.label));
    if (item.count !== undefined) {
      row.child(new Label(String(item.count)).opacity(0.55).tabularNums().size(11));
    }
    if (item.trailing) row.child(item.trailing);
    return row;
  }
}
