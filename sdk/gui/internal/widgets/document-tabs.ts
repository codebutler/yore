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
//     are REQUESTS; the app changes its own signal,
//     so dirty-close prompts stay app policy.
//   - The strip is built on the shared `Widget.reorderable`/`.reorderItem`/
//     `.noDrag()` primitives (sdk/gui/drag-reorder.ts), so two strips sharing
//     one mime can hand a LIVE tab to each other — Terminal's cross-window
//     tab adoption.
//   - `releaseContent(id)` hands a live pane back to the app without
//     disposing it: the move-to-another-window path (the receiving strip's
//     `onPaneNeeded` answers with that same widget).
//   - Keyboard chords (mod+w, ctrl+tab) are the APP's keymap, not baked in.
//   - Tabs that do not fit are listed in a » menu button beside the strip,
//     and the active tab always shows — the same overflow every tab strip
//     has (tab-strip-overflow.ts).

import { Style } from "../style.ts";
import { computed, effect, root, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import { bindKeyed } from "../bind-keyed.ts";
import { Box } from "./box.ts";
import { Badge } from "./badge.ts";
import { EmptyNote } from "./empty-note.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { TabStripOverflow } from "./tab-strip-overflow.ts";
import { structuralLimit } from "./structural-input-limit-error.ts";
import { Widget, buttonColor, ch, foregroundColor, INHERIT_PAINT, inputColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { itemAt } from "../../../std/array.ts";

/** One tab of a `DocumentTabs` strip. Rows are kept by `id`: a new list with
 *  a changed record for the same id (a shell's OSC title, an editor's dirty
 *  bit) updates that row in place, and any drag in flight survives. */
export interface DocumentTab {
  /** The tab's id: what every event reports. */
  readonly id: string;
  /** The tab's label. */
  readonly title: string;
  /** `px-` icon name (bare names work too, like every Icon consumer). */
  readonly icon?: string;
  /** Shows the unsaved-changes dot. */
  readonly dirty?: boolean;
  /** Default true. A non-closable tab shows no close affordance and ignores
   *  middle-click. */
  readonly closable?: boolean;
  /** Shown when the pointer rests on the tab. */
  readonly tooltip?: string;
}

/**
 * A strip of document tabs over the panes they show, as in an editor: the
 * app owns the list (`tabs`), the strip reports presses, closes and drags as
 * requests, and each tab's pane is built the first time it is in front
 * (`onPaneNeeded` → `paneContent`), then kept while it is hidden.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Text
 * import "gui/tools" for DocumentTabs
 * var tabs = DocumentTabs.new()
 * tabs.onPaneNeeded {|e| tabs.paneContent(e.id, Text.new("Page %(e.id)")) }
 * tabs.onClose {|e| System.print("close %(e.id)?") }
 * tabs.tabs([{"id": "a", "title": "One"}, {"id": "b", "title": "Two", "dirty": true}])
 * tabs.activeTab = "b"
 * System.print(tabs.activeTab) //> b
 * ```
 *
 * @wren-control icon=files size=320x200 min=80x40 event=Activate
 * @wren-category Bars
 */
export class DocumentTabs extends Widget {
  readonly #bar: Box;
  readonly #strip: Box;
  /** The » menu of the tabs that do not fit, beside the strip. */
  readonly #overflow: TabStripOverflow;
  /** Each tab's row, by tab id — what the overflow measures and hides. */
  readonly #rows = new Map<string, Widget>();
  readonly #trailing: Box;
  readonly #panes: Box;
  readonly #contents = new Map<string, Widget>();

  readonly #tabs = signal<readonly DocumentTab[]>([]);
  /** The tab in front. Row selection and pane visibility read it. */
  readonly #activeId = signal<string | null>(null);
  #onPaneNeeded: ((id: string) => void) | null = null;
  /** Tab ids whose pane has been asked for and not yet given. */
  readonly #asked = new Set<string>();
  /** Each asked tab's reactive scope (what its handler built), disposed
   *  when the tab leaves the list. */
  readonly #scopes = new Map<string, () => void>();
  #empty: Widget | null = null;
  /** "No tabs" while the list is empty (a widget given to `emptyState`
   *  shows instead when there is one). */
  readonly #customEmpty = signal(false);
  readonly #emptyNote = new EmptyNote(
    () => this.#tabs.get().length === 0 && !this.#customEmpty.get(),
    (note) => this.#panes.child(note),
  );
  #mime: string | undefined;
  #closeHandler: ((id: string) => void) | null = null;
  #reorderHandler: ((srcId: string, targetId: string, after: boolean) => void) | null = null;
  #adoptHandler: ((srcId: string, targetId: string | null, after: boolean) => void) | null = null;
  #reorderWired = false;
  #adoptWired = false;
  #activateHandlers: Array<(id: string) => void> = [];

  /** An empty strip: give it `tabs`. */
  constructor() {
    super("box");
    this.flexCol().minH(0);
    this.own(() => {
      for (const dispose of this.#scopes.values()) dispose();
      this.#scopes.clear();
    });

    this.#strip = widgetKernel(new Box().flexRow().grow().minW(0).clip()).semantics({
      role: "tablist",
    });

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
          if (widget) rows.push({ widget, label: tab.title, icon: tab.icon });
        }
        return rows;
      },
      selected: () => {
        const id = this.#activeId.get();
        return this.#tabs.get().findIndex((tab) => tab.id === id);
      },
      activate: (index) => {
        const tab = itemAt(this.#tabs.get(), index);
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

    // Keyed by tab id, so a row (and any drag in flight) survives a list
    // update, and a row's own effects dispose with it.
    bindKeyed(this.#strip, this.#tabs, (tab) => tab.id, this.#renderTab.bind(this));
    this.#strip.own(
      effect(() => {
        const tabs = this.#tabs.get();
        untrack(() => {
          this.#dropStaleContent(tabs);
          this.#ensureActiveContent();
          this.#applyPaneVisibility();
          this.#empty?.hidden(tabs.length > 0);
        });
        this.afterMount(() => {
          this.#overflow.reflow("tabs");
        });
      }),
    );
    this.own(
      effect(() => {
        this.#activeId.get();
        untrack(() => {
          this.#ensureActiveContent();
          this.#applyPaneVisibility();
        });
        // An active tab past the strip's edge (a new tab, a Ctrl+Tab) scrolls in.
        this.afterMount(() => {
          this.#overflow.reflow("active");
        });
      }),
    );
  }

  /** The app's tab list. Rows are kept by id, so a new list with a changed
   *  record for an id updates that tab in place. */
  tabs(list: readonly DocumentTab[]): this {
    structuralLimit("DocumentTabs", list.length, 128);
    this.#tabs.set(list);
    return this;
  }

  /** The tabs shown. */
  getTabs(): readonly DocumentTab[] {
    return this.#tabs.get();
  }

  /** Follows a signal of the tab list (see `tabs`). */
  bindTabs(source: ReadSignal<readonly DocumentTab[]>): this {
    return this.own(effect(() => this.tabs(source.get())));
  }

  /** Puts the tab `id` in front (null: none), showing its pane. */
  activeTab(id: string | null): this {
    this.#activeId.set(id);
    return this;
  }

  /** The id of the tab in front, or null. */
  getActiveTab(): string | null {
    return this.#activeId.get();
  }

  /** Follows a signal of the tab in front (see `activeTab`). Pair it with
   *  `onActivate` to keep the signal following the user. */
  bindActiveTab(source: ReadSignal<string | null>): this {
    return this.own(effect(() => this.activeTab(source.get())));
  }

  /** The tab `id` is in front for the first time and has no pane yet:
   *  build it and hand it over with `paneContent(id, widget)`. The strip
   *  hides it while another tab is in front and disposes it when the id
   *  leaves the list. */
  onPaneNeeded(handler: (id: string) => void): this {
    this.#onPaneNeeded = handler;
    // A tab in front already (the strip still being declared) asks after the
    // current turn, once the caller's variable is assigned.
    queueMicrotask(() => {
      if (this.lifecycle !== "disposed") this.#ensureActiveContent();
    });
    return this;
  }

  /** The pane of the tab `id` (the answer to `onPaneNeeded`), replacing
   *  the one it had. (Named `pane…`, not `content`: `Widget.content` is the
   *  retained content patch every widget already has.) */
  paneContent(id: string, widget: Widget): this {
    this.#asked.delete(id);
    const old = this.#contents.get(id);
    if (old && old !== widget && old.lifecycle !== "disposed") old.dispose();
    widgetKernel(widget.absolute().inset(0)).semantics({ role: "tabpanel" });
    this.#contents.set(id, widget);
    if (widget.parent !== this.#panes) this.#panes.child(widget);
    this.#applyPaneVisibility();
    return this;
  }

  /**
   * The note shown while it has no tabs ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No tabs"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no tabs. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no tabs (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /** Shown in the pane area while the tab list is empty. */
  emptyState(widget: Widget): this {
    this.#empty?.dispose();
    this.#empty = widget.absolute().inset(0);
    this.#customEmpty.set(true);
    widget.hidden(this.#tabs.get().length > 0);
    this.#panes.child(widget);
    return this;
  }

  /** A widget pinned at the right end of the bar (Terminal's "+"). */
  trailing(widget?: Widget): this {
    while (this.#trailing.childNodes.length) {
      const child = this.#trailing.childNodes[0];
      if (!child) throw new Error("Trailing tab widget list is inconsistent");
      child.dispose();
    }
    if (widget) this.#trailing.child(widget);
    return this;
  }

  /** A close REQUEST — the widget never removes the tab itself. */
  onClose(handler: (id: string) => void): this {
    this.#closeHandler = handler;
    return this;
  }

  /** A tab was dragged to another place in the strip: move `srcId` before
   *  `targetId` (after it when `after`). A request — the strip does not
   *  reorder itself (see applyReorder). */
  onReorder(handler: (srcId: string, targetId: string, after: boolean) => void): this {
    this.#reorderHandler = handler;
    return this.#wireReorder();
  }

  /** Lets tabs be dragged between strips that share `mime` (Terminal's
   *  windows). A strip with no `onAdopt` still rejects foreign drags. */
  dragMime(mime: string): this {
    this.#mime = mime;
    return this.#wireReorder();
  }

  /** A tab dragged in from ANOTHER strip sharing the `dragMime` was dropped
   *  here, before `targetId` (after it when `after`; null: past the last
   *  tab). Without it, foreign drags are rejected. */
  onAdopt(handler: (srcId: string, targetId: string | null, after: boolean) => void): this {
    this.#adoptHandler = handler;
    return this.#wireReorder();
  }

  /**
   * The user put a tab in front (a press, Enter or the » menu). Reported
   * after its pane is shown — the moment an engine or editor can measure and
   * focus itself.
   *
   * @wren-design
   */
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
    this.#strip.reorderable({ mime: this.#mime });
    if (!this.#reorderWired) {
      this.#reorderWired = true;
      this.#strip.onItemReorder(({ item: source, target, after }) =>
        this.#reorderHandler?.(source, target, after),
      );
    }
    if (this.#adoptHandler && !this.#adoptWired) {
      this.#adoptWired = true;
      this.#strip.onItemAdopt(({ item: source, target, after }) =>
        this.#adoptHandler?.(source, target, after),
      );
    }
    return this;
  }

  /** The latest record for a tab id (a row follows it). */
  #current(tab: DocumentTab): ReadSignal<DocumentTab> {
    return computed(() => this.#tabs.get().find((t) => t.id === tab.id) ?? tab);
  }

  #renderTab(tab: DocumentTab): Widget {
    const active = computed(() => this.#activeId.get() === tab.id);
    const current = this.#current(tab);
    const title = computed(() => current.get().title);
    const dirty = computed(() => !!current.get().dirty);
    const closable = tab.closable !== false;

    const row = widgetKernel(
      new Box()
        .reorderItem(tab.id)
        .flexRow()
        .gap(6)
        .padL(10)
        .padR(8)
        .padY(4)
        .flexNone()
        .borderRight(foregroundColor(0.15))
        .foreground(foregroundColor(0.55))
        .cursor("pointer"),
    ).semantics({ role: "tab", focusable: true });
    if (tab.tooltip) row.tooltip(tab.tooltip);
    if (tab.icon) row.child(new Icon(tab.icon).size(13).opacity(0.7));
    row.child(new Text().bindText(title).size(15).maxW(ch(16)).ellipsis());
    row.child(
      new Badge()
        .dot(6)
        .background(foregroundColor(0.75))
        .bindHidden(computed(() => !dirty.get()))
        .lineAlign("middle"),
    );
    if (closable) row.child(this.#closeButton(tab.id));
    widgetKernel(
      row
        .hover(new Style().foreground(foregroundColor(0.85)).background(foregroundColor(0.05)))
        .bindSelected(active)
        .selectedStyle(new Style().foreground(foregroundColor(1)).background(inputColor()))
        .onClick(() => {
          this.#activate(tab.id);
        }),
    )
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
        this.afterMount(() => {
          this.#overflow.reflow("title");
        });
      }),
    );
    return row;
  }

  #closeButton(id: string): Button {
    return (
      widgetKernel(
        new Button().look("ghost").w(16).h(16).padX(0).rounded(3).inlineFlex().justify("center"),
      )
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
    this.#activeId.set(id);
    // After the pane is shown (the active effect ran synchronously).
    for (const handler of this.#activateHandlers) handler(id);
  }

  #ensureActiveContent(): void {
    const handler = this.#onPaneNeeded;
    const id = this.#activeId.get();
    if (!handler || !id || this.#contents.has(id) || this.#asked.has(id)) return;
    if (!this.#tabs.get().some((candidate) => candidate.id === id)) return;
    this.#asked.add(id);
    // Its own reactive scope: the pane lives until its tab closes, longer
    // than whatever effect asked for it.
    root((dispose) => {
      this.#scopes.set(id, dispose);
      handler(id);
    });
  }

  #dropStaleContent(tabs: readonly DocumentTab[]): void {
    const live = new Set(tabs.map((tab) => tab.id));
    // Snapshot first: disposing a pane can re-enter and touch #contents.
    for (const id of this.#asked) if (!live.has(id)) this.#asked.delete(id);
    for (const [id, dispose] of Array.from(this.#scopes)) {
      if (live.has(id)) continue;
      this.#scopes.delete(id);
      dispose();
    }
    for (const [id, widget] of Array.from(this.#contents)) {
      if (live.has(id)) continue;
      this.#contents.delete(id);
      if (widget.lifecycle !== "disposed") widget.dispose();
    }
  }

  #applyPaneVisibility(): void {
    const id = this.#activeId.get();
    for (const [paneId, widget] of this.#contents) {
      if (widget.lifecycle === "disposed") continue;
      widget.hidden(paneId !== id);
    }
  }
}
