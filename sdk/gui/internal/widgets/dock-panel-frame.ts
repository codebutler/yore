// Retained DockPanelFrame widget (Wrench roadmap I6).

import { Menu } from "../menu-tree.ts";
import { signal, type Signal } from "../../../std/signal.ts";
import type { WidgetId } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Button } from "./button.ts";
import { Text } from "./text.ts";
import { type PointerSample, Widget, buttonColor, foregroundColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { requiredItem } from "../../../std/array.ts";
import { HandlerSlot } from "../listeners.ts";

export interface DockPanelFrameItem {
  readonly id: string;
  readonly title: string;
  readonly icon?: string;
  /** Default true. */
  readonly closable?: boolean;
  /** Trailing header affordances, shown while this panel is the active one.
   *  The caller keeps ownership: a frame never disposes them. */
  readonly tools?: readonly Widget[];
  /** The panel's own menu. A panel with one gets a ⋯ button that opens
   *  exactly it; one without gets no ⋯. */
  readonly menu?: Menu;
}

/** One pointer sample from a frame's grip — the header band, or a tab.
 *  Coordinates are client pixels; the owner decides what a drag means. */
export interface DockPanelGrip {
  readonly phase: "down" | "move" | "up" | "cancel";
  readonly panel: string;
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  /** True when the grip is a tab in a strip (the strip reorders in place, so a
   *  dock drag only starts once the pointer leaves it). */
  readonly fromTab: boolean;
}

/** A dock panel's ⋯ menu button: an icon menu button at the header's 20px
 *  size, with no corner caret — the ellipsis already says "menu".
 */
export function dockPanelMenuButton(menu: Menu): Button {
  return new Button()
    .look("tool")
    .icon("more-horizontal")
    .w(20)
    .h(20)
    .minW(0)
    .tooltip("Panel Menu")
    .ariaLabel("Panel Menu")
    .noDrag()
    .noMenuCaret()
    .menu(menu);
}

/** The titled frame around one dock group. The header always shows the active
 *  panel's icon, title, tools, menu, pin and close. Groups with more than one
 *  panel also have a reorderable tab strip below the content, with tabs opening upward.
 *  `body` is where the owner hosts the panels' content.
 *
 *  A frame is built for one fixed list of panels. When the list changes the
 *  owner builds a new frame and moves its retained tools and content across;
 *  the active panel may change in place through `activate`, and a panel's
 *  header tools may arrive later through `setItemTools`.
 *
 *  The pushpin appears once the owner listens with `onPin`. Upright, it offers
 *  "Auto Hide" (pin the active panel away to an edge strip); on a frame marked
 *  `autoHidden()` — the slide-out of an auto-hidden panel — it lies sideways
 *  and offers "Dock".
 *
 *  A right-click on the grip asks the owner for the panel's menu (`onMenu`)
 *  — where DockLayout offers the panel's own rows, then Float, Auto Hide, and
 *  Close. The ⋯ button carries only the panel's own rows (`menu`). */
export class DockPanelFrame extends Widget {
  readonly body: Box;

  #items: DockPanelFrameItem[];
  readonly #active: Signal<string>;
  readonly #header: Box;
  readonly #trailing: Box;
  readonly #tools: Box;
  readonly #strip: Box | null;
  readonly #title = new Text();
  readonly #icon = new Icon();
  readonly #close: Button;
  readonly #pin: Button;
  readonly #more: Button;
  readonly #gripIds = new Map<WidgetId, string>();
  readonly #onActivate = new HandlerSlot<(panel: string) => void>();
  readonly #onClose = new HandlerSlot<(panel: string) => void>();
  readonly #onReorder = new HandlerSlot<(panel: string, index: number) => void>();
  readonly #onGrip = new HandlerSlot<(sample: DockPanelGrip) => void>();
  readonly #onPin = new HandlerSlot<(panel: string) => void>();
  readonly #onMenu = new HandlerSlot<(panel: string, x: number, y: number) => void>();
  #gripPointer: number | null = null;
  #gripPanel = "";

  constructor(items: readonly DockPanelFrameItem[], active: string) {
    super("box");
    if (!items.length) throw new Error("DockPanelFrame needs at least one panel");
    this.#items = items.map((item) => ({ ...item }));
    this.#active = signal(
      items.some((item) => item.id === active) ? active : requiredItem(items, 0).id,
    );
    this.flexCol().items("stretch").grow().minW(0).minH(0).paintBackground(buttonColor());

    this.#close = new Button("Close panel")
      .look("icon")
      .iconName("close")
      .w(20)
      .h(20)
      .minW(0)
      .padX(0)
      .padY(0)
      .rounded(0)
      .iconSize(12)
      .noDrag()
      .onClick(() => {
        this.#onClose.get()?.(this.#active.get());
        return { type: "consume" };
      });
    this.#pin = new Button("Auto Hide")
      .look("icon")
      .iconName("pin")
      .w(20)
      .h(20)
      .minW(0)
      .padX(0)
      .padY(0)
      .rounded(0)
      .iconSize(12)
      .noDrag()
      .hidden()
      .onClick(() => {
        this.#onPin.get()?.(this.#active.get());
        return { type: "consume" };
      });
    this.#more = dockPanelMenuButton(this.#activeItem().menu ?? new Menu());
    // The 20px tools sit inside the band's padding rather than growing it, so
    // a band with tools is the same height as one without.
    this.#trailing = new Box().inlineFlex().items("center").gap(1).flexNone().marginY(-3).noDrag();

    this.#tools = new Box().inlineFlex().items("center").gap(1).flexNone().noDrag();
    this.#trailing.child(this.#tools).child(this.#more).child(this.#pin).child(this.#close);

    this.#header = this.#buildBand();
    this.#strip = items.length > 1 ? this.#buildStrip() : null;
    this.body = new Box().relative().grow().minW(0).minH(0);
    this.children([this.#header, this.body, ...(this.#strip ? [this.#strip] : [])]);
    this.#syncTrailing();
    this.own(() => {
      this.#close.dispose();
      this.#pin.dispose();
      this.#more.dispose();
    });
  }

  /** The panel whose content and tools are showing. */
  activePanel(): string {
    return this.#active.get();
  }

  /** Replace one panel's header tools and refresh the trailing band.
   *  Tools are built lazily, so a tab that was inactive when the frame was
   *  created arrives with an empty list and fills it in on first show. */
  setItemTools(panel: string, tools: readonly Widget[]): this {
    const index = this.#items.findIndex((item) => item.id === panel);
    if (index < 0) return this;
    const current = requiredItem(this.#items, index);
    if (current.tools !== tools) this.#items[index] = { ...current, tools };
    this.#syncTrailing();
    return this;
  }

  /** Switch the showing panel without rebuilding the frame. */
  setActivePanel(panel: string): this {
    if (!this.#items.some((item) => item.id === panel) || this.#active.get() === panel) return this;
    this.#active.set(panel);
    this.#syncTrailing();
    return this;
  }

  /** The bottom strip's bounds — tabs reorder here before a dock drag starts. */
  tabStripRect() {
    return this.#strip?.measure() ?? null;
  }

  onActivate(handler: (panel: string) => void): this {
    this.#onActivate.set(handler);
    return this;
  }

  onClose(handler: (panel: string) => void): this {
    this.#onClose.set(handler);
    return this;
  }

  /** A tab was dragged to `index` within this frame's strip. */
  onReorder(handler: (panel: string, index: number) => void): this {
    this.#onReorder.set(handler);
    return this;
  }

  onGrip(handler: (sample: DockPanelGrip) => void): this {
    this.#onGrip.set(handler);
    return this;
  }

  /** Show the pushpin; a press pins (or, on an auto-hidden frame, docks) the
   *  active panel. */
  onPin(handler: (panel: string) => void): this {
    this.#onPin.set(handler);
    this.#pin.hidden(false);
    return this;
  }

  /** A right-click on a panel's grip (its band, or its tab) at client (x, y). */
  onMenu(handler: (panel: string, x: number, y: number) => void): this {
    this.#onMenu.set(handler);
    return this;
  }

  /** Mark this frame as an auto-hidden panel's slide-out: the pushpin lies
   *  sideways and offers to dock the panel again. */
  autoHidden(): this {
    this.#pin.iconName("pin-sideways").tooltip("Dock").ariaLabel("Dock");
    return this;
  }

  /** Hand the active panel's tools back before this frame is disposed. */
  releaseTools(): void {
    for (const item of this.#items) {
      for (const tool of item.tools ?? [])
        if (tool.parent === this.#tools) this.#tools.remove(tool);
    }
  }

  #buildBand(): Box {
    const item = this.#activeItem();
    // A narrow rail truncates the title rather than painting it under the
    // header buttons.
    const title = this.#title.style("inline").minW(0).nowrap().ellipsis();
    const lead = new Box().inlineFlex().items("center").gap(6).minW(0).child(title);
    const band = widgetKernel(
      new Box()
        .flexRow()
        .items("center")
        .justify("between")
        .flexNone()
        .padX(8)
        .padY(4)
        .size(13)
        .uppercase()
        .letterSpacing(0.05)
        .opacity(0.7)
        .background(foregroundColor(0.05))
        .borderBottom(foregroundColor(0.18))
        .cursor("grab")
        .ownsTouch()
        .noSelect(),
    )
      .semantics({ role: "heading", label: item.title })
      .child(lead)
      .child(this.#trailing);
    lead.insert(this.#icon.w(14).h(14), 0);
    for (const grip of [band, lead, title, this.#icon]) this.#gripIds.set(grip.id, item.id);
    this.#wireGrip(band, false);
    return band;
  }

  #buildStrip(): Box {
    const tabs = widgetKernel(new Box("tabs-connected-bottom").padX(6))
      .semantics({ role: "tablist" })
      .grow()
      .minW(0)
      .reorderable({ axis: "x" })
      .onItemReorder(({ item: source, target, after }) => {
        const without = this.#items.map((item) => item.id).filter((id) => id !== source);
        const at = without.indexOf(target);
        if (at >= 0) this.#onReorder.get()?.(source, at + (after ? 1 : 0));
      });
    for (const item of this.#items) {
      const label = new Text(item.title).style("inline").ellipsis().minW(0);
      const tab = widgetKernel(
        widgetKernel(
          new Box("tab-connected-bottom").inlineFlex().items("center").size(12).padX(8).padY(2),
        )
          .semantics({ role: "tab", focusable: true, label: item.title })
          .bindSelected({ get: () => this.#active.get() === item.id })
          .reorderItem(item.id)
          .onClick(() => {
            this.#pick(item.id);
          }),
      ).onKeyEvent((event) => {
        if (event.kind !== "down" || (event.key !== "Enter" && event.key !== " ")) return;
        this.#pick(item.id);
        return { type: "consume" };
      });
      tab.child(label);
      this.#gripIds.set(tab.id, item.id);
      this.#gripIds.set(label.id, item.id);
      this.#wireGrip(tab, true);
      tabs.child(tab);
    }
    return new Box()
      .flexRow()
      .items("end")
      .flexNone()
      .background(foregroundColor(0.05))
      .child(tabs);
  }

  #pick(panel: string): void {
    if (this.#active.get() === panel) return;
    this.setActivePanel(panel);
    this.#onActivate.get()?.(panel);
  }

  /** Grip samples come straight off the retained pointer route, whose `id`
   *  says which descendant was pressed: a press on a tool or the close
   *  button must never start a dock drag. */
  #wireGrip(grip: Box, fromTab: boolean): void {
    grip.onRightClick((event) => {
      if (!this.#onMenu.get()) return;
      const panel = fromTab
        ? (this.#gripIds.get(grip.id) ?? this.#active.get())
        : this.#active.get();
      this.#onMenu.get()?.(panel, event.x, event.y);
      return { type: "consume" };
    });
    grip.onPointer((event: PointerSample) => {
      if (event.phase === "down") {
        const panel = this.#gripIds.get(event.id);
        if (panel === undefined || event.button !== 0 || this.#gripPointer !== null) return;
        this.#gripPointer = event.pointerId;
        this.#gripPanel = fromTab ? panel : this.#active.get();
        grip.capturePointer(event.pointerId);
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
        grip.releasePointer(pointerId);
      }
      this.#onGrip.get()?.({
        phase: event.phase,
        panel: this.#gripPanel,
        pointerId,
        x: event.clientX,
        y: event.clientY,
        fromTab,
      });
    });
  }

  #activeItem(): DockPanelFrameItem {
    return (
      this.#items.find((item) => item.id === this.#active.get()) ?? requiredItem(this.#items, 0)
    );
  }

  #syncTrailing(): void {
    const active = this.#activeItem();
    const wanted = [...(active.tools ?? [])];
    for (const child of this.#tools.childNodes.slice()) {
      if (!wanted.includes(child as Widget)) this.#tools.remove(child);
    }
    wanted.forEach((tool, index) => {
      if (this.#tools.childNodes[index] !== tool) this.#tools.insert(tool, index);
    });
    this.#title.text(active.title);
    this.#icon.name(active.icon ?? "").hidden(!active.icon);
    widgetKernel(this.#header).semantics({ label: active.title });
    this.#close.hidden(active.closable === false);
    this.#more.hidden(!active.menu);
    if (active.menu) this.#more.menu(active.menu);
  }
}
