// Retained DocumentTabs widget (#950 / Wrench I5).
//
// A DYNAMIC tab well: a reorderable tab strip over an app-owned, identity
// retained tab list, plus the hosted panes underneath it. This is the sibling
// of `Tabs`/`TabbedPane` — those are FIXED option strips (a known set of
// choices; `TabbedPane.pane()` only binds an existing widget's visibility).
// DocumentTabs owns the panes: it builds one content widget per tab id, hides
// (never disposes) the inactive ones so a live session survives a tab switch,
// and disposes a content widget when its id leaves the list.
//
// Contract highlights:
//   - The widget NEVER mutates the tab list. `onClose`/`onReorder`/`onAdopt`
//     are REQUESTS; the app changes its own signal (the CardTable contract),
//     so dirty-close prompts stay app policy.
//   - The strip is built on the shared `Widget.reorderable`/`.reorderItem`/
//     `.noDrag()` primitives (sdk/gui/drag-reorder.ts), so two strips sharing
//     one mime can hand a LIVE tab to each other — Terminal's cross-window
//     tab adoption.
//   - `releaseContent(id)` hands a live pane back to the app without
//     disposing it: the move-to-another-window path (the receiving strip's
//     `pane()` factory returns that same widget).
//   - Keyboard chords (mod+w, ctrl+tab) are the APP's keymap, not baked in.

import { computed, effect, type ReadSignal, type Signal } from "../reactive.ts";
import { bindKeyed } from "../bind-keyed.ts";
import type { MenuHandle } from "../menu.ts";
import { Box } from "./box.ts";
import { Dot } from "./dot.ts";
import { GhostButton } from "./ghost-button.ts";
import { Icon } from "./icon.ts";
import { Label } from "./label.ts";
import { Widget, buttonColor, ch, foregroundColor, inheritColor, inputColor } from "./widget.ts";

/** One tab's value shape. Titles and dirty flags may be signals so a live
 *  rename (a shell's OSC title, an editor's dirty bit) updates in place
 *  without replacing the record — identity retention is what keeps the row's
 *  widgets, and any drag in flight, alive. */
export interface DocumentTab {
  readonly id: string;
  readonly title: string | ReadSignal<string>;
  /** `px-` icon name (bare names work too, like every Icon consumer). */
  readonly icon?: string;
  readonly dirty?: boolean | ReadSignal<boolean>;
  /** Default true. A non-closable tab shows no close affordance and ignores
   *  middle-click. */
  readonly closable?: boolean;
  readonly tooltip?: string;
}

/** Where a tab's context-menu request happened, as plain values. */
export interface DocumentTabMenuRequest<T extends DocumentTab> {
  readonly tab: T;
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function readText(value: string | ReadSignal<string>): ReadSignal<string> {
  return typeof value === "string" ? { get: () => value } : value;
}

function readFlag(value: boolean | ReadSignal<boolean> | undefined): ReadSignal<boolean> {
  if (value === undefined) return { get: () => false };
  return typeof value === "boolean" ? { get: () => value } : value;
}

export class DocumentTabs<T extends DocumentTab = DocumentTab> extends Box {
  readonly #bar: Box;
  readonly #strip: Box;
  readonly #overflow: GhostButton;
  readonly #trailing: Box;
  readonly #panes: Box;
  readonly #contents = new Map<string, Widget>();

  #tabs: ReadSignal<readonly T[]> = { get: () => [] };
  #active: Signal<string | null> | null = null;
  #contentFactory: ((tab: T) => Widget) | null = null;
  #empty: Widget | null = null;
  #mime: string | undefined;
  #closeHandler: ((id: string) => void) | null = null;
  #reorderHandler: ((srcId: string, targetId: string, after: boolean) => void) | null = null;
  #adoptHandler: ((srcId: string, targetId: string | null, after: boolean) => void) | null = null;
  #menuHandler: ((request: DocumentTabMenuRequest<T>) => void) | null = null;
  #activateHandlers: Array<(id: string) => void> = [];
  #overflowMenu: MenuHandle | null = null;

  constructor() {
    super();
    this.flexCol().minH(0);

    this.#strip = new Box()
      .flexRow()
      .grow()
      .minW(0)
      .clip()
      .semantics({ role: "tablist" })
      .onResize(() => this.#updateOverflow());

    this.#overflow = new GhostButton()
      .flexNone()
      .w(24)
      .inlineFlex()
      .justify("center")
      .color(foregroundColor(0.6))
      .cursor("pointer")
      .hover((style) => style.color(foregroundColor()).bg(foregroundColor(0.08)))
      .ariaLabel("All tabs")
      .hidden()
      .child(new Icon("chevron-down").size(14))
      .onClick((event) => this.#openOverflowMenu(event.left, event.bottom));

    this.#trailing = new Box().flexRow().flexNone().items("stretch");

    this.#bar = new Box()
      .flexRow()
      .items("stretch")
      .flexNone()
      .bg(buttonColor())
      .borderBottom(foregroundColor(0.15))
      .child(this.#strip)
      .child(this.#overflow)
      .child(this.#trailing);

    this.#panes = new Box().grow().relative().minH(0).bg(inputColor());

    this.child(this.#bar).child(this.#panes);
    this.#wireReorder();
    this.own(() => {
      this.#overflowMenu?.close();
      this.#overflowMenu = null;
    });
  }

  /** The app-owned tab list. Reuse item references across updates so each
   *  tab's row (and any drag in flight) is retained. */
  bindTabs(source: ReadSignal<readonly T[]>): this {
    this.#tabs = source;
    // Keyed by tab id, so a row (and any drag in flight) survives a list
    // update, and a row's own effects dispose with it.
    bindKeyed(this.#strip, source, (tab) => tab.id, this.#renderTab.bind(this));
    this.#strip.own(
      effect(() => {
        const tabs = source.get();
        this.#dropStaleContent(tabs);
        this.#ensureActiveContent();
        this.#applyPaneVisibility();
        this.#empty?.hidden(tabs.length > 0);
        this.afterMount(() => this.#updateOverflow());
      }),
    );
    return this;
  }

  /** The app-owned active tab id. The widget writes it on a tab press and
   *  reads it for pane visibility. */
  bindActive(source: Signal<string | null>): this {
    this.#active = source;
    this.own(
      effect(() => {
        source.get();
        this.#ensureActiveContent();
        this.#applyPaneVisibility();
      }),
    );
    return this;
  }

  /** Build a tab's pane. Called once per tab id, the first time that tab is
   *  active; the widget parents it (filling the pane area), hides it while
   *  another tab is active, and disposes it when the id leaves the list.
   *  (Named `pane`, not `content`: `Widget.content` is the retained content
   *  patch every widget already has.) */
  pane(factory: (tab: T) => Widget): this {
    this.#contentFactory = factory;
    // Builder order is free: catch up on whatever is already active.
    this.#ensureActiveContent();
    this.#applyPaneVisibility();
    return this;
  }

  /** Shown in the pane area while the tab list is empty. */
  emptyState(widget: Widget): this {
    this.#empty?.dispose();
    this.#empty = widget.absolute().inset(0);
    widget.hidden(this.#tabs.get().length > 0);
    this.#panes.child(widget);
    return this;
  }

  /** A widget pinned at the right end of the bar (Terminal's "+"). */
  trailing(widget?: Widget): this {
    while (this.#trailing.childNodes.length) this.#trailing.childNodes[0].dispose();
    if (widget) this.#trailing.child(widget);
    return this;
  }

  /** A close REQUEST — the widget never removes the tab itself. */
  onClose(handler: (id: string) => void): this {
    this.#closeHandler = handler;
    return this;
  }

  /** A drag-reorder request within this strip (see applyReorder). */
  onReorder(handler: (srcId: string, targetId: string, after: boolean) => void): this {
    this.#reorderHandler = handler;
    return this.#wireReorder();
  }

  /** A tab dragged in from ANOTHER strip sharing `mime` was dropped here
   *  (`targetId` null = dropped past the last tab). Omit to reject foreign
   *  drags, which is the default. */
  onAdopt(
    handler?: (srcId: string, targetId: string | null, after: boolean) => void,
    mime?: string,
  ): this {
    this.#adoptHandler = handler ?? null;
    if (mime !== undefined) this.#mime = mime;
    return this.#wireReorder();
  }

  /** Right-click on a tab, with the tab value and its bounds. */
  onContextMenu(handler: (request: DocumentTabMenuRequest<T>) => void): this {
    this.#menuHandler = handler;
    return this;
  }

  /** Fired AFTER the activated tab's pane is shown — the moment an engine or
   *  editor can measure and focus itself. */
  onActivate(handler: (id: string) => void): this {
    this.#activateHandlers.push(handler);
    return this;
  }

  /** Hand a live pane back to the app WITHOUT disposing it: the widget
   *  forgets the id, unparents the pane and returns it. The cross-window move
   *  ("lift this tab out alive") calls this before the tab leaves the list;
   *  the receiving strip's `pane()` factory returns that same widget. */
  releaseContent(id: string): Widget | null {
    const widget = this.#contents.get(id) ?? null;
    if (!widget) return null;
    this.#contents.delete(id);
    if (widget.lifecycle !== "disposed") {
      widget.hidden(false);
      this.#panes.remove(widget);
    }
    return widget;
  }

  /** The live pane for a tab id, if one has been built. */
  paneFor(id: string): Widget | null {
    return this.#contents.get(id) ?? null;
  }

  #wireReorder(): this {
    this.#strip.reorderable({
      mime: this.#mime,
      onReorder: (srcId, targetId, after) => this.#reorderHandler?.(srcId, targetId, after),
      ...(this.#adoptHandler
        ? {
            onAdopt: (srcId: string, targetId: string | null, after: boolean) =>
              this.#adoptHandler?.(srcId, targetId, after),
          }
        : {}),
    });
    return this;
  }

  #renderTab(tab: T): Widget {
    const active = computed(() => this.#active?.get() === tab.id);
    const title = readText(tab.title);
    const dirty = readFlag(tab.dirty);
    const closable = tab.closable !== false;

    const row = new Box()
      .reorderItem(tab.id)
      .flexRow()
      .gap(6)
      .padL(10)
      .padR(8)
      .padY(4)
      .flexNone()
      .borderRight(foregroundColor(0.15))
      .color(foregroundColor(0.55))
      .cursor("pointer")
      .semantics({ role: "tab" });
    if (tab.tooltip) row.tooltip(tab.tooltip);
    if (tab.icon) row.child(new Icon(tab.icon).size(13).opacity(0.7));
    row.child(new Label().bindText(title).size(15).maxW(ch(16)).ellipsis());
    row.child(
      new Dot(6)
        .bg(foregroundColor(0.75))
        .bindHidden(computed(() => !dirty.get()))
        .vAlign("middle"),
    );
    if (closable) row.child(this.#closeButton(tab.id));
    row
      .hover((style) => style.color(foregroundColor(0.85)).bg(foregroundColor(0.05)))
      .selected(active, (style) => style.color(foregroundColor(1)).bg(inputColor()))
      .onClick(() => this.#activate(tab.id))
      .onPointerPress((event) => {
        // Middle-click closes — another REQUEST, never a local removal.
        if (event.button !== 1 || !closable) return;
        event.preventDefault();
        event.consume();
        this.#closeHandler?.(tab.id);
      });
    if (this.#menuHandler) {
      row.onRightClick((event) => {
        this.#menuHandler?.({
          tab,
          x: event.x,
          y: event.y,
          left: event.left,
          top: event.top,
          right: event.right,
          bottom: event.bottom,
        });
      });
    }
    return row;
  }

  #closeButton(id: string): GhostButton {
    return (
      new GhostButton()
        .w(16)
        .h(16)
        .padX(0)
        .rounded(3)
        .inlineFlex()
        .justify("center")
        .color(inheritColor())
        .opacity(0.55)
        .hover((style) => style.opacity(1).bg(foregroundColor(0.15)))
        .tabIndex(-1)
        .ariaLabel("Close tab")
        // Opt out of the tab's drag so a press on close never lifts it.
        .noDrag()
        .child(new Icon("close").size(12))
        // pointerdown (not click) so the tab isn't activated first.
        .onPointerPress((event) => {
          event.preventDefault();
          event.consume();
          this.#closeHandler?.(id);
        })
    );
  }

  #activate(id: string): void {
    this.#active?.set(id);
    // After the pane is shown (the bindActive effect ran synchronously).
    for (const handler of this.#activateHandlers) handler(id);
  }

  #ensureActiveContent(): void {
    const factory = this.#contentFactory;
    const id = this.#active?.get() ?? null;
    if (!factory || !id || this.#contents.has(id)) return;
    const tab = this.#tabs.get().find((candidate) => candidate.id === id);
    if (!tab) return;
    const widget = factory(tab);
    widget.absolute().inset(0).semantics({ role: "tabpanel" });
    this.#contents.set(id, widget);
    if (widget.parent !== this.#panes) this.#panes.child(widget);
  }

  #dropStaleContent(tabs: readonly T[]): void {
    const live = new Set(tabs.map((tab) => tab.id));
    // Snapshot first: disposing a pane can re-enter and touch #contents.
    for (const [id, widget] of Array.from(this.#contents)) {
      if (live.has(id)) continue;
      this.#contents.delete(id);
      if (widget.lifecycle !== "disposed") widget.dispose();
    }
  }

  #applyPaneVisibility(): void {
    const id = this.#active?.get() ?? null;
    for (const [paneId, widget] of this.#contents) {
      if (widget.lifecycle === "disposed") continue;
      widget.hidden(paneId !== id);
    }
  }

  #updateOverflow(): void {
    let overflowing = false;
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
    this.#overflow.hidden(!overflowing);
    if (!overflowing) {
      this.#overflowMenu?.close();
      this.#overflowMenu = null;
    }
  }

  #openOverflowMenu(left: number, bottom: number): void {
    const tabs = this.#tabs.get();
    if (!tabs.length) return;
    const activeId = this.#active?.get() ?? null;
    void import("../menu.ts").then(({ openMenu }) => {
      if (this.lifecycle === "disposed") return;
      this.#overflowMenu = openMenu(
        {
          x: left,
          y: bottom,
          items: tabs.map((tab) => ({
            label: readText(tab.title).get(),
            current: tab.id === activeId,
            action: () => this.#activate(tab.id),
          })),
          onClose: () => {
            this.#overflowMenu = null;
          },
        },
        this.requireEnvironment(),
      );
    });
  }
}
