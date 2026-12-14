// Retained DocumentLayout widget: document tabs in a grid of groups.
//
// The arrangement is a `DocumentLayoutValue` (../document-layout-model.ts):
// splits over tab groups, one of them focused. This widget renders it — one
// DocumentGroupFrame per group, split shells from ../split-shell.ts — and
// turns gestures (a tab drag, the tab menu, commands) into model operations.
//
// Contract:
//   - The app owns the tab records (`bindTabs`) and every close (`onClose` is
//     a REQUEST). The layout owns where each tab sits.
//   - `bindActiveTab` is the focused group's active tab. The layout writes it on
//     every change; the app writing an id activates that tab wherever it sits
//     and focuses its group; the app writing null (or an id the layout does
//     not have) gets the layout's own answer back. So closing the active tab
//     of a split group activates a neighbour in that group.
//   - Each tab's pane is built once, on its first showing, in a permanent
//     host keyed by tab id. Moving a tab between groups moves the host — the
//     same live widget — never rebuilds it; inactive panes are hidden, not
//     disposed; a pane is disposed when its id leaves `bindTabs`.
//   - Inside the window, tabs only ever drop into this layout's own groups.
//
//   - With `persistKey` the layout stores its arrangement, and its editor
//     windows' (every other layout of its drag key that holds tabs, with that
//     window's frame), under `yore-doc-layout.<persistKey>`. On load the app
//     reopens `restoredTabs()` that still exist, then calls `restore()`.
//
// `localStorage["yore.docLayout.dragDebug"]="1"` traces each drag
// (`[doc-layout-drag]`): arm, lift, every target change, the drop, cancels.

import { requiredValue } from "../invariant.ts";
import { requiredItem } from "../../../std/array.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { windowsOpeningIn } from "../window-presenter.ts";
import { widgetStateIn } from "../host-services.ts";
import { desktopWorkArea, normalFrameOf } from "../../../platform/desktop-area.ts";
import { viewport } from "../../../platform/viewport.ts";
import { frontmostWindowAt } from "../../../platform/window-stack.ts";
import {
  computed,
  effect,
  root,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../../std/signal.ts";
import { openContextMenu } from "../../menu.ts";
import { Menu } from "../menu-tree.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import {
  activateTab,
  documentLayout,
  effectiveTarget,
  findGroup,
  fitWindowRect,
  insertTab,
  focusGroup,
  focusedGroup,
  groupOf,
  groupsIn,
  moveTab,
  neighbourGroup,
  normalize,
  parseStoredLayout,
  previewRect,
  reconcile,
  regionAt,
  resizeAt,
  serializeStoredLayout,
  splitTab,
  storedTabs,
  tabsIn,
  DOC_SIZE_POLICY,
  type DocDirection,
  type DocDropTarget,
  type DocGroup,
  type DocGroupRects,
  type DocRect,
  type DocSide,
  type DocTree,
  type DocumentLayoutValue,
  type DocumentTabPosition,
  type StoredDocumentLayout,
  type StoredDocumentWindow,
} from "../document-layout-model.ts";
import { documentDrag, type DocumentDragCoordinator, type LayoutPeer } from "../document-drag.ts";
import { Z_BANDS } from "../floating-layer.ts";
import {
  adoptSplitShell,
  createSplitShell,
  type SplitShell,
  type SplitShellOptions,
} from "../split-shell.ts";
import { findPath, isSplit, type SplitPath } from "../split-tree.ts";
import { Box } from "./box.ts";
import { DocumentGroupFrame, type DocumentGroupGrip } from "./document-group-frame.ts";
import { readTabTitle, type DocumentLayoutTab } from "./document-tab-row.ts";
import { Text } from "./text.ts";
import { Surface } from "./surface.ts";
import { Window, windowSystem } from "./window.ts";
import { Widget, accentColor, buttonColor, foregroundColor } from "./widget.ts";
import { HandlerSlot, Listeners, uncaptured } from "../listeners.ts";

export const DOC_LAYOUT_DRAG_DEBUG = "yore.docLayout.dragDebug";
const dbg = (...values: unknown[]) => {
  flagLog(DOC_LAYOUT_DRAG_DEBUG, "doc-layout-drag", ...values);
};

const DRAG_THRESHOLD = 4;

export interface DocumentLayoutOptions {
  /** The shared drag key: layouts with one key accept each other's tabs
   *  (across windows). Omit to keep tabs inside this layout. */
  readonly key?: string;
  /** Store the arrangement (and its editor windows') in local storage under
   *  `yore-doc-layout.<persistKey>`. Omit to keep nothing. */
  readonly persistKey?: string;
  /** Where each group's tab strip sits: `"top"` (default) or `"left"`. */
  readonly tabPosition?: DocumentTabPosition;
}

/** A tab dropped here from another layout with the same key: the app moves
 *  its record from `from`'s list to this window's (its pane follows). */
export interface DocumentAdoptRequest {
  /** The dropped tab's id. */
  readonly tab: string;
  /** The window it came from. */
  readonly from: Window | null;
}

/** A tab torn off into a window of its own (dropped outside every window,
 *  Move to New Window, or a stored window reopening): the program opens a
 *  window holding a DocumentLayout with this one's key and moves `tab`'s
 *  record into it; the tab's live pane follows on its own. `rect` is the new
 *  window's frame, in desktop pixels. */
export interface DocumentTearOffRequest {
  /** The window the tab is leaving. */
  readonly owner: Window;
  /** The tab's id. */
  readonly tab: string;
  /** Where the new window goes. */
  readonly rect: DocumentWindowRect;
  /** Reopening a stored window: move every one of `tabs` in (`tab` is the
   *  first), then `arrange(value)` the new window's layout. */
  readonly restore?: DocumentTearOffRestore;
}

/** A window's frame, in desktop pixels. */
export interface DocumentWindowRect {
  /** Its left edge. */
  readonly x: number;
  /** Its top edge. */
  readonly y: number;
  /** Its width. */
  readonly width: number;
  /** Its height. */
  readonly height: number;
}

/** A stored window reopening: the tabs it held and how they sat. */
export interface DocumentTearOffRestore {
  /** How the window's tabs were arranged. */
  readonly value: DocumentLayoutValue;
  /** Every tab it held, the request's `tab` first. */
  readonly tabs: readonly string[];
}

/** A tab's right-click menu is opening: add the program's own rows to
 *  `menu`, after the layout's. The menu is live, so rows added a moment
 *  later still show. */
export interface DocumentTabMenuRequest {
  /** The tab's id. */
  readonly tab: string;
  /** The menu that is opening. */
  readonly menu: Menu;
}

/** How long `restore()` waits for its reopened windows to take their tabs:
 *  a tab no window has taken by then lands in this layout's grid. */
const RESTORE_WAIT_MS = 10_000;

/** Where a new or reopened window may land: the desktop's work area (the
 *  screen less the taskbar), or the viewport on a host with no desktop. */
function workArea(): { left: number; top: number; width: number; height: number } {
  return desktopWorkArea() ?? { left: 0, top: 0, ...viewport() };
}

/** One group, for menus and commands. */
export interface DocumentLayoutGroup {
  /** The group's id. */
  readonly id: string;
  /** "Group N", by position. */
  readonly label: string;
  /** Its tab ids, in strip order. */
  readonly tabs: readonly string[];
  /** The group's shown tab (null only for the lone empty group). */
  readonly active: string | null;
}

/** Where a tab the app is about to add lands (`placeNext`). */
export interface DocumentPlacement {
  /** Right after this tab, in its group; else at the end of the focused group. */
  readonly after?: string | null;
  /** Leave that group's shown tab alone. */
  readonly background?: boolean;
}

/** The layouts inside `node` (itself included), depth first. */
function* layoutsIn(node: WidgetNode): Generator<WidgetNode> {
  yield node;
  for (const child of node.childNodes) yield* layoutsIn(child);
}

interface PaneEntry {
  /** The permanent home of the tab's pane; this is what moves. */
  readonly host: Widget;
  content: Widget | null;
  dispose: (() => void) | null;
}

interface GroupEntry<T extends DocumentLayoutTab> {
  readonly frame: DocumentGroupFrame<T>;
  readonly tabs: Signal<readonly T[]>;
  readonly active: Signal<string | null>;
  readonly strong: Signal<boolean>;
  readonly label: Signal<string>;
}

interface DragState {
  readonly tab: string;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  phase: "armed" | "dragging" | "cancelled";
  rects: DocGroupRects[];
  /** Every same-key layout's groups, measured at lift. */
  peerRects: Map<LayoutPeer, DocGroupRects[]>;
  target: DocDropTarget | null;
  /** The layout `target` belongs to (this one, or another window's). */
  targetPeer: LayoutPeer | null;
  /** Released outside every layout and outside this window: a new window. */
  tearOff: boolean;
  /** The dragged tab's group, for a torn-off window's size. */
  groupSize: { width: number; height: number };
  /** This layout's own rect, measured at lift (keyed layouts only). */
  ownBounds: DocRect | null;
  releaseEscape: (() => void) | null;
}

interface DragOverlay {
  readonly surface: Surface;
  readonly tint: Box;
  /** The tab's label, by the pointer. */
  readonly ghost: Box;
  /** A torn-off window's outline, where it will open. */
  readonly outline: Box;
}

/**
 * Document tabs in a grid of groups that split side by side or stacked, as
 * in an editor: the app owns the tab list (`tabs`) and every close (a
 * request), the layout owns where each tab sits (`value`). A tab dragged to a
 * group's edge, or split from its menu, starts a new group; each tab's pane
 * is built the first time it shows (`onPaneNeeded` → `paneContent`) and kept,
 * moving with its tab, while it is hidden.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Text
 * import "gui/tools" for DocumentLayout
 * var layout = DocumentLayout.new()
 * layout.onPaneNeeded {|e| layout.paneContent(e.id, Text.new("Page %(e.id)")) }
 * layout.tabs([{"id": "a", "title": "One"}, {"id": "b", "title": "Two"}])
 * layout.splitTab("b", "right")
 * System.print(layout.groups().count) //> 2
 * ```
 *
 * @wren-control icon=snap-right size=400x260 min=120x80 event=Activate
 * @wren-category Layout
 */
export class DocumentLayout<T extends DocumentLayoutTab = DocumentLayoutTab> extends Widget {
  readonly #options: DocumentLayoutOptions;
  readonly #shellHost: Box;
  /** Where a pane waits, laid out but invisible, while its tab moves to
   *  another window: out of any group frame, so collapsing that group (or the
   *  render after it) cannot take the live pane down with it. */
  readonly #stash: Box;
  readonly #value = signal<DocumentLayoutValue>(documentLayout());
  readonly #tabs = signal<readonly T[]>([]);
  readonly #tabPosition: Signal<DocumentTabPosition>;
  #active: Signal<string | null> | null = null;
  readonly #onPaneNeeded = new HandlerSlot<(id: string) => void>();
  readonly #panes = new Map<string, PaneEntry>();
  /** Tabs `onPaneNeeded` has been asked about. */
  readonly #asked = new Set<string>();
  readonly #groups = new Map<string, GroupEntry<T>>();
  #splitShells = new Map<DocTree, SplitShell<DocGroup>>();
  #empty: Widget | null = null;
  #trailing: Widget | null = null;
  #hadTabs = false;
  readonly #onClose = new HandlerSlot<(id: string) => void>();
  readonly #onEmpty = new HandlerSlot<() => void>();
  readonly #onActivate = new Listeners<(id: string) => void>();
  readonly #onTabMenu = new HandlerSlot<(request: DocumentTabMenuRequest) => void>();
  #drag: DragState | null = null;
  #overlay: DragOverlay | null = null;
  #groupList!: ReadSignal<readonly DocumentLayoutGroup[]>;
  /** Tabs whose pane another layout has taken while this one still lists
   *  them (the app adds before it removes); render leaves them alone. */
  readonly #released = new Set<string>();
  readonly #peer: LayoutPeer | null;
  readonly #onTearOff = new HandlerSlot<(request: DocumentTearOffRequest) => void>();
  readonly #onAdopt = new HandlerSlot<(request: DocumentAdoptRequest) => void>();
  /** What the layout stored where it is shown: read there (null until). */
  #stored: StoredDocumentLayout | null = null;
  /** True while `restore()` waits for its windows to reopen: no writes. */
  #restoring = false;
  /** Tabs waiting for a restored window: kept out of this grid meanwhile. */
  readonly #held = new Set<string>();
  /** Ends a restore early, once every held tab has left this layout. */
  #restoreTaken: (() => void) | null = null;
  /** Where tabs not here yet should land (`placeNext`), by tab id. */
  readonly #placements = new Map<string, { after: string | null; background: boolean }>();
  #writeQueued = false;

  readonly #splitShell: SplitShellOptions<DocGroup> = {
    policy: DOC_SIZE_POLICY,
    label: "Resize groups",
    minExtent: (node, axis) => this.#minExtent(node, axis),
    onCommit: (shell) => {
      const path = this.#pathOf(shell.node);
      if (path) this.#apply((value) => resizeAt(value, path, shell.sizes));
    },
  };

  /** An empty layout. Layouts made with one `key` take each other's tabs
   *  (across windows); with a `persistKey` it remembers its arrangement. */
  constructor(options: DocumentLayoutOptions = {}) {
    super("box");
    this.#options = options;
    this.#tabPosition = signal<DocumentTabPosition>(options.tabPosition ?? "top");
    this.flexCol().minW(0).minH(0);
    this.#shellHost = new Box().flexCol().items("stretch").grow().minW(0).minH(0);
    this.#stash = new Box().absolute().inset(0).visibility("hidden").pointerEvents("none");
    this.relative().child(this.#shellHost).child(this.#stash);
    root((dispose) => {
      this.own(dispose);
      this.#groupList = computed(() =>
        groupsIn(this.#value.get().root).map((group, index) => ({
          id: group.id,
          label: `Group ${String(index + 1)}`,
          tabs: group.tabs,
          active: group.active,
        })),
      );
    });
    this.#peer = options.key ? this.#makePeer(options.key) : null;
    if (options.persistKey)
      this.whenHostServices((services) => {
        const store = widgetStateIn(services, "DocumentLayout");
        this.#stored = store
          ? parseStoredLayout(
              store.read(
                requiredValue(
                  this.#storageKey(),
                  "document-layout.ts: expected this.#storageKey()",
                ),
              ),
            )
          : null;
      });
    root((dispose) => {
      this.own(dispose);
      effect(() => {
        this.#value.get();
        untrack(() => {
          this.#valueChanged();
        });
      });
    });
    this.#render();
    this.own(() => {
      this.#endDrag();
    });
    const peer = this.#peer;
    if (peer) {
      let unregister: (() => void) | null = null;
      const offs: (() => void)[] = [];
      this.afterMount(() => {
        if (!unregister) {
          unregister = this.#coordinator().register(peer);
        }
        // Mounted now: claim through the coordinator like any layout, and
        // build the panes of tabs no other layout handed over.
        this.#claimMissing();
        this.#render();
        // A window moved or resized: the persisting layout stores its frame.
        const win = this.#ownerWindow();
        win?.onGeometryChange(() => {
          if (this.lifecycle === "mounted") this.#coordinator().changed(peer.key);
        });
        if (options.persistKey)
          offs.push(
            this.#coordinator().onChange(peer.key, () => {
              this.#queueWrite();
            }),
          );
      });
      this.own(() => {
        unregister?.();
        for (const off of offs.splice(0)) off();
      });
    }
    this.own(() => {
      for (const entry of this.#panes.values()) this.#disposePane(entry);
      this.#panes.clear();
    });
  }

  /** The layout that takes `id`'s pane when a layout in `environment` lets
   *  it go: a keyed layout of `key`, not mounted yet, listing `id` without
   *  its pane, inside a window opening in that environment (a program
   *  showed it and the desktop is still mounting it). Never one in another
   *  environment, nor one not shown anywhere: the hand-over stays inside one
   *  environment. */
  static #openingTaker(environment: UiEnvironment, key: string, id: string): DocumentLayout | null {
    for (const win of windowsOpeningIn(environment))
      for (const node of layoutsIn(win)) {
        if (!(node instanceof DocumentLayout) || node.lifecycle === "mounted") continue;
        const layout = node as DocumentLayout;
        if (layout.#peer?.key !== key || layout.#panes.get(id)?.content) continue;
        if (untrack(() => layout.#tabs.get()).some((tab) => tab.id === id)) return layout;
      }
    return null;
  }

  /** Take `id`'s live pane from a layout in the environment this one's
   *  window is opening in; false when it is no longer wanted here. */
  #takePane(id: string, pane: PaneEntry): boolean {
    const listed = untrack(() => this.#tabs.get()).some((tab) => tab.id === id);
    const placeholder = this.#panes.get(id);
    if (this.lifecycle === "disposed" || placeholder?.content || !listed) return false;
    dbg("claim", this.#options.key, id, "taken by a layout whose window is opening");
    // The empty host the render made while it waited gives way.
    if (placeholder) this.#disposePane(placeholder);
    this.#panes.set(id, pane);
    this.#render();
    return true;
  }

  /** Claim the panes of listed tabs this layout does not have yet. */
  #claimMissing(): void {
    const peer = this.#peer;
    if (!peer) return;
    let claimed = false;
    for (const tab of untrack(() => this.#tabs.get())) {
      // An empty host the render made before it mounted does not count.
      const placeholder = this.#panes.get(tab.id);
      if (placeholder?.content) continue;
      const handoff = this.#coordinator().claim(peer.key, tab.id, peer);
      if (!handoff) continue;
      if (placeholder) this.#disposePane(placeholder);
      this.#panes.set(tab.id, { ...handoff });
      claimed = true;
    }
    if (claimed) this.#render();
  }

  /** The drag key this layout was made with. */
  get key(): string | undefined {
    return this.#options.key;
  }

  // ── Declaration ───────────────────────────────────────────────────────────

  /** The app's tab records, in any order. Rows are kept by id (reuse a
   *  record to keep its row), and where each tab sits is the layout's. */
  tabs(list: readonly T[]): this {
    untrack(() => {
      this.#tabs.set(list);
      this.#syncTabs(list);
    });
    return this;
  }

  /**
   * The tab records (`tabs`).
   *
   * @wren-after-release Reading the tabs back comes to Wren after the release: a tab's dirty flag may be a live signal, which a returned value cannot carry yet.
   */
  getTabs(): readonly T[] {
    return untrack(() => this.#tabs.get());
  }

  /** Follows a signal of the tab records (see `tabs`). */
  bindTabs(source: ReadSignal<readonly T[]>): this {
    this.own(
      effect(() => {
        this.tabs(source.get());
      }),
    );
    return this;
  }

  /** Shows the tab `id` in its group and gives that group the focus (null:
   *  leave things as they are). */
  activeTab(id: string | null): this {
    untrack(() => {
      this.#fromApp(id);
    });
    return this;
  }

  /** The focused group's shown tab, or null. */
  getActiveTab(): string | null {
    return focusedGroup(this.value()).active;
  }

  /** Follows a signal of the focused group's tab (see `activeTab`); the
   *  layout writes it back when the user activates a tab or one closes. */
  bindActiveTab(source: Signal<string | null>): this {
    this.#active = source;
    this.own(
      effect(() => {
        this.activeTab(source.get());
      }),
    );
    return this;
  }

  /** Where each group's tab strip sits: `"top"` (horizontal, the default) or
   *  `"left"` (vertical along the group's leading edge). */
  tabPosition(position: DocumentTabPosition): this {
    untrack(() => {
      this.#tabPosition.set(position);
    });
    return this;
  }

  /** Where each group's tab strip sits (`"top"` or `"left"`). */
  getTabPosition(): DocumentTabPosition {
    return untrack(() => this.#tabPosition.get());
  }

  /** Follows a signal of where each group's tab strip sits (see `tabPosition`). */
  bindTabPosition(source: ReadSignal<DocumentTabPosition>): this {
    this.own(
      effect(() => {
        this.tabPosition(source.get());
      }),
    );
    return this;
  }

  /** The tab `id` is shown for the first time and has no pane yet: answer
   *  with `paneContent(id, widget)`. Asked once per tab; the pane is kept
   *  while the tab is hidden or moves, even to another window. */
  onPaneNeeded(handler: (id: string) => void): this {
    this.#onPaneNeeded.set(handler);
    uncaptured(() => {
      this.#render();
    });
    return this;
  }

  /** The pane of the tab `id` (the answer to `onPaneNeeded`), replacing any
   *  it had. The layout keeps it while the tab is hidden or moves. */
  paneContent(id: string, widget: Widget): this {
    // A late answer (a worker VM's) for a tab that has since closed or moved
    // to another layout has no pane to fill.
    const listed = untrack(() => this.#tabs.get()).some((tab) => tab.id === id);
    if (!listed || this.#released.has(id)) {
      if (widget.lifecycle !== "disposed") widget.dispose();
      return this;
    }
    const entry = this.#paneEntry(id);
    if (entry.content && entry.content !== widget && entry.content.lifecycle !== "disposed")
      entry.content.dispose();
    entry.content = widget.absolute().inset(0);
    entry.host.child(entry.content);
    return this;
  }

  /** Shown in the pane area while there are no tabs.
   *
   * @wren-slot widget empty Empty State
   */
  emptyState(widget: Widget): this {
    this.#empty?.dispose();
    this.#empty = widget.absolute().inset(0);
    this.#render();
    return this;
  }

  /** A widget pinned at the end of the focused group's strip (Terminal's "+"). */
  trailing(widget?: Widget): this {
    if (this.#trailing && this.#trailing !== widget) {
      for (const entry of this.#groups.values()) entry.frame.trailing(null);
      this.#trailing.dispose();
    }
    this.#trailing = widget ?? null;
    this.#render();
    return this;
  }

  /** A close REQUEST — the layout never removes a tab itself.
   *
   *  @wren-design */
  onClose(handler: (id: string) => void): this {
    this.#onClose.set(handler);
    return this;
  }

  /** The last tab left the layout.
   *
   *  @wren-design */
  onEmpty(handler: () => void): this {
    this.#onEmpty.set(handler);
    return this;
  }

  /** The user activated a tab (press, drag, menu, command) — fired after its
   *  pane is shown, the moment it can measure and focus itself.
   *
   *  @wren-design */
  onActivate(handler: (id: string) => void): this {
    this.#onActivate.add(handler);
    return this;
  }

  /** A tab from another window's layout (same key) was dropped here. */
  onAdopt(handler: (request: DocumentAdoptRequest) => void): this {
    this.#onAdopt.set(handler);
    return this;
  }

  /**
   * A tab is torn off into a window of its own (dropped outside every
   * window, Move to New Window, or a stored window reopening): open a
   * window whose DocumentLayout has this one's key and move the tab's record
   * into it — list it there, then drop it here — and its live pane follows,
   * even before that window has shown. Without a handler there is no
   * tear-off and no Move to New Window.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Text, Window
   * import "gui/tools" for DocumentLayout
   * var docs = [{"id": "a", "title": "Notes"}, {"id": "b", "title": "Todo"}]
   * var makeLayout = Fn.new {
   *   var layout = DocumentLayout.new({"key": "notes"})
   *   layout.onPaneNeeded {|e| layout.paneContent(e.id, Text.new(e.id)) }
   *   return layout
   * }
   * var main = makeLayout.call()
   * main.tabs(docs)
   * main.onTearOff {|e|
   *   // A window of the program's own, with a layout of the same key. List
   *   // the tab there first, then drop it here: its live pane moves over.
   *   var other = makeLayout.call()
   *   other.tabs(docs.where {|d| d["id"] == e.tab }.toList)
   *   main.tabs(docs.where {|d| d["id"] != e.tab }.toList)
   *   Window.new().title("Notes").children([other.grow()]).show()
   * }
   * ```
   *
   * @wren-design
   */
  onTearOff(handler: (request: DocumentTearOffRequest) => void): this {
    this.#onTearOff.set(handler);
    return this;
  }

  /**
   * A tab's right-click menu is opening: add the program's rows to the
   * request's `menu` (after the layout's own Split, Move and Close).
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Menu
   * import "gui/tools" for DocumentLayout
   * var layout = DocumentLayout.new()
   * layout.tabs([{"id": "a", "title": "One"}])
   * layout.onTabMenu {|e| e.menu.add(Menu.new("Rename %(e.tab)…")) }
   * System.print(layout.tabMenu("a").items()[-1].text) //> Rename a…
   * ```
   */
  onTabMenu(handler: (request: DocumentTabMenuRequest) => void): this {
    this.#onTabMenu.set(handler);
    return this;
  }

  // ── Reads + commands ──────────────────────────────────────────────────────

  /** Where every tab sits now: the groups and the focused one. */
  value(): DocumentLayoutValue {
    return untrack(() => this.#value.get());
  }

  /** The groups, depth-first, as menus and commands name them. Read inside
   *  a computed or effect, it follows the arrangement. */
  groups(): readonly DocumentLayoutGroup[] {
    return this.#groupList.get();
  }

  /** The focused group's tabs, in strip order (Ctrl+Tab cycles these). */
  focusedTabs(): readonly string[] {
    return focusedGroup(this.value()).tabs;
  }

  /** Every tab the stored arrangement holds (this window's, then its editor
   *  windows'); empty when nothing is stored. What is stored is read where
   *  the layout is shown, so ask once it is in its window. The app reopens
   *  the ones that still exist, then calls `restore()`. */
  restoredTabs(): readonly string[] {
    return this.#stored ? storedTabs(this.#stored) : [];
  }

  /** Place the reopened tabs as stored, and reopen the stored editor windows
   *  once mounted (an `onTearOff` request each). Resolves when every one of
   *  their tabs has left this layout for its window, or after ten seconds; a
   *  tab no window took by then lands in this grid. */
  restore(): Promise<void> {
    const stored = this.#stored;
    if (!stored) return Promise.resolve();
    const present = untrack(() => this.#tabs.get()).map((tab) => tab.id);
    const tearOff = this.#onTearOff.get();
    const windows = tearOff ? stored.windows : [];
    for (const win of windows) for (const tab of tabsIn(win.value)) this.#held.add(tab);
    this.#restoring = true;
    this.#apply(() =>
      reconcile(
        stored.main,
        present.filter((id) => !this.#held.has(id)),
      ),
    );
    return new Promise((resolve) => {
      // Once: when the windows have opened, or when the layout goes first
      // (then nothing is synced or built on it, and nothing waits forever).
      let settled = false;
      let gone = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        this.#restoring = false;
        this.#restoreTaken = null;
        this.#held.clear();
        if (!gone && this.lifecycle !== "disposed") {
          this.#syncTabs(untrack(() => this.#tabs.get()));
          this.#queueWrite();
        }
        resolve();
      };
      this.own(() => {
        gone = true;
        finish();
      });
      if (!windows.length) {
        finish();
        return;
      }
      this.afterMount(() => {
        const owner = this.#ownerWindow();
        const now = new Set(untrack(() => this.#tabs.get()).map((tab) => tab.id));
        // Only tabs that are here and have a window to go to wait for one.
        for (const id of this.#held) if (!now.has(id)) this.#held.delete(id);
        const requests: DocumentTearOffRequest[] = [];
        for (const win of windows) {
          const tabs = tabsIn(win.value).filter((id) => now.has(id));
          if (!owner || !tearOff || !tabs.length) {
            for (const id of tabs) this.#held.delete(id);
            continue;
          }
          requests.push({
            owner,
            tab: requiredItem(tabs, 0),
            rect: fitWindowRect(win.rect, workArea()),
            restore: { value: win.value, tabs },
          });
        }
        // Settled when every held tab has left for its window, or at the
        // deadline (a window that never took its tabs leaves them here).
        this.#restoreTaken = () => {
          if (this.#held.size === 0) finish();
        };
        const cancel = this.environment?.services.scheduler.delay(RESTORE_WAIT_MS, finish);
        if (cancel) this.own(cancel);
        for (const request of requests)
          requiredValue(tearOff, "Document restore tear-off callback is unavailable")(request);
        this.#restoreTaken();
      });
    });
  }

  /** Place this layout's tabs as `value` arranges them (a restored window). */
  arrange(value: DocumentLayoutValue): this {
    const ids = untrack(() => this.#tabs.get()).map((tab) => tab.id);
    return this.#apply(() => reconcile(normalize(value), ids));
  }

  /** A press landed anywhere in the layout — a strip, a pane, a divider —
   *  even one a pane consumes (capture phase). An app whose panels follow
   *  "the window you are working in" listens here. */
  onPress(handler: () => void): this {
    this.onPointerEvent((event) => {
      if (event.phase === "down") handler();
    }, "capture");
    return this;
  }

  /** Say where a tab the app is about to add should land: right after
   *  `after`, in `after`'s group (else at the end of the focused group), and
   *  — with `background` — without taking that group's active tab. Used once,
   *  when the tab first appears; a tab added without one joins the focused
   *  group and becomes active. */
  placeNext(id: string, options: DocumentPlacement = {}): this {
    this.#placements.set(id, {
      after: options.after ?? null,
      background: options.background ?? false,
    });
    return this;
  }

  /** Open a new window (through the window host) and move the tab into it. */
  moveTabToNewWindow(id: string): this {
    const owner = this.#ownerWindow();
    const tearOff = this.#onTearOff.get();
    if (!tearOff || !owner || !tabsIn(this.value()).includes(id)) return this;
    const bounds = this.lifecycle === "mounted" ? this.measure() : null;
    tearOff({
      owner,
      tab: id,
      rect: fitWindowRect(
        {
          x: (bounds?.left ?? 80) + 40,
          y: (bounds?.top ?? 80) + 40,
          width: Math.max(320, Math.round(bounds?.width ?? 640)),
          height: Math.max(240, Math.round(bounds?.height ?? 440)),
        },
        workArea(),
      ),
    });
    return this;
  }

  /** The live pane for a tab id, once built. */
  paneFor(id: string): Widget | null {
    return this.#panes.get(id)?.content ?? null;
  }

  /** Move a tab into a new group on `side` of its own. */
  splitTab(id: string, side: DocSide): this {
    return this.#applyUser(id, (value) => splitTab(value, id, side));
  }

  /** Move a tab to the end of the group `group` (an id from `groups`). */
  moveTabToGroup(id: string, group: string): this {
    return this.#applyUser(id, (value) => moveTab(value, id, { kind: "join", group }));
  }

  /** Move a tab into the group beside its own (a new one when there is none). */
  moveTabToNeighbour(id: string, direction: DocDirection): this {
    const value = this.value();
    const group = groupsIn(value.root).find((candidate) => candidate.tabs.includes(id));
    if (!group) return this;
    const near = neighbourGroup(value, group.id, direction);
    if (near) return this.moveTabToGroup(id, near.id);
    const side: DocSide =
      direction === "left"
        ? "left"
        : direction === "right"
          ? "right"
          : direction === "up"
            ? "top"
            : "bottom";
    return this.splitTab(id, side);
  }

  /** Give the focus to the group beside the focused one. */
  focusGroup(direction: DocDirection): this {
    const value = this.value();
    const near = neighbourGroup(value, value.focusedGroup, direction);
    if (!near) return this;
    this.#apply((current) => focusGroup(current, near.id));
    if (near.active) this.#fireActivate(near.active);
    return this;
  }

  // ── Value plumbing ────────────────────────────────────────────────────────

  #apply(change: (value: DocumentLayoutValue) => DocumentLayoutValue): this {
    const before = this.value();
    const next = change(before);
    if (next === before) return this;
    this.#value.set(next);
    this.#render();
    this.#writeActive();
    return this;
  }

  /** A user operation that leaves `tab` active: apply, then tell the app. */
  #applyUser(tab: string, change: (value: DocumentLayoutValue) => DocumentLayoutValue): this {
    const before = this.value();
    this.#apply(change);
    if (this.value() !== before) this.#fireActivate(tab);
    return this;
  }

  #fireActivate(id: string): void {
    for (const handler of this.#onActivate.values()) handler(id);
  }

  #syncTabs(tabs: readonly T[]): void {
    const ids = new Set(tabs.map((tab) => tab.id));
    dbg("sync", this.#options.key ?? "-", this.#ownerFrameId(), [...ids].join(","));
    if (this.#drag && !ids.has(this.#drag.tab)) {
      dbg("cancel", "tab left");
      this.#endDrag();
    }
    const peer = this.#peer;
    for (const [id, entry] of this.#panes) {
      if (ids.has(id)) continue;
      this.#panes.delete(id);
      this.#asked.delete(id);
      // With a key the tab may be moving to another window: park its pane for
      // a microtask, where the layout it arrives in can claim it alive.
      if (peer) {
        const environment = this.environment;
        const taker = environment ? DocumentLayout.#openingTaker(environment, peer.key, id) : null;
        if (taker) {
          entry.host.parent?.remove(entry.host);
          if (taker.#takePane(id, entry)) continue;
        }
        this.#stashPane(entry);
        this.#coordinator().park(peer.key, id, entry);
      } else this.#disposePane(entry);
    }
    for (const id of this.#released) if (!ids.has(id)) this.#released.delete(id);
    const before = this.value();
    let next = before;
    // Not mounted, a keyed layout claims nothing: it is in no environment
    // yet, so it has no coordinator to claim through. It claims when it
    // mounts, or takes a pane a layout of the environment its window is
    // opening in hands it (`#openingTaker`).
    if (peer && this.lifecycle === "mounted") {
      const present = new Set(tabsIn(before));
      for (const tab of tabs) {
        if (present.has(tab.id) || this.#panes.has(tab.id)) continue;
        const handoff = this.#coordinator().claim(peer.key, tab.id, peer);
        if (handoff) this.#panes.set(tab.id, { ...handoff });
        const target = this.#coordinator().takeArrival(peer.key, tab.id, peer);
        if (target && findGroup(next, target.group)) next = insertTab(next, tab.id, target);
      }
    }
    for (const tab of tabs) {
      const hint = this.#placements.get(tab.id);
      if (!hint) continue;
      this.#placements.delete(tab.id);
      if (this.#held.has(tab.id) || tabsIn(next).includes(tab.id)) continue;
      const group = (hint.after && groupOf(next, hint.after)) || focusedGroup(next);
      const at = hint.after ? group.tabs.indexOf(hint.after) : -1;
      const keep = { focused: next.focusedGroup, active: group.active };
      next = insertTab(next, tab.id, {
        kind: "strip",
        group: group.id,
        index: at >= 0 ? at + 1 : group.tabs.length,
      });
      if (hint.background && keep.active) {
        next = activateTab(next, keep.active);
        next = focusGroup(next, keep.focused);
      }
    }
    next = reconcile(
      next,
      tabs.map((tab) => tab.id).filter((id) => !this.#held.has(id)),
    );
    if (next !== before) this.#value.set(next);
    if (this.#restoreTaken) {
      for (const id of this.#held) if (!ids.has(id)) this.#held.delete(id);
      this.#restoreTaken();
    }
    // Records may change while ids do not (a rename): frames re-read them.
    this.#render();
    this.#writeActive();
    const has = tabs.length > 0;
    // One microtask later: the last tab may be moving to another window, and
    // an app that closes this window on empty must not take the pane in
    // flight with it (the layout it lands in claims it this turn).
    if (this.#hadTabs && !has)
      void Promise.resolve().then(() => {
        if (this.lifecycle !== "disposed" && !untrack(() => this.#tabs.get()).length)
          this.#onEmpty.get()?.();
      });
    this.#hadTabs = has;
  }

  #fromApp(id: string | null): void {
    const value = this.value();
    if (id !== null && tabsIn(value).includes(id))
      this.#apply((current) => activateTab(current, id));
    else this.#writeActive();
  }

  /** Make the app's active signal name the focused group's active tab. */
  #writeActive(): void {
    const active = this.#active;
    if (!active) return;
    const want = focusedGroup(this.value()).active;
    if (untrack(() => active.get()) !== want) active.set(want);
  }

  /** Hold a pane whose tab is leaving, out of its group frame (which may be
   *  disposed this turn), at exactly the size it had: a pane that is laid out
   *  at another size while it waits — a terminal fitting to the stash —
   *  keeps that size after it lands in another window. */
  #stashPane(entry: PaneEntry): void {
    let width = 0;
    let height = 0;
    try {
      if (entry.host.lifecycle === "mounted") ({ width, height } = entry.host.measure());
    } catch {
      // Not laid out: no size to keep.
    }
    const holder = new Box().absolute().left(0).top(0).w(width).h(height);
    this.#stash.child(holder);
    holder.child(entry.host);
    // After the coordinator has either handed the pane on or disposed it.
    void Promise.resolve().then(() => {
      if (holder.lifecycle !== "disposed") holder.dispose();
    });
  }

  #disposePane(entry: PaneEntry): void {
    if (entry.content && entry.content.lifecycle !== "disposed") entry.content.dispose();
    entry.dispose?.();
    if (entry.host.lifecycle !== "disposed") entry.host.dispose();
  }

  // ── Rendering ─────────────────────────────────────────────────────────────

  #render(): void {
    const value = this.value();
    const groups = groupsIn(value.root);
    const records = new Map(untrack(() => this.#tabs.get()).map((tab) => [tab.id, tab]));
    const single = groups.length === 1;
    // Two phases, as DockLayout renders: the DOM renderer only moves a widget
    // with its state intact (scroll, caret, a canvas) when both ends are
    // already live, so new shells attach empty and retained widgets move in
    // after a flush.
    const moves: (() => void)[] = [];
    const fresh = new Set<Widget>();

    for (const [index, group] of groups.entries()) {
      let entry = this.#groups.get(group.id);
      if (!entry) {
        entry = this.#buildGroup(group.id);
        this.#groups.set(group.id, entry);
        fresh.add(entry.frame);
      }
      entry.tabs.set(
        group.tabs.flatMap((id) =>
          records.has(id)
            ? [requiredValue(records.get(id), "document-layout.ts: expected records.get(id)")]
            : [],
        ),
      );
      entry.active.set(group.active);
      entry.strong.set(single || group.id === value.focusedGroup);
      entry.label.set(`Group ${String(index + 1)}`);
    }

    const previous = this.#splitShells;
    const next = new Map<DocTree, SplitShell<DocGroup>>();
    const claimed = new Set<SplitShell<DocGroup>>();
    const rootWidget = this.#build(value.root, previous, next, claimed, moves, fresh);
    if (rootWidget.parent !== this.#shellHost) {
      if (fresh.has(rootWidget)) this.#shellHost.child(rootWidget);
      else moves.push(() => this.#shellHost.child(rootWidget));
    }

    // Each tab's host goes to its group's body. A host never parented yet has
    // no state to lose and attaches now; a retained one moves after the flush.
    for (const group of groups) {
      const body = requiredValue(
        this.#groups.get(group.id),
        "document-layout.ts: expected this.#groups.get(group.id)",
      ).frame.body;
      for (const id of group.tabs) {
        if (this.#released.has(id)) continue;
        const entry = this.#paneEntry(id);
        if (entry.host.parent === body) continue;
        if (!entry.host.parent) body.child(entry.host);
        else moves.push(() => body.child(entry.host));
      }
    }
    if (moves.length && this.lifecycle === "mounted") this.flush();
    for (const move of moves) move();

    for (const group of groups) {
      for (const id of group.tabs) {
        const entry = this.#panes.get(id);
        if (!entry) continue;
        const showing = id === group.active;
        if (showing) this.#ensureContent(entry, records.get(id));
        entry.host.hidden(!showing);
      }
    }

    // The trailing widget and the empty state live in the focused group's
    // frame. Re-home them BEFORE disposing frames the arrangement dropped: the
    // group being collapsed is usually the one that had them.
    const focused = this.#groups.get(value.focusedGroup)?.frame;
    if (this.#trailing && focused && !focused.contains(this.#trailing)) {
      for (const entry of this.#groups.values()) entry.frame.trailing(null);
      focused.trailing(this.#trailing);
    }
    if (this.#empty) {
      const empty = !tabsIn(value).length;
      const home = focused?.body;
      if (home && this.#empty.parent !== home) home.child(this.#empty);
      this.#empty.hidden(!empty);
    }

    // Shells and frames the new arrangement no longer uses.
    for (const shell of previous.values()) if (!claimed.has(shell)) shell.widget.dispose();
    this.#splitShells = next;
    const live = new Set(groups.map((group) => group.id));
    for (const [id, entry] of this.#groups) {
      if (live.has(id)) continue;
      this.#groups.delete(id);
      entry.frame.trailing(null);
      entry.frame.dispose();
    }
  }

  #build(
    node: DocTree,
    previous: Map<DocTree, SplitShell<DocGroup>>,
    next: Map<DocTree, SplitShell<DocGroup>>,
    claimed: Set<SplitShell<DocGroup>>,
    moves: (() => void)[],
    fresh: Set<Widget>,
  ): Widget {
    if (!isSplit(node))
      return requiredValue(
        this.#groups.get(node.id),
        "document-layout.ts: expected this.#groups.get(node.id)",
      ).frame;
    const children = node.children.map((child) =>
      this.#build(child, previous, next, claimed, moves, fresh),
    );
    let shell: SplitShell<DocGroup> | undefined;
    const cached = previous.get(node);
    if (cached && !claimed.has(cached) && adoptSplitShell(cached, node, children, DOC_SIZE_POLICY))
      shell = cached;
    if (!shell) {
      for (const candidate of previous.values()) {
        if (claimed.has(candidate)) continue;
        if (!adoptSplitShell(candidate, node, children, DOC_SIZE_POLICY)) continue;
        shell = candidate;
        break;
      }
    }
    if (!shell) {
      shell = createSplitShell(node, this.#splitShell, (slot, index) => {
        const child = requiredItem(children, index);
        if (fresh.has(child)) slot.child(child);
        else moves.push(() => slot.child(child));
      });
      fresh.add(shell.widget);
    }
    claimed.add(shell);
    next.set(node, shell);
    return shell.widget;
  }

  #buildGroup(id: string): GroupEntry<T> {
    const tabs = signal<readonly T[]>([]);
    const active = signal<string | null>(null);
    const strong = signal(true);
    const label = signal("Group 1");
    const frame = new DocumentGroupFrame<T>(id)
      .bindTabs(tabs)
      .bindActive(active)
      .bindStrong(strong)
      .bindLabel(label)
      .bindTabPosition(this.#tabPosition)
      .onActivate((tab) => this.#applyUser(tab, (value) => activateTab(value, tab)))
      .onClose((tab) => this.#onClose.get()?.(tab))
      .onGrip((sample) => {
        this.#onGrip(sample);
      })
      .onTabMenu((tab, x, y) => {
        this.#openTabMenu(tab, x, y);
      })
      .onFocusRequest(() => this.#apply((value) => focusGroup(value, id)));
    return { frame, tabs, active, strong, label };
  }

  #paneEntry(id: string): PaneEntry {
    let entry = this.#panes.get(id);
    if (!entry) {
      entry = {
        host: widgetKernel(new Box().absolute().inset(0)).semantics({ role: "tabpanel" }),
        content: null,
        dispose: null,
      };
      this.#panes.set(id, entry);
    }
    return entry;
  }

  #ensureContent(entry: PaneEntry, tab: T | undefined): void {
    if (entry.content || !tab) return;
    // A keyed layout builds once it is mounted: until then another layout
    // of its environment may still hand it the tab's live pane.
    if (this.#peer && this.lifecycle !== "mounted") return;
    const ask = this.#onPaneNeeded.get();
    if (!ask || this.#asked.has(tab.id)) return;
    this.#asked.add(tab.id);
    // What the handler builds belongs to the pane, not to this render: it
    // is kept for the tab's life, so it gets a reactive scope of its own.
    untrack(() => {
      root((dispose) => {
        entry.dispose = dispose;
        ask(tab.id);
      });
    });
  }

  #minExtent(node: DocTree, axis: "x" | "y"): number {
    if (!isSplit(node)) return DOC_SIZE_POLICY.minPx;
    const parts = node.children.map((child) => this.#minExtent(child, axis));
    return node.axis === axis ? parts.reduce((sum, part) => sum + part, 0) : Math.max(...parts);
  }

  #pathOf(target: DocTree): SplitPath | null {
    return findPath<DocGroup>(this.value().root, (node) => node === target);
  }

  // ── Tab menu ──────────────────────────────────────────────────────────────

  #openTabMenu(tab: string, x: number, y: number): void {
    if (!this.environment) return;
    openContextMenu(x, y, this.tabMenu(tab), this.environment);
  }

  /** A tab's right-click menu. */
  tabMenu(tab: string): Menu {
    const menu = new Menu();
    const value = this.value();
    const own = groupsIn(value.root).find((group) => group.tabs.includes(tab));
    if (!own) return menu;
    const record = untrack(() => this.#tabs.get()).find((candidate) => candidate.id === tab);
    const others = own.tabs.filter((id) => id !== tab);
    const groups = untrack(() => this.groups());
    if (record?.closable !== false)
      menu.add(new Menu("Close").icon("close").onClick(() => this.#onClose.get()?.(tab)));
    menu.add(
      new Menu("Close Others").enabled(others.length > 0).onClick(() => {
        for (const id of others) this.#onClose.get()?.(id);
      }),
    );
    menu.add(new Menu().separator());
    menu.add(
      new Menu("Split Right")
        .enabled(own.tabs.length > 1)
        .onClick(() => this.splitTab(tab, "right")),
    );
    menu.add(
      new Menu("Split Down")
        .enabled(own.tabs.length > 1)
        .onClick(() => this.splitTab(tab, "bottom")),
    );
    const move = new Menu("Move to Group").enabled(groups.length > 1);
    for (const group of groups)
      if (group.id !== own.id)
        move.add(new Menu(group.label).onClick(() => this.moveTabToGroup(tab, group.id)));
    menu.add(move);
    if (this.#onTearOff.get() && this.#ownerWindow())
      menu.add(new Menu("Move to New Window").onClick(() => this.moveTabToNewWindow(tab)));
    const onTabMenu = this.#onTabMenu.get();
    if (onTabMenu) {
      menu.add(new Menu().separator());
      onTabMenu({ tab, menu });
    }
    return menu;
  }

  // ── Drag ──────────────────────────────────────────────────────────────────

  #onGrip(sample: DocumentGroupGrip): void {
    if (sample.phase === "down") {
      this.#endDrag();
      this.#drag = {
        tab: sample.tab,
        pointerId: sample.pointerId,
        startX: sample.x,
        startY: sample.y,
        phase: "armed",
        rects: [],
        peerRects: new Map(),
        target: null,
        targetPeer: null,
        tearOff: false,
        groupSize: { width: 640, height: 440 },
        ownBounds: null,
        releaseEscape: null,
      };
      dbg("arm", sample.tab);
      return;
    }
    const drag = this.#drag;
    if (!drag || drag.pointerId !== sample.pointerId) return;
    if (sample.phase === "cancel") {
      dbg("cancel", "pointer");
      this.#endDrag();
      return;
    }
    if (drag.phase === "armed" && sample.phase === "move") {
      if (Math.hypot(sample.x - drag.startX, sample.y - drag.startY) >= DRAG_THRESHOLD)
        this.#lift(drag);
    }
    if (drag.phase === "dragging") this.#track(drag, sample.x, sample.y);
    if (sample.phase === "up") {
      const dragging = drag.phase === "dragging";
      const target = dragging ? drag.target : null;
      const targetPeer = drag.targetPeer;
      const tearOff = dragging && drag.tearOff;
      const tab = drag.tab;
      const size = drag.groupSize;
      this.#endDrag();
      if (target && targetPeer && targetPeer !== this.#peer) {
        dbg("drop", "window", JSON.stringify(target));
        this.#dropOnPeer(tab, targetPeer, target);
      } else if (target) {
        dbg("drop", JSON.stringify(target));
        this.#applyUser(tab, (value) => moveTab(value, tab, target));
      } else if (tearOff) {
        dbg("drop", "tear-off");
        const owner = this.#ownerWindow();
        const tearOff = this.#onTearOff.get();
        if (owner && tearOff)
          tearOff({
            owner,
            tab,
            rect: fitWindowRect(
              {
                x: Math.round(sample.x - 30),
                y: Math.round(sample.y - 10),
                width: Math.max(320, Math.round(size.width)),
                height: Math.max(240, Math.round(size.height)),
              },
              workArea(),
            ),
          });
      }
    }
  }

  #measure(): DocGroupRects[] {
    return groupsIn(this.value().root).flatMap((group) => {
      const frame = this.#groups.get(group.id)?.frame;
      if (!frame) return [];
      return [
        {
          group: group.id,
          strip: frame.stripRect(),
          pane: frame.paneRect(),
          tabs: frame.tabRects(),
          stripAxis: frame.stripAxis(),
        },
      ];
    });
  }

  #lift(drag: DragState): void {
    drag.phase = "dragging";
    drag.rects = this.#measure();
    const own = drag.rects.find((entry) => entry.tabs.some((tab) => tab.id === drag.tab));
    if (own && own.pane.width > 0 && own.pane.height > 0)
      drag.groupSize =
        own.stripAxis === "y"
          ? { width: own.pane.width + own.strip.width, height: own.pane.height }
          : { width: own.pane.width, height: own.pane.height + own.strip.height };
    const peer = this.#peer;
    if (peer) {
      drag.ownBounds = toDocRect(this.measure());
      for (const other of this.#coordinator().peers(peer.key))
        drag.peerRects.set(other, other === peer ? drag.rects : other.measure());
    }
    dbg("lift", drag.tab, drag.rects.length, "groups", drag.peerRects.size, "layouts");
    this.#openOverlay(drag.tab);
    if (this.environment) {
      drag.releaseEscape = this.environment.services.keyboard.push(
        "doc-layout-drag",
        (event) => {
          if (event.kind !== "down" || event.key !== "Escape") return;
          if (this.#drag === drag) {
            dbg("cancel", "escape");
            drag.phase = "cancelled";
            drag.target = null;
            this.#closeOverlay();
          }
          return true;
        },
        { tier: "transient" },
      );
    }
  }

  /** What a release at (x, y) would do: a region of this layout, a region of
   *  another window's layout with the same key, a tear-off, or nothing. Inside
   *  this window but outside this layout (a dock panel beside it) is nothing:
   *  document tabs never leave their layout within a window. */
  #track(drag: DragState, x: number, y: number): void {
    const self = this.#peer;
    const front = frontmostWindowAt(x, y);
    const ownFrame = this.#ownerFrameId();
    const ownBounds = drag.ownBounds;
    const hit = self ? this.#coordinator().peerAt(self.key, x, y) : null;
    let target: DocDropTarget | null = null;
    let targetPeer: LayoutPeer | null = null;
    let rects = drag.rects;
    let tearOff = false;
    if (!self) {
      // A layout without a key keeps its tabs to itself.
      const region = regionAt(drag.rects, x, y);
      target = region ? effectiveTarget(this.value(), drag.tab, region) : null;
    } else if (hit && hit !== self) {
      rects = drag.peerRects.get(hit) ?? hit.measure();
      target = regionAt(rects, x, y);
      targetPeer = target ? hit : null;
    } else if (ownBounds && inside(ownBounds, x, y) && (front === null || front === ownFrame)) {
      const region = regionAt(drag.rects, x, y);
      target = region ? effectiveTarget(this.value(), drag.tab, region) : null;
      targetPeer = target ? self : null;
    } else if (this.#onTearOff.get() && this.#ownerWindow() && front !== ownFrame) {
      tearOff = true;
    }
    const key = JSON.stringify([target, tearOff, targetPeer === self]);
    if (key !== JSON.stringify([drag.target, drag.tearOff, drag.targetPeer === self]))
      dbg("target", key);
    drag.target = target;
    drag.targetPeer = targetPeer;
    drag.tearOff = tearOff;
    const overlay = this.#overlay;
    if (!overlay) return;
    const area = target ? previewRect(rects, target) : null;
    if (area) overlay.tint.left(area.left).top(area.top).w(area.width).h(area.height).hidden(false);
    else overlay.tint.hidden();
    if (tearOff) {
      // A window outline at the dragged group's size, where the new window opens.
      overlay.ghost.hidden();
      overlay.outline
        .left(x - 30)
        .top(y - 10)
        .w(drag.groupSize.width)
        .h(drag.groupSize.height)
        .hidden(false);
    } else {
      overlay.outline.hidden();
      overlay.ghost
        .left(x + 12)
        .top(y + 12)
        .hidden(false);
    }
  }

  /** Ask `peer`'s app to take the tab; if it does, the pane follows and the
   *  tab lands at `target` there. A refusal leaves everything in place. */
  #dropOnPeer(tab: string, peer: LayoutPeer, target: DocDropTarget): void {
    const self = this.#peer;
    if (!self) return;
    const coordinator = this.#coordinator();
    coordinator.expectArrival(self.key, tab, peer, target);
    peer.adopt(tab, self);
    // Anything the arrival did not use (the app refused) must not linger.
    coordinator.takeArrival(self.key, tab, peer);
  }

  // ── Across windows ────────────────────────────────────────────────────────

  // ── Persistence ─────────────────────────────────────────────────────────

  #storageKey(): string | null {
    return this.#options.persistKey ? `yore-doc-layout.${this.#options.persistKey}` : null;
  }

  #valueChanged(): void {
    if (this.#peer && this.lifecycle === "mounted") this.#coordinator().changed(this.#peer.key);
    this.#queueWrite();
  }

  #queueWrite(): void {
    if (!this.#options.persistKey || this.#writeQueued) return;
    this.#writeQueued = true;
    void Promise.resolve().then(() => {
      this.#writeQueued = false;
      this.#write();
    });
  }

  #write(): void {
    const key = this.#storageKey();
    if (!key || this.lifecycle !== "mounted" || this.#restoring) return;
    const store = widgetStateIn(this.hostServices, "DocumentLayout");
    if (!store) return;
    const windows: StoredDocumentWindow[] = [];
    const peer = this.#peer;
    for (const other of peer ? this.#coordinator().peers(peer.key) : []) {
      if (other === peer) continue;
      const value = other.arrangement();
      const win = other.window();
      if (!tabsIn(value).length || !win || win.lifecycle !== "mounted") continue;
      try {
        // A maximized or snapped window is remembered at the frame it
        // returns to, so it does not reopen covering the desktop.
        const frame = normalFrameOf(String(windowSystem(win).frameId())) ?? win.frame();
        windows.push({
          rect: { x: frame.left, y: frame.top, width: frame.width, height: frame.height },
          value,
        });
      } catch {
        // A frame the renderer cannot read is not stored this time.
      }
    }
    store.write(key, serializeStoredLayout({ version: 1, main: this.value(), windows }));
  }

  #coordinator(): DocumentDragCoordinator {
    return documentDrag(this.environment ?? null);
  }

  #ownerWindow(): Window | null {
    for (let node = this.parent; node; node = node.parent) {
      if (node instanceof Window) return node;
    }
    return null;
  }

  #ownerFrameId(): string | null {
    const win = this.#ownerWindow();
    return win ? String(windowSystem(win).frameId()) : null;
  }

  #makePeer(key: string): LayoutPeer {
    return {
      key,
      window: () => this.#ownerWindow(),
      frameId: () => this.#ownerFrameId(),
      measure: () => this.#measure(),
      bounds: () => toDocRect(this.measure()),
      holds: (tab) =>
        this.#panes.has(tab) && !this.#released.has(tab) && tabsIn(this.value()).includes(tab),
      release: (tab) => {
        const entry = this.#panes.get(tab);
        if (!entry) return null;
        this.#panes.delete(tab);
        this.#asked.delete(tab);
        this.#released.add(tab);
        return { host: entry.host, content: entry.content, dispose: entry.dispose };
      },
      adopt: (tab, from) => {
        this.#onAdopt.get()?.({ tab, from: from.window() });
        if (tabsIn(this.value()).includes(tab)) {
          this.#ownerWindow()?.activate();
          this.#fireActivate(tab);
        }
      },
      arrangement: () => this.value(),
    };
  }

  #endDrag(): void {
    const drag = this.#drag;
    if (!drag) return;
    this.#drag = null;
    drag.releaseEscape?.();
    this.#closeOverlay();
  }

  #openOverlay(tab: string): void {
    if (this.#overlay || !this.environment) return;
    const record = untrack(() => this.#tabs.get()).find((candidate) => candidate.id === tab);
    const tint = new Box()
      .absolute()
      .background(accentColor(0.22))
      .border(accentColor(0.7))
      .hidden();
    const ghost = new Box()
      .absolute()
      .padX(10)
      .padY(4)
      .background(buttonColor())
      .border(accentColor(0.7))
      .foreground(foregroundColor())
      .opacity(0.9)
      .hidden()
      .child(new Text().bindText(record ? readTabTitle(record) : { get: () => tab }).size(15));
    const outline = new Box()
      .absolute()
      .border(accentColor(0.9), 2, "dashed")
      .background(accentColor(0.08))
      .hidden();
    const surface = new Surface()
      .fixed()
      .inset(0)
      .noPointer()
      .z(Z_BANDS.dockGuide)
      .ariaHidden()
      .children([tint, outline, ghost]);
    surface.open(this.environment);
    this.#overlay = { surface, tint, ghost, outline };
  }

  #closeOverlay(): void {
    const overlay = this.#overlay;
    if (!overlay) return;
    this.#overlay = null;
    overlay.surface.close();
  }
}

function toDocRect(rect: { left: number; top: number; width: number; height: number }): DocRect {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function inside(rect: DocRect, x: number, y: number): boolean {
  return (
    x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height
  );
}
