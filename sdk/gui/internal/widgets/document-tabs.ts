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
//   - Tabs that do not fit are listed in a » menu button beside the strip,
//     and the active tab always shows — the same overflow every tab strip
//     has (tab-strip-overflow.ts).

import { Style } from "../style.ts";
import { computed, effect, signal, type ReadSignal, type Signal } from "../../../std/signal.ts";
import { bindKeyed } from "../bind-keyed.ts";
import { Box } from "./box.ts";
import { Dot } from "./dot.ts";
import { GhostButton } from "./ghost-button.ts";
import { Icon } from "./icon.ts";
import { Label } from "./label.ts";
import { TabStripOverflow } from "./tab-strip-overflow.ts";
import { Widget, buttonColor, ch, foregroundColor, INHERIT_PAINT, inputColor } from "./widget.ts";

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
  /** The » menu of the tabs that do not fit, beside the strip. */
  readonly #overflow: TabStripOverflow;
  /** Each tab's row, by tab id — what the overflow measures and hides. */
  readonly #rows = new Map<string, Widget>();
  readonly #trailing: Box;
  readonly #panes: Box;
  readonly #contents = new Map<string, Widget>();

  #tabs: ReadSignal<readonly T[]> = { get: () => [] };
  /** Always-live active id. Row selection reads this, so `bindTabs` before
   *  `bindActive` still subscribes; `bindActive` mirrors the app signal in. */
  readonly #activeId = signal<string | null>(null);
  #active: Signal<string | null> | null = null;
  #contentFactory: ((tab: T) => Widget) | null = null;
  #empty: Widget | null = null;
  #mime: string | undefined;
  #closeHandler: ((id: string) => void) | null = null;
  #reorderHandler: ((srcId: string, targetId: string, after: boolean) => void) | null = null;
  #adoptHandler: ((srcId: string, targetId: string | null, after: boolean) => void) | null = null;
  #activateHandlers: Array<(id: string) => void> = [];

  constructor() {
    super();
    this.flexCol().minH(0);

    this.#strip = new Box().flexRow().grow().minW(0).clip().semantics({ role: "tablist" });

    // Tabs past the strip's edge are listed in a » menu; the active tab
    // always shows (tab-strip-overflow.ts).
    this.#overflow = new TabStripOverflow({
      strip: this.#strip,
      // Between the strip and the trailing widget (Terminal's "+").
      place: (button) => this.#bar.insert(button, this.#bar.childNodes.indexOf(this.#trailing)),
      tabs: () => {
        const rows: { widget: Widget; label: string; icon?: string }[] = [];
        for (const tab of this.#tabs.get()) {
          const widget = this.#rows.get(tab.id);
          if (widget) rows.push({ widget, label: readText(tab.title).get(), icon: tab.icon });
        }
        return rows;
      },
      selected: () => {
        const id = this.#activeId.get();
        return this.#tabs.get().findIndex((tab) => tab.id === id);
      },
      activate: (index) => {
        const tab = this.#tabs.get()[index];
        if (tab) this.#activate(tab.id);
      },
    });
    this.#trailing = new Box().flexRow().flexNone().items("stretch");

    this.#bar = new Box()
      .flexRow()
      .items("stretch")
      .flexNone()
      .background(buttonColor())
      .borderBottom(foregroundColor(0.15))
      .child(this.#strip)
      .child(this.#trailing);

    this.#panes = new Box().grow().relative().minH(0).background(inputColor());

    this.child(this.#bar).child(this.#panes);
    this.#wireReorder();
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
        this.afterMount(() => this.#overflow.reflow("tabs"));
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
        this.#activeId.set(source.get());
        this.#ensureActiveContent();
        this.#applyPaneVisibility();
        // An active tab past the strip's edge (a new tab, a Ctrl+Tab) scrolls in.
        this.afterMount(() => this.#overflow.reflow("active"));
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
    const active = computed(() => this.#activeId.get() === tab.id);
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
      .foreground(foregroundColor(0.55))
      .cursor("pointer")
      .semantics({ role: "tab", focusable: true });
    if (tab.tooltip) row.tooltip(tab.tooltip);
    if (tab.icon) row.child(new Icon(tab.icon).size(13).opacity(0.7));
    row.child(new Label().bindText(title).size(15).maxW(ch(16)).ellipsis());
    row.child(
      new Dot(6)
        .background(foregroundColor(0.75))
        .bindHidden(computed(() => !dirty.get()))
        .lineAlign("middle"),
    );
    if (closable) row.child(this.#closeButton(tab.id));
    row
      .hover(new Style().foreground(foregroundColor(0.85)).background(foregroundColor(0.05)))
      .bindSelected(active)
      .selectedStyle(new Style().foreground(foregroundColor(1)).background(inputColor()))
      .onClick(() => this.#activate(tab.id))
      .onKeyEvent((event) => {
        if (event.kind !== "down" || (event.key !== "Enter" && event.key !== " ")) return;
        this.#activate(tab.id);
        return { type: "consume" };
      })
      .onPointerPress((event) => {
        // Middle-click closes — another REQUEST, never a local removal.
        if (event.button !== 1 || !closable) return;
        event.preventDefault();
        event.consume();
        this.#closeHandler?.(tab.id);
      });
    this.#rows.set(tab.id, row);
    row.own(() => {
      if (this.#rows.get(tab.id) === row) this.#rows.delete(tab.id);
    });
    this.#overflow.watch(row);
    row.own(
      effect(() => {
        title.get();
        // A live title (an OSC rename) changes the row's width without
        // resizing the strip — and a hidden row reports no resize at all.
        this.afterMount(() => this.#overflow.reflow("title"));
      }),
    );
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
        .paint({ foreground: INHERIT_PAINT })
        .opacity(0.55)
        .hover(new Style().opacity(1).background(foregroundColor(0.15)))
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
}
