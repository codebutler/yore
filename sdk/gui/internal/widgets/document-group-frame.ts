// One group of a DocumentLayout: its tab strip (the shared document tab row,
// an overflow chevron, an optional trailing slot) over the pane area the
// layout fills. The frame decides nothing: activation, close, the tab menu
// and every drag are reported to the layout, which owns the arrangement.
// Drags come straight off pointer capture on each row (DockPanelFrame's grip
// pattern), so a press on the close button never starts one.

import { computed, effect, signal, type ReadSignal } from "../../../std/signal.ts";
import { bindKeyed } from "../bind-keyed.ts";
import { Menu } from "../menu-tree.ts";
import { Style } from "../style.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import type { DocRect, DocumentTabPosition } from "../document-layout-model.ts";
import type { MenuHandle } from "../../menu.ts";
import type { Rect, WidgetId } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { documentTabRow, readTabTitle, type DocumentLayoutTab } from "./document-tab-row.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import {
  type PointerSample,
  Widget,
  buttonColor,
  foregroundColor,
  inputColor,
  percent,
  px,
} from "./widget.ts";
import { HandlerSlot } from "../listeners.ts";

/** One pointer sample from a tab, in client pixels. */
export interface DocumentGroupGrip {
  readonly phase: "down" | "move" | "up" | "cancel";
  readonly tab: string;
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
}

function toDocRect(rect: Rect): DocRect {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

export class DocumentGroupFrame<T extends DocumentLayoutTab = DocumentLayoutTab> extends Widget {
  /** The pane area: the layout parents each tab's pane host here. */
  readonly body: Box;
  readonly group: string;

  readonly #bar: Box;
  readonly #strip: Box;
  readonly #overflow: Button;
  readonly #trailing: Box;
  readonly #rows = new Map<string, Box>();
  readonly #gripIds = new Map<WidgetId, string>();
  #tabs: ReadSignal<readonly T[]> = { get: () => [] };
  #active: ReadSignal<string | null> = { get: () => null };
  readonly #activeId = signal<string | null>(null);
  readonly #strong = signal(true);
  readonly #tabPosition = signal<DocumentTabPosition>("top");
  #gripPointer: number | null = null;
  #gripTab = "";
  #overflowMenu: MenuHandle | null = null;
  readonly #onActivate = new HandlerSlot<(id: string) => void>();
  readonly #onClose = new HandlerSlot<(id: string) => void>();
  readonly #onGrip = new HandlerSlot<(sample: DocumentGroupGrip) => void>();
  readonly #onTabMenu = new HandlerSlot<(id: string, x: number, y: number) => void>();
  readonly #onFocusRequest = new HandlerSlot<() => void>();

  constructor(group: string) {
    super("box");
    this.group = group;
    this.flexCol().grow().minW(0).minH(0);

    this.#strip = widgetKernel(new Box().flexRow().grow().minW(0).clip())
      .semantics({ role: "tablist" })
      .onResize(() => {
        this.#updateOverflow();
      });

    this.#overflow = new Button()
      .look("ghost")
      .flexNone()
      .w(24)
      .inlineFlex()
      .justify("center")
      .foreground(foregroundColor(0.6))
      .cursor("pointer")
      .hover(new Style().foreground(foregroundColor()).background(foregroundColor(0.08)))
      .ariaLabel("All tabs")
      .hidden()
      .child(new Icon("chevron-down").size(14))
      .onClick((event) => {
        this.#openOverflowMenu(event.left, event.bottom);
      });

    this.#trailing = new Box().flexRow().flexNone().items("stretch").hidden();

    this.#bar = new Box()
      .flexNone()
      .background(buttonColor())
      .child(this.#strip)
      .child(this.#overflow)
      .child(this.#trailing);

    this.body = new Box().grow().relative().minW(0).minH(0).background(inputColor());

    this.child(this.#bar).child(this.body);
    this.own(
      effect(() => {
        this.#applyTabPosition(this.#tabPosition.get());
      }),
    );
    // Any press inside the group — its strip or its pane — gives it the
    // focus. Capture phase, so a pane that consumes its presses still counts.
    this.onPointerEvent((event) => {
      if (event.phase === "down") this.#onFocusRequest.get()?.();
    }, "capture");
    this.own(() => {
      this.#overflowMenu?.close();
      this.#overflowMenu = null;
    });
  }

  bindTabs(source: ReadSignal<readonly T[]>): this {
    this.#tabs = source;
    bindKeyed(this.#strip, source, (tab) => tab.id, this.#renderTab.bind(this));
    this.#strip.own(
      effect(() => {
        const ids = new Set(source.get().map((tab) => tab.id));
        for (const id of this.#rows.keys()) if (!ids.has(id)) this.#rows.delete(id);
        this.afterMount(() => {
          this.#updateOverflow();
        });
      }),
    );
    return this;
  }

  bindActive(source: ReadSignal<string | null>): this {
    this.#active = source;
    this.own(
      effect(() => {
        this.#activeId.set(source.get());
      }),
    );
    return this;
  }

  /** The group's accessible name ("Group 2"): the frame is a labelled group,
   *  so several strips read apart. (`group`: the closed role set has no
   *  `region`.) */
  bindLabel(source: ReadSignal<string>): this {
    this.own(effect(() => this.semantics({ role: "group", label: source.get() })));
    return this;
  }

  /** Whether the active tab paints at full strength (the group has focus). */
  bindStrong(source: ReadSignal<boolean>): this {
    this.own(
      effect(() => {
        this.#strong.set(source.get());
      }),
    );
    return this;
  }

  /** Where the group's tab strip sits (`"top"` or `"left"`). */
  bindTabPosition(source: ReadSignal<DocumentTabPosition>): this {
    this.own(
      effect(() => {
        this.#tabPosition.set(source.get());
      }),
    );
    return this;
  }

  /** Strip orientation for drag hit-testing (`"x"` on top, `"y"` on left). */
  stripAxis(): "x" | "y" {
    return this.#tabPosition.get() === "left" ? "y" : "x";
  }

  /** A widget pinned at the strip's end (Terminal's "+"). The layout moves it
   *  to whichever group has the focus. */
  trailing(widget: Widget | null): this {
    if (this.#trailing.lifecycle === "disposed") return this;
    for (const child of this.#trailing.childNodes.slice()) this.#trailing.remove(child);
    if (widget) this.#trailing.child(widget);
    this.#trailing.hidden(!widget);
    return this;
  }

  onActivate(fn: (id: string) => void): this {
    this.#onActivate.set(fn);
    return this;
  }

  onClose(fn: (id: string) => void): this {
    this.#onClose.set(fn);
    return this;
  }

  onGrip(fn: (sample: DocumentGroupGrip) => void): this {
    this.#onGrip.set(fn);
    return this;
  }

  onTabMenu(fn: (id: string, x: number, y: number) => void): this {
    this.#onTabMenu.set(fn);
    return this;
  }

  onFocusRequest(fn: () => void): this {
    this.#onFocusRequest.set(fn);
    return this;
  }

  /** The strip band, overflow and trailing slot included. */
  stripRect(): DocRect {
    return toDocRect(this.#bar.measure());
  }

  paneRect(): DocRect {
    return toDocRect(this.body.measure());
  }

  /** Each tab's rect, in strip order. */
  tabRects(): { id: string; rect: DocRect }[] {
    return this.#tabs.get().flatMap((tab) => {
      const row = this.#rows.get(tab.id);
      return row ? [{ id: tab.id, rect: toDocRect(row.measure()) }] : [];
    });
  }

  #renderTab(tab: T): Widget {
    const parts = documentTabRow(tab, {
      active: computed(() => this.#activeId.get() === tab.id),
      strong: this.#strong,
      tabPosition: this.#tabPosition,
      activate: () => this.#onActivate.get()?.(tab.id),
      close: () => this.#onClose.get()?.(tab.id),
      titleChanged: () => {
        this.afterMount(() => {
          this.#updateOverflow();
        });
      },
    });
    const { row } = parts;
    this.#rows.set(tab.id, row);
    for (const grip of [row, parts.label, parts.icon, parts.dirty]) {
      if (grip) this.#gripIds.set(grip.id, tab.id);
    }
    row.own(() => {
      for (const grip of [row, parts.label, parts.icon, parts.dirty]) {
        if (grip) this.#gripIds.delete(grip.id);
      }
      // The tab left while its row held the pointer: no up or cancel will
      // reach it now, so end the grip here.
      if (this.#gripPointer !== null && this.#gripTab === tab.id) {
        const pointerId = this.#gripPointer;
        this.#gripPointer = null;
        this.#onGrip.get()?.({ phase: "cancel", tab: tab.id, pointerId, x: 0, y: 0 });
      }
    });
    row.onRightClick((event) => {
      this.#onTabMenu.get()?.(tab.id, event.x, event.y);
      return { type: "consume" };
    });
    // The row is a drag grip: no browser pan on touch, no text selection.
    row.ownsTouch().noSelect();
    row.onPointer((event: PointerSample) => {
      this.#grip(row, event);
    });
    return row;
  }

  #grip(row: Box, event: PointerSample): void {
    if (event.phase === "down") {
      const tab = this.#gripIds.get(event.id);
      if (tab === undefined || event.button !== 0 || this.#gripPointer !== null) return;
      this.#gripPointer = event.pointerId;
      this.#gripTab = tab;
      row.capturePointer(event.pointerId);
    } else if (event.pointerId !== this.#gripPointer) return;
    if (
      event.phase !== "down" &&
      event.phase !== "move" &&
      event.phase !== "up" &&
      event.phase !== "cancel"
    )
      return;
    const pointerId = event.pointerId;
    if (event.phase === "up" || event.phase === "cancel") {
      this.#gripPointer = null;
      row.releasePointer(pointerId);
    }
    this.#onGrip.get()?.({
      phase: event.phase,
      tab: this.#gripTab,
      pointerId,
      x: event.clientX,
      y: event.clientY,
    });
  }

  #applyTabPosition(position: DocumentTabPosition): void {
    if (position === "left") {
      this.layout({ mode: "row", align: "stretch" });
      widgetKernel(this.#bar)
        .layout({
          mode: "column",
          align: "stretch",
          width: px(180),
          maxWidth: percent(40),
        })
        .borderBottom(null)
        .borderRight(foregroundColor(0.15));
      widgetKernel(this.#strip).layout({
        mode: "column",
        align: "stretch",
        minWidth: px(0),
        minHeight: px(0),
        overflowX: "hidden",
        overflowY: "auto",
      });
      widgetKernel(this.#strip).paint({ scrollbar: "thin" });
      widgetKernel(this.#trailing)
        .layout({ mode: "row", align: "stretch", justify: "center" })
        .borderTop(foregroundColor(0.15));
    } else {
      this.layout({ mode: "column", align: undefined });
      widgetKernel(this.#bar)
        .layout({
          mode: "row",
          align: "stretch",
          width: undefined,
          maxWidth: undefined,
        })
        .borderBottom(foregroundColor(0.15))
        .borderRight(null);
      widgetKernel(this.#strip).layout({
        mode: "row",
        align: "center",
        minWidth: px(0),
        minHeight: undefined,
        overflowX: "hidden",
        overflowY: "hidden",
      });
      widgetKernel(this.#strip).paint({ scrollbar: undefined });
      widgetKernel(this.#trailing).layout({ mode: "row", align: "stretch", justify: undefined });
      widgetKernel(this.#trailing).paint({ borderTop: undefined });
    }
    this.afterMount(() => {
      this.#updateOverflow();
    });
  }

  #updateOverflow(): void {
    let overflowing = false;
    if (this.#tabPosition.get() === "top") {
      try {
        if (this.#strip.lifecycle === "mounted") {
          const host = this.#strip.measure();
          for (const node of this.#strip.childNodes) {
            const rect = (node as Widget).measure();
            if (rect.right > host.right + 1) {
              overflowing = true;
              break;
            }
          }
        }
      } catch {
        // A headless or not-yet-laid-out host cannot measure; no chevron.
        overflowing = false;
      }
    }
    this.#overflow.hidden(!overflowing);
    if (!overflowing) {
      this.#overflowMenu?.close();
      this.#overflowMenu = null;
    }
  }

  #openOverflowMenu(left: number, bottom: number): void {
    const tabs = this.#tabs.get();
    if (!tabs.length) return;
    const activeId = this.#active.get();
    void import("../../menu.ts").then(({ openMenu }) => {
      if (this.lifecycle === "disposed") return;
      const menu = new Menu();
      for (const tab of tabs)
        menu.add(
          new Menu(readTabTitle(tab).get())
            .checked(tab.id === activeId)
            .onClick(() => this.#onActivate.get()?.(tab.id)),
        );
      this.#overflowMenu = openMenu(
        {
          x: left,
          y: bottom,
          menu,
          onClose: () => {
            this.#overflowMenu = null;
          },
        },
        this.requireEnvironment(),
      );
    });
  }
}
