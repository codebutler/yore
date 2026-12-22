// Retained Sidebar widget (#950).

import { Style } from "../style.ts";
import { effect, signal, untrack, type ReadSignal, type Signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Badge } from "./badge.ts";
import { BorrowedContentBox } from "./borrowed-content-box.ts";
import { EmptyNote } from "./empty-note.ts";
import { Icon } from "./icon.ts";
import { ListView } from "./list-view.ts";
import { Text } from "./text.ts";
import { Widget, accentColor, foregroundColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { itemAt } from "../../../std/array.ts";
import { Listeners } from "../listeners.ts";
import { declarePickSource } from "../pick-sources.ts";

/** One row of a sidebar: the value it selects, its label, and what sits beside it. */
export interface SidebarItemSpec {
  /** What picking the row makes the sidebar's value. */
  readonly id: string;
  /** The row's text, or a widget to show instead. */
  readonly label: string | Widget;
  /** A dim count at the row's end. */
  readonly count?: number;
  /** An accent count badge, built when its row is realized. */
  readonly badgeCount?: number;
  /** An online/status dot before the label, built when its row is realized. */
  readonly leadingDot?: boolean;
  /** The leading dot's tooltip, if any. */
  readonly leadingDotTooltip?: string;
  /** An icon after the label, built when its row is realized. */
  readonly trailingIcon?: string;
  /** A widget at the row's end, such as a badge. */
  readonly trailing?: Widget;
  /** A placeholder row that cannot be picked. */
  readonly disabled?: boolean;
  /** Stack the label and what follows it top to bottom (name over host). */
  readonly stacked?: boolean;
}

/** A titled group of sidebar rows, with a widget after them if one is given. */
export interface SidebarGroup {
  /** The group's small caption. */
  readonly header?: string;
  /** The group's rows. */
  readonly items: readonly SidebarItemSpec[];
  /** A widget after the rows, such as an empty-state hint. */
  readonly extra?: Widget;
}

/** Where a sidebar row was right-clicked: its id and the pointer's position. */
export interface SidebarItemContext {
  /** The row's id. */
  readonly id: string;
  /** The pointer's x on the page. */
  readonly clientX: number;
  /** The pointer's y on the page. */
  readonly clientY: number;
}

/**
 * A navigation rail of grouped rows (Mail's folders, Beacon's feeds). Its
 * `value` is the picked row's id; a pick — even of the row already picked —
 * reports it through `onChange`.
 *
 * @example
 * ```wren
 * import "gui/lists" for Sidebar
 * var rail = Sidebar.new([{"header": "Mail", "items": [{"id": "inbox", "label": "Inbox"}, {"id": "sent", "label": "Sent"}]}])
 * rail.value = "inbox"
 * System.print(rail.value) //> inbox
 * ```
 *
 * @wren-control icon=sidebar size=160x220 min=60x40 event=Change
 * @wren-category Lists
 */
export class Sidebar extends Widget {
  readonly #current: Signal<string | null> = signal<string | null>(null);
  readonly #changeCallbacks = new Listeners<(value: string) => void>();
  readonly #contextCallbacks = new Listeners<(context: SidebarItemContext) => void>();
  /** Whether it was made with nothing to show. */
  readonly #none = signal(false);
  /** "No items" while it has nothing to show. */
  readonly #emptyNote = new EmptyNote(
    () => this.#none.get(),
    (note) => this.relative().child(note),
  );

  #groups: readonly SidebarGroup[] = [];
  #sections: Widget[] = [];
  readonly #borrowed = new Set<Widget>();

  /** Makes the rail with its groups of rows, none picked. */
  constructor(groups: readonly SidebarGroup[] = []) {
    super("box");
    this.flexCol()
      .scrollY()
      .thinScrollbar()
      .padY(6)
      .paintBackground(accentColor(0.03))
      .noSelect()
      .flexNone()
      .minW(0)
      .semantics({ role: "navigation" });

    this.own(() => {
      this.#disposeBorrowed();
    });
    // A row the user picks (the one picked included) opens it.
    declarePickSource(this, (listener) => {
      this.#changeCallbacks.add(() => {
        listener({ branch: false });
      });
    });
    this.#build(groups);
  }

  #disposeBorrowed(): void {
    for (const widget of this.#borrowed) widget.dispose();
    this.#borrowed.clear();
  }

  #build(groups: readonly SidebarGroup[]): void {
    const count = groups.reduce(
      (total, group) =>
        total + group.items.length + (group.header === undefined ? 0 : 1) + (group.extra ? 1 : 0),
      0,
    );
    const current = this.#current;
    const pick = (id: string): void => {
      current.set(id);
      for (const callback of this.#changeCallbacks.values()) callback(id);
    };
    for (const section of this.#sections) section.dispose();
    this.#disposeBorrowed();
    this.#groups = groups;
    if (count > 100) {
      const entries = groups.flatMap((group) => [
        ...(group.header === undefined ? [] : [{ kind: "header" as const, label: group.header }]),
        ...group.items.map((item) => ({ kind: "item" as const, item })),
        ...(group.extra ? [{ kind: "extra" as const, widget: group.extra }] : []),
      ]);
      for (const group of groups) {
        if (group.extra) this.#borrowed.add(group.extra);
        for (const item of group.items) {
          if (typeof item.label !== "string") this.#borrowed.add(item.label);
          if (item.trailing) this.#borrowed.add(item.trailing);
        }
      }
      const list = new ListView<number>()
        .noBorder()
        .picking(false)
        .virtual({ estimateSize: 26, overscan: 8 })
        .onRowNeeded(({ index, row }) => {
          row.plain();
          const entry = itemAt(entries, index);
          if (entry?.kind === "header")
            row.child(new Text(entry.label).style("section").size(11).padT(8).padX(12).padB(2));
          else if (entry?.kind === "item") row.child(this.#item(entry.item, current, pick, true));
          else if (entry?.kind === "extra")
            row.child(new BorrowedContentBox([entry.widget]).child(entry.widget));
        })
        .rows(entries.map((_, index) => ({ id: index, label: "" })))
        .grow()
        .minH(0);
      this.#sections = [list];
      this.child(list);
      this.#none.set(entries.length === 0);
      return;
    }
    this.#sections = groups.map((group) => {
      const section = new Box().flexCol();
      if (group.header !== undefined) {
        section.child(new Text(group.header).style("section").size(11).padT(8).padX(12).padB(2));
      }
      for (const item of group.items) section.child(this.#item(item, current, pick));
      if (group.extra) section.child(group.extra);
      return section;
    });
    this.#sections.forEach((section, index) => this.insert(section, index));
    this.#none.set(groups.every((group) => !group.items.length && !group.extra));
  }

  /**
   * Replaces the groups of rows (their counts and badges included; null:
   * none); the picked row stays picked when its id is still there.
   *
   * @example
   * ```wren
   * import "gui/lists" for Sidebar
   * var rail = Sidebar.new()
   * rail.groups([{"items": [{"id": "inbox", "label": "Inbox", "badgeCount": 3}]}])
   * System.print(rail.getGroups()[0].items[0].badgeCount) //> 3
   * ```
   *
   * @wren-design label=Groups row=formula
   */
  groups(groups: readonly SidebarGroup[] | null): this {
    // Drawn untracked: a binding's effect calls this, and must follow only
    // the groups it was given.
    untrack(() => {
      this.#build(groups ?? []);
    });
    return this;
  }

  /** The groups of rows, as last given. */
  getGroups(): readonly SidebarGroup[] {
    return this.#groups;
  }

  /** `groups()` that follows a signal (counts that change, a list of feeds). */
  bindGroups(groups: ReadSignal<readonly SidebarGroup[]>): this {
    return this.own(effect(() => this.groups(groups.get())));
  }

  /**
   * Replaces the rows with one per label, in one group (its id is the
   * label).
   *
   * @wren-design label=Items
   */
  itemLabels(labels: readonly string[]): this {
    this.#build([{ items: labels.map((label) => ({ id: label, label })) }]);
    return this;
  }

  /** The rows' labels, in order (rows that show a widget are left out). */
  getItemLabels(): readonly string[] {
    return this.#groups.flatMap((group) =>
      group.items.flatMap((item) => (typeof item.label === "string" ? [item.label] : [])),
    );
  }

  /**
   * The note shown while it has no rows ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No items"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no rows. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no rows (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /**
   * Picks the row whose id is `value` (null: none).
   *
   * @wren-design label=Value
   */
  value(value: string | null): this {
    this.#current.set(value);
    return this;
  }

  /** The picked row's id, or null. */
  getValue(): string | null {
    return this.#current.get();
  }

  /** `value()` that follows a signal. */
  bindValue(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /**
   * Runs when the user picks a row — the one already picked included — with its id.
   *
   * @wren-design
   */
  onChange(callback: (value: string) => void): this {
    this.#changeCallbacks.add(callback);
    return this;
  }

  /**
   * Runs when a row is right-clicked, with its id and where.
   *
   * @wren-design
   */
  onItemContextMenu(callback: (context: SidebarItemContext) => void): this {
    this.#contextCallbacks.add(callback);
    return this;
  }

  #item(
    item: SidebarItemSpec,
    current: Signal<string | null>,
    pick: (id: string) => void,
    virtual = false,
  ): Box {
    const enabled = !item.disabled;
    const borrowed = [typeof item.label === "string" ? null : item.label, item.trailing].filter(
      (widget): widget is Widget => widget !== null && widget !== undefined,
    );
    const row = widgetKernel(
      (virtual ? new BorrowedContentBox(borrowed) : new Box())
        .flexRow()
        .justify("between")
        .gap(8)
        .padY(3)
        .padX(12)
        .foreground(foregroundColor(0.85))
        .size(13),
    ).semantics({
      role: "button",
      focusable: enabled,
      tabIndex: enabled ? 0 : -1,
      disabled: !enabled,
    });
    if (item.stacked) row.flexCol().items("start").gap(0);
    if (enabled) {
      widgetKernel(
        row
          .cursor("pointer")
          .hover(new Style().background(accentColor(0.08)))
          .focusStyle(new Style().focusRing())
          .bindSelected({ get: () => current.get() === item.id })
          .selectedStyle(
            new Style().background(accentColor(0.22)).foreground(foregroundColor()).weight("bold"),
          )
          .onClick(() => {
            pick(item.id);
          }),
      ).onKeyEvent((event) => {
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
      widgetKernel(row).onContextPressEvent((event) => {
        if (this.#contextCallbacks.size === 0) return;
        const context = { id: item.id, clientX: event.clientX, clientY: event.clientY };
        for (const callback of this.#contextCallbacks.values()) callback(context);
        return { type: "prevent-default" };
      });
    } else {
      row.opacity(0.4).cursor("default").noPointer();
    }

    if (typeof item.label !== "string") row.child(item.label);
    else if (item.leadingDot) {
      row.child(
        new Text()
          .style("inline")
          .clip()
          .ellipsis()
          .nowrap()
          .child(
            new Badge()
              .dot(6)
              .inlineFlex()
              .mR(5)
              .lineAlign("middle")
              .background(accentColor())
              .tooltip(item.leadingDotTooltip ?? ""),
          )
          .child(new Text(item.label).style("inline")),
      );
    } else if (item.count === undefined && !item.badgeCount && !item.trailing && !item.trailingIcon)
      row.text(item.label);
    else row.child(new Text(item.label).style("inline").clip().ellipsis().nowrap());
    if (item.count !== undefined) {
      row.child(new Text(String(item.count)).opacity(0.55).tabularNums().size(11));
    }
    if (item.trailing) row.child(item.trailing);
    if (item.badgeCount)
      row.child(
        new Badge()
          .tabularNums()
          .background(accentColor(0.2))
          .foreground(accentColor())
          .padX(6)
          .size(11)
          .text(String(item.badgeCount)),
      );
    if (item.trailingIcon) row.child(new Icon(item.trailingIcon).w(14).h(14).opacity(0.6));
    return row;
  }
}
