// Retained DockLayout widget (Wrench roadmap I6; auto-hide and named modes,
// I11 D1; floating tool windows, I11 D2).

import { requiredValue } from "../invariant.ts";
import { requiredItem } from "../../../std/array.ts";
import { Command } from "../../commands.ts";
import { Menu, menuOpening, menuRows } from "../menu-tree.ts";
import { Style } from "../style.ts";
import { structuralLimit } from "./structural-input-limit-error.ts";
import { widgetStateIn, type WidgetStateStore } from "../host-services.ts";
import type { Rect } from "../../../platform/renderer/types.ts";
import { viewport } from "../../../platform/viewport.ts";
import { hasWindowStack } from "../../../platform/window-stack.ts";
import { dockDrag, type DockPanelRelease, type DockPeer } from "../dock-drag.ts";
import {
  DOCK_GUIDE_SIZE,
  DOCK_MIN_PX,
  DOCK_SIDES,
  DOCK_SIZE_POLICY,
  MAX_NAMED_LAYOUTS,
  activatePanel,
  autoHideExtent,
  autoHideSideOf,
  clampFloatRect,
  closePanel,
  dockFloating,
  dockPanel,
  dropRect,
  floatPanel,
  floatingOf,
  groupsIn,
  guidesAt,
  hitTest,
  isPanelOpen,
  isPanelVisible,
  moveFloating,
  nearestSide,
  nodeAt,
  parse,
  parseNamedLayouts,
  dockCenter,
  dockLayout,
  pathOfPanel,
  phoneActivePanel,
  phonePanels,
  pinPanel,
  reconcile,
  removePanel,
  reorderTab,
  resizeAutoHide,
  resizeSplit,
  serialize,
  serializeNamedLayouts,
  showPanel,
  unpinPanel,
  type DockFloatRect,
  type DockHitRects,
  type DockLayoutValue,
  type DockPath,
  type DockRect,
  type DockLeaf,
  type DockSide,
  type DockTabs,
  type DockTree,
  type DropTarget,
} from "../dock-layout-model.ts";
import { coarsePointer } from "../../../platform/mobile.ts";
import type { DockFloatHost } from "../dock-float-host.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import type { Dispose, WidgetNode } from "../../widget-kernel.ts";
import { openContextMenu, type MenuItem } from "../menu-engine.ts";
import { Z_BANDS } from "../floating-layer.ts";
import {
  computed,
  effect,
  root,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../../std/signal.ts";
import { createSplitDivider, type SplitDivider } from "../split-divider.ts";
import {
  adoptSplitShell,
  createSplitShell,
  type SplitShell as SplitShellOf,
  type SplitShellOptions,
} from "../split-shell.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { DockPanelFrame, type DockPanelGrip, dockPanelMenuButton } from "./dock-panel-frame.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { Surface } from "./surface.ts";
import { Button } from "./button.ts";
import { Window } from "./window.ts";
import { DesignSurface } from "./design-surface.ts";
import { SplitView, phoneLayoutAt } from "./split-view.ts";
import { wirePicks } from "./list-detail.ts";
import {
  type MotionFrame,
  Widget,
  widgetDesignMode,
  accentColor,
  buttonColor,
  foregroundColor,
  px,
  windowColor,
} from "./widget.ts";
import { windowSystem } from "./window.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { HandlerSlot, uncaptured } from "../listeners.ts";

function assertDockLayoutSize(value: DockLayoutValue): void {
  const pending: DockTree[] = [value.root];
  let nodes = 0;
  while (pending.length) {
    const node = requiredValue(pending.pop(), "dock-layout.ts: expected pending.pop()");
    structuralLimit("DockLayout tree", ++nodes, 128);
    if (node.kind === "split") {
      for (const child of node.children) pending.push(child);
    } else if (node.kind === "tabs") structuralLimit("DockLayout tabs", node.panels.length, 64);
  }
  structuralLimit("DockLayout hidden panels", value.hidden.length, 64);
  structuralLimit("DockLayout floating panels", value.floating.length, 64);
}

/** `localStorage["yore.dock.phoneDebug"]="1"` traces the phone layout: the
 *  lists wired to open the center, picks, and pane moves (`[dock-phone]`). */
const phoneDbg = (...values: unknown[]) => {
  flagLog("yore.dock.phoneDebug", "dock-phone", ...values);
};

/** One panel a DockLayout can show (`DockLayout.panel`). */
export interface DockPanelSpec {
  /** The panel's id, as the arrangement names it. */
  readonly id: string;
  /** The title on its header or tab. */
  readonly title: string;
  /** Bare icon name (no `px-` prefix) beside the title. */
  readonly icon?: string;
  /** What the panel shows. It is re-parented — never rebuilt — when the
   *  panel moves. Leave it out to build it only when the panel first shows:
   *  the layout asks with `onPanelNeeded`, answered by `panelContent`. */
  readonly content?: Widget;
  /** Whether the panel has a close button. Default true. */
  readonly closable?: boolean;
  /** The narrowest the panel's slot gets, in pixels. */
  readonly minWidth?: number;
  /** The shortest the panel's slot gets, in pixels. */
  readonly minHeight?: number;
  /** Trailing header buttons, shown while the panel is in front. The layout
   *  owns them. */
  readonly headerTools?: readonly Widget[];
  /** The panel's own menu: all its header's ⋯ menu holds (a panel without
   *  one gets no ⋯), and the head of its right-click menu, above the
   *  standard Float / Auto Hide / Close. Live: bind its items' state, or fill
   *  it from its `onOpen`. */
  readonly menu?: Menu;
}

/** Header and size settings for a panel already declared by the designer. */
export interface DockPanelConfig {
  readonly id: string;
  readonly title: string;
  readonly icon?: string;
  readonly closable?: boolean;
  readonly minWidth?: number;
  readonly minHeight?: number;
}

/** A panel dropped onto this layout from another DockLayout sharing its drag key. */
export interface DockPanelAdoptRequest {
  /** The adopted panel's id. */
  readonly panel: string;
  /** The window the panel was dragged from, or null. */
  readonly from: Window | null;
  /** True when this layout took over the source's live panel (it was not
   *  previously declared here); false when this layout already declared the
   *  panel and docked its own copy while the source closed its copy. */
  readonly transferred: boolean;
}

/** What a DockLayout starts from. */
export interface DockLayoutOptions {
  /** Shared cross-window drag key: dock layouts with the same key accept each
   *  other's panels across windows. Defaults to `persistKey` when set; omit
   *  both to keep drags inside this layout. */
  readonly key?: string;
  /** Persist the arrangement under `yore-dock.<persistKey>` (the default
   *  mode), `yore-dock.<persistKey>#<mode>` (each named mode), and
   *  `yore-dock.<persistKey>:layouts` (user-saved named layouts). */
  readonly persistKey?: string;
  /** The arrangement it starts with and `reset` returns to. Default: the
   *  center alone. */
  readonly defaultLayout?: DockLayoutValue;
  /** Named modes beyond the default one ("run" beside an IDE's design
   *  layout), each with its own default arrangement. A mode keeps its own
   *  arrangement, visibility, and slide-out sizes; `setMode` swaps between
   *  them, moving the live panel content rather than rebuilding it. */
  readonly modes?: Readonly<Record<string, DockLayoutValue>>;
}

/** The mode a DockLayout starts in; `defaultLayout` is its default. */
export const DOCK_DEFAULT_MODE = "default";

interface PanelEntry {
  spec: DockPanelSpec;
  /** The permanent host the content lives in; this is what moves. */
  readonly host: Box;
  tools: readonly Widget[] | null;
  built: boolean;
  /** A panel without `content`: `onPanelNeeded` has been asked (or is about
   *  to be), and `panelContent` has not answered yet. */
  asked: boolean;
  /** Reactive scope owned by lazy content built in `onPanelNeeded`; travels
   *  with the entry if it transfers to another DockLayout. */
  disposeScope: Dispose | null;
}

type SplitShell = SplitShellOf<DockLeaf>;

interface TabsShell {
  readonly kind: "tabs";
  node: DockTabs;
  readonly widget: DockPanelFrame;
}

interface CenterShell {
  readonly kind: "center";
  node: DockTree;
  readonly widget: Box;
}

type Shell = SplitShell | TabsShell | CenterShell;

/** The phone layout: one screen of the open panels (as tabs), then the
 *  center, drilled like a ListDetail (SplitView's "drill"): a forward bar
 *  over the panels, a back bar over the center. */
interface PhoneShell {
  readonly split: SplitView;
  /** Pane A: holds the panels' frame. */
  readonly panels: Box;
  /** Pane B: holds the center. */
  readonly center: Box;
  frame: DockPanelFrame | null;
  /** The panels the frame shows, joined. */
  key: string;
}

/** An auto-hidden panel whose content exists: a slide-out, laid out even while
 *  closed (hidden, never display-less) so a scroll offset or a half-typed
 *  field survives the panel's time in the strip. */
interface PinnedShell {
  readonly panel: string;
  side: DockSide;
  readonly container: Box;
  readonly frame: DockPanelFrame;
  /** Rebuilt when the panel moves between a vertical and a horizontal edge. */
  divider: (SplitDivider & { readonly axis: "x" | "y" }) | null;
  /** The live extent, ahead of the model during a resize drag. */
  extent: number;
}

interface ModeState {
  readonly name: string;
  defaultLayout: DockLayoutValue;
  readonly storageKey: string | null;
  loaded: DockLayoutValue;
  pristine: boolean;
  readonly value: Signal<DockLayoutValue>;
  /** Changes made before the layout was shown, replayed onto what it
   *  remembers there (`#restore`). */
  readonly early: Array<(value: DockLayoutValue) => DockLayoutValue>;
}

/** A floating panel's tool window. `window` is null while it mounts. */
interface FloatShell {
  readonly panel: string;
  window: Window | null;
  body: Box | null;
  toolRow: Box | null;
  /** The ⋯ menu button ending the tool row, when the panel has its own rows. */
  more: Widget | null;
  /** The geometry last applied to or reported by the window. */
  rect: DockFloatRect;
  /** The layout value this open started against. A later value (close, pin,
   *  reset, re-dock) means the open must not float the panel when it resolves. */
  epoch: DockLayoutValue;
  /** The float host that opened the window, and closes it — whatever the
   *  layout's environment (or `floating`) is by then. */
  readonly host: DockFloatHost;
  readonly disposers: Dispose[];
  closed: boolean;
}

/** A titlebar drag of a floating tool window, over this layout or a peer. */
interface FloatDragState {
  readonly panel: string;
  readonly startX: number;
  readonly startY: number;
  readonly excludeFrameId: string | undefined;
  rects: DockHitRects;
  readonly peerRects: Map<DockPeer, DockHitRects>;
  targetPeer: DockPeer | null;
  target: DropTarget | null;
  cancelled: boolean;
  releaseEscape: (() => void) | null;
}

/** The drag overlay: guide compass, drop tint, and ghost, on a body-level
 *  surface in the `dockGuide` band, so it paints over floating tool windows
 *  too. Coordinates are client pixels. */
interface GuideOverlay {
  readonly surface: Surface;
  readonly tint: Box;
  readonly ghost: Box;
  readonly buttons: Map<string, Box>;
}

interface FlyoutState {
  readonly panel: string;
  /** False while shown by hover alone: leaving it closes it. */
  sticky: boolean;
  releaseEscape: (() => void) | null;
}

interface DragState {
  readonly panel: string;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly strip: Rect | null;
  /** The dragged group's size — a float torn off here opens at it. */
  size: { width: number; height: number };
  phase: "armed" | "dragging" | "cancelled";
  rects: DockHitRects | null;
  readonly peerRects: Map<DockPeer, DockHitRects>;
  targetPeer: DockPeer | null;
  target: DropTarget | null;
  releaseEscape: (() => void) | null;
}

const DRAG_THRESHOLD = 4;
const CENTER_MIN_PX = 120;
const HOVER_OPEN_MS = 300;
const HOVER_CLOSE_MS = 400;
const SLIDE_MS = 150;
const STRIP_PX = 22;
/** Tool-window chrome above the panel body: the compact utility titlebar
 *  plus the frame's top border. */
const FLOAT_TITLE_PX = 16;
const FLOAT_DEFAULT = { width: 240, height: 320 };
/** How far past the layout's edge a released drag must be to float. */
const FLOAT_MARGIN = 8;
const GUIDE_ICON: Record<DockSide | "center", string> = {
  left: "arrow-left",
  right: "arrow-right",
  top: "arrow-up",
  bottom: "arrow-down",
  center: "dock",
};

function inside(rect: Rect, x: number, y: number, slack = 0): boolean {
  return (
    x >= rect.left - slack &&
    x <= rect.right + slack &&
    y >= rect.top - slack &&
    y <= rect.bottom + slack
  );
}

function toDockRect(rect: Rect): DockRect {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function rectOf(rect: DockFloatRect): DockFloatRect {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

/** Where a panel sits, ignoring siblings that moved. Two docked panels on the
 *  same edge share a home, so one of them floating does not look like the
 *  other moved. */
function panelHome(value: DockLayoutValue, panel: string): string {
  if (floatingOf(value, panel)) return "floating";
  const side = autoHideSideOf(value, panel);
  if (side) return `strip:${side}`;
  if (isPanelVisible(value, panel)) return `docked:${nearestSide(value.root, panel)}`;
  return "closed";
}

/** A float that has not opened yet is abandoned when that panel is pinned,
 *  unpinned, moved to another edge, or closed. An explicit float of a panel
 *  that was already closed is the request itself, so it stays pending while
 *  the panel remains closed. Another panel's float, a tab, or a splitter
 *  leaves this panel's home alone. Reset and mode switches abandon opening
 *  floats separately. */
function pendingFloatSuperseded(
  start: DockLayoutValue,
  current: DockLayoutValue,
  panel: string,
): boolean {
  if (floatingOf(current, panel)) return false;
  if (!isPanelOpen(start, panel)) return isPanelOpen(current, panel);
  return panelHome(start, panel) !== panelHome(current, panel);
}

function sameRect(a: DockFloatRect, b: DockFloatRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function targetKey(target: DropTarget): string {
  return target.kind === "group"
    ? `group:${target.groupPath.join(".")}:${target.zone}`
    : `${target.kind}:${target.side}`;
}

let panelRowsOf: (dock: DockLayout, panel: string) => MenuItem[];

/** A panel header's right-click rows (its own menu's, then Float / Auto
 *  Hide / Close) — toolkit plumbing and tests. */
export function dockPanelMenuRows(dock: DockLayout, panel: string): MenuItem[] {
  return panelRowsOf(dock, panel);
}

/**
 * Dockable panels around one fixed work area, as in an IDE: the user drags a
 * panel by its header to dock it beside another, tab it, pin it to an edge
 * or float it; closed panels come back from the View menu (`viewMenu`).
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Box, Text
 * import "gui/tools" for DockLayout, Tools
 * var start = Tools.dockLayout(Tools.dockSplit("x", [Tools.dockTabs(["notes"]), Tools.dockCenter()], [160, 1]))
 * var dock = DockLayout.new({"defaultLayout": start})
 * dock.panel({"id": "notes", "title": "Notes", "content": Text.new("Hello")})
 * dock.center(Box.new())
 * System.print(dock.isPanelVisible("notes")) //> true
 * dock.close("notes")
 * System.print(dock.value().hidden) //> [notes]
 * ```
 *
 * @example
 * ```ts
 * import { Box, DockLayout, Text, dockCenter, dockLayout, dockSplit, dockTabs } from "../../sdk/gui/toolkit.ts";
 * const dock = new DockLayout({
 *   persistKey: "notes.dock",
 *   defaultLayout: dockLayout(dockSplit("x", [dockTabs(["notes"]), dockCenter()], [160, 1])),
 * })
 *   .panel({ id: "notes", title: "Notes", content: new Text("Hello") })
 *   .center(new Box());
 * ```
 *
 * @wren-control icon=app size=480x320 min=160x120 omit=flow,gridColumns event=LayoutChange
 * @wren-category Layout
 */
/*  The arrangement is a `DockLayoutValue` (`../dock-layout-model.ts`); this
 *  widget renders it and turns gestures into model operations. Panels are
 *  declared with `.panel()`, the center with `.center()`. A panel's content is
 *  built once and re-parented when it moves, so an editor or a canvas keeps
 *  its state across a re-dock. Reserved for IDE-class tool apps — an ordinary
 *  sidebar or master/detail pair is a `SplitView`.
 *
 *  Auto-hide: a header's pushpin sends its panel to the strip on the nearest
 *  edge. Hovering or pressing the strip tab slides the panel out over the
 *  layout; an outside press or Escape slides it back; its pushpin docks it
 *  where it was. Named modes (`options.modes` + `mode`) keep one
 *  arrangement each.
 *
 *  Floating: with `floating()`, and a float host in the environment the
 *  layout is in (the desktop's mounts sdk/system/windows/toolkit-app.ts's
 *  `floatDockPanel`), a panel dragged out past the layout's edge — or floated
 *  from its header menu — moves into its own tool window, the same live
 *  content re-parented in. Dragging that window's titlebar back over the
 *  layout brings up the compass; dropping on a guide docks it there. Its close
 *  button and Escape dock it where it floated from. */
export class DockLayout extends Widget {
  static {
    panelRowsOf = (dock, panel) => dock.#panelMenuRows(panel);
  }
  #viewMenu: Menu | null = null;
  #layoutsMenu: Menu | null = null;
  #namedLayouts = new Map<string, DockLayoutValue>();
  readonly #namedLayoutsKey: string | null;
  readonly #activeLayout = signal<string | null>(null);
  /** Each closable panel's View command (`view.panel.<id>`) and the scope
   *  its checked binding lives in. */
  readonly #panelCommands = new Map<
    string,
    { readonly command: Command; readonly dispose: Dispose }
  >();
  /** Layouts submenu, as a command. */
  readonly #layoutsCommand = new Command("view.layouts", "Layouts").group("View");
  /** Save Layout…, as a command. */
  readonly #saveLayoutCommand = new Command("view.save-layout", "Save Layout…")
    .group("View")
    .icon("save")
    .onRun(() => this.#promptSaveLayout());
  /** Reset Layout, as a command. */
  readonly #resetCommand = new Command("view.reset-layout", "Reset Layout")
    .group("View")
    .onRun(() => void this.reset());
  /** The window the layout put its commands on, and the ones it put there
   *  (an id another layout in that window already has is skipped). */
  #commandWindow: Window | null = null;
  readonly #addedCommands = new Set<Command>();
  readonly #options: DockLayoutOptions;
  readonly #dragKey: string | null;
  #peer: DockPeer | null = null;
  #unregisterPeer: (() => void) | null = null;
  readonly #onPanelAdopt = new HandlerSlot<(request: DockPanelAdoptRequest) => void>();
  readonly #panels = new Map<string, PanelEntry>();
  #startupLayoutText = "";
  /** Whether it has a panel or a center yet. */
  readonly #populated = signal(false);
  /** "No panels" while it has neither. */
  readonly #emptyNote = new EmptyNote(
    () => !this.#populated.get(),
    (note) => this.child(note),
  );
  readonly #centerSlot: Box;
  readonly #shellHost: Box;
  readonly #park: Box;
  /** Where a floating panel's live host waits until its tool window exists.
   *  Not display:none — a parked host would drop scroll, focus, and caret. */
  readonly #floatHold: Box;
  #guides: GuideOverlay | null = null;
  readonly #stage: Box;
  readonly #strips: Record<DockSide, Box>;
  readonly #stripTabs = new Map<string, Box>();
  #stripKeys: Record<DockSide, string> = { left: "", right: "", top: "", bottom: "" };
  readonly #pinned = new Map<string, PinnedShell>();
  readonly #modes = new Map<string, ModeState>();
  readonly #mode = signal(DOCK_DEFAULT_MODE);
  /** Whether the layout is narrow enough for its phone layout. */
  readonly #compact = signal(false);
  #hostWidth: number | null = null;
  #phone: PhoneShell | null = null;
  /** The screen a phone starts on (`phonePane`). */
  #phoneStart: "panels" | "center" = "panels";
  readonly #backLabel = signal("");
  readonly #centerLabel = signal("");
  /** Lists, trees and sidebars in panels already wired to drill on a pick. */
  readonly #pickWired = new WeakSet<WidgetNode>();
  readonly #openPanel = signal<string | null>(null);
  #flyout: FlyoutState | null = null;
  /** Close animation still running after `#flyout` is cleared. An immediate
   *  close settles it, so a reopen does not adopt the offstage transform. */
  #flyoutExit: { readonly panel: string; readonly finish: () => void } | null = null;
  #hoverTimer: Dispose | null = null;
  #shells = new Map<DockTree, Shell>();
  readonly #onLayoutChange = new HandlerSlot<(value: DockLayoutValue) => void>();
  #drag: DragState | null = null;
  #rendered: DockLayoutValue | null = null;
  #renderedPhone = false;
  /** One ownership scope per render. Frames and panel content built in a
   *  render are kept across later ones, so their bindings must not belong to
   *  the render effect (which disposes what it owned each time it re-runs):
   *  a kept tab strip stopped following its active tab. Disposed with the
   *  layout; each widget still disposes its own bindings when it goes. */
  #renderScopes: Dispose[] = [];
  #floating = false;
  /** The stored arrangement has been read (the layout has been shown). */
  #restored = false;
  /** A layout that remembers its arrangement asks for no panel content
   *  until it has read it (where it is shown), so a panel the user closed
   *  is never built. The panels that asked meanwhile. */
  #asksHeld: boolean;
  readonly #heldAsks = new Set<string>();
  readonly #onPanelNeeded = new HandlerSlot<(id: string) => void>();
  readonly #floats = new Map<string, FloatShell>();
  #floatDrag: FloatDragState | null = null;
  /** How this layout's splits size, resize, and commit (split-shell.ts). A
   *  field initializer, so it exists before the constructor's first render. */
  readonly #splitShell: SplitShellOptions<DockLeaf> = {
    policy: DOCK_SIZE_POLICY,
    label: "Resize panels",
    minExtent: (node, axis) => this.#minExtent(node, axis),
    onCommit: (shell) => {
      const path = this.#pathOf(shell.node);
      if (path) this.#apply((value) => resizeSplit(value, path, shell.sizes));
    },
  };

  /** An empty layout: give it `panel`s and a `center`. */
  constructor(options: DockLayoutOptions = {}) {
    super("box");
    this.#options = options;
    this.#dragKey = options.key ?? options.persistKey ?? null;
    this.#namedLayoutsKey = options.persistKey ? `yore-dock.${options.persistKey}:layouts` : null;
    this.#layoutsCommand.submenu(this.layoutsMenu());
    this.#asksHeld = !!options.persistKey;
    this.#addMode(DOCK_DEFAULT_MODE, options.defaultLayout ?? dockLayout(dockCenter()), "");
    for (const [name, layout] of Object.entries(options.modes ?? {})) {
      if (name === DOCK_DEFAULT_MODE) throw new Error(`dock mode "${name}" is reserved`);
      this.#addMode(name, layout, `#${name}`);
    }
    // The arrangement the user left lives where the layout is shown.
    this.whenHostServices((services) => {
      if (!this.#restored) this.#restore(widgetStateIn(services, "DockLayout"));
    });

    this.#compact.set(phoneLayoutAt(null, () => this.#screenWidth()));
    this.relative().flexCol().items("stretch").minW(0).minH(0);
    this.#shellHost = new Box().flexCol().items("stretch").grow().minW(0).minH(0);
    // Slide-outs overlay the stage, so the stage is their positioning box.
    this.#stage = new Box()
      .relative()
      .flexCol()
      .items("stretch")
      .grow()
      .minW(0)
      .minH(0)
      .child(this.#shellHost);
    this.#strips = {
      left: this.#buildStrip("left"),
      right: this.#buildStrip("right"),
      top: this.#buildStrip("top"),
      bottom: this.#buildStrip("bottom"),
    };
    const middle = new Box()
      .flexRow()
      .items("stretch")
      .grow()
      .minW(0)
      .minH(0)
      .children([this.#strips.left, this.#stage, this.#strips.right]);
    this.#centerSlot = new Box().flexCol().items("stretch").grow().minW(0).minH(0);
    this.#park = new Box().hidden();
    this.#floatHold = new Box().absolute().inset(0).visibility("hidden").pointerEvents("none");
    this.children([this.#strips.top, middle, this.#strips.bottom, this.#park, this.#floatHold]);
    this.onResize((event) => {
      if (event.id !== this.id || !(event.width > 0)) return;
      this.#hostWidth = event.width;
      this.#syncCompact();
    });

    // Only the current mode's value and compact state are dependencies:
    // building a panel's content must not subscribe the render to whatever
    // signals it reads.
    this.own(
      effect(() => {
        const value = this.#displayedValue();
        const phone = this.#compact.get();
        untrack(() => {
          root((dispose) => {
            this.#renderScopes.push(dispose);
            this.#render(value, phone);
          });
        });
      }),
    );
    // The phone's bars follow the labels the program gives.
    this.own(
      effect(() => {
        this.#backLabel.get();
        this.#centerLabel.get();
        untrack(() => {
          this.#syncPhoneLabels();
        });
      }),
    );
    this.own(() => {
      for (const dispose of this.#renderScopes.splice(0)) dispose();
    });
    this.own(() => {
      this.#endDrag();
    });
    this.own(() => {
      this.#endFloatDrag();
    });
    this.own(() => {
      this.#closeFlyout({ animate: false });
    });
    // Shown with no host to remember for: it keeps the default.
    this.afterMount(() => {
      this.#syncCompact();
      if (!this.#restored) this.#restore(null);
      // The window's title is the forward bar's label until one is given.
      this.#syncPhoneLabels();
    });
    // Floats open once the layout is in a window (they need an owner).
    this.afterMount(() => {
      this.#syncFloats(untrack(() => this.#displayedValue()));
    });
    this.own(() => {
      this.#unregisterPeer?.();
      this.#unregisterPeer = null;
      this.#withdrawCommands();
      for (const { dispose } of this.#panelCommands.values()) dispose();
      this.#panelCommands.clear();
    });
    this.own(() => {
      for (const shell of this.#floats.values()) this.#closeFloat(shell);
      for (const entry of this.#panels.values()) {
        entry.disposeScope?.();
        entry.host.dispose();
        for (const tool of entry.tools ?? []) tool.dispose();
      }
    });
  }

  // ── Declaration ───────────────────────────────────────────────────────────

  /** Declares a panel. The arrangement places it; one it does not name
   *  starts closed (View menu, `show`). */
  panel(spec: DockPanelSpec): this {
    structuralLimit("DockLayout", this.#panels.size + 1, 64);
    if (this.#panels.has(spec.id)) throw new Error(`duplicate dock panel "${spec.id}"`);
    this.#panels.set(spec.id, {
      spec,
      // Panel chrome is dense: whatever scrolls inside a panel — docked,
      // floating, or slid out, since the host is what moves — uses the thin
      // scrollbar.
      host: new Box()
        .absolute()
        .inset(0)
        .flexCol()
        .items("stretch")
        .minW(0)
        .minH(0)
        .thinScrollbarScope(),
      tools: null,
      built: false,
      asked: false,
      disposeScope: null,
    });
    this.#populated.set(true);
    this.#reconcile();
    this.#syncPanelCommand(spec.id);
    return this;
  }

  /** Declares simple named panels for form designers. Programs may refine
   * their titles and icons with `configurePanel` after loading the form.
   *
   * @wren-design row=list label=Panels
   */
  panelNames(names: readonly string[]): this {
    structuralLimit("DockLayout", names.length, 64);
    for (const id of names) if (id && !this.#panels.has(id)) this.panel({ id, title: id });
    return this;
  }

  /** The ids of the panels this layout owns. */
  getPanelNames(): string[] {
    return [...this.#panels.keys()];
  }

  /** Updates a declared panel's header and limits without replacing its content. */
  configurePanel(spec: DockPanelConfig): this {
    const entry = this.#panels.get(spec.id);
    if (!entry) throw new Error(`no dock panel "${spec.id}"`);
    entry.spec = { ...entry.spec, ...spec };
    this.#reconcile();
    this.#syncPanelCommand(spec.id);
    // A phone's panels screen was built with the old header: build it again.
    const phone = this.#phone;
    if (phone && this.#renderedPhone && phone.key.split("\u0000").includes(spec.id)) {
      phone.key = "";
      this.#renderPhone(
        untrack(() => this.value()),
        false,
      );
    }
    return this;
  }

  /** The pane of a named panel in a form designer.
   *
   * @wren-slot widget id=panelNames Panel
   */
  panelSlot(id: string, widget: Widget): this {
    if (!this.#panels.has(id)) this.panel({ id, title: id });
    return this.panelContent(id, widget);
  }

  /** The work area in the middle, which never docks or closes.
   *
   * @wren-slot widget center Center
   */
  center(widget: Widget): this {
    this.#centerSlot.clearChildren();
    this.#centerSlot.child(widget);
    this.#populated.set(true);
    return this;
  }

  /** Replaces the current mode's default arrangement. Existing user changes
   * keep their positions; Reset Layout uses this new arrangement. */
  defaultLayout(value: DockLayoutValue): this {
    assertDockLayoutSize(value);
    this.#startupLayoutText = serialize(value);
    const mode = this.#mode_();
    mode.defaultLayout = value;
    mode.loaded = this.#load(mode, this.#store());
    this.#reconcile();
    return this;
  }

  /** The current mode's default arrangement, which Reset Layout returns to (`defaultLayout`). */
  getDefaultLayout(): DockLayoutValue {
    return untrack(() => this.#mode_().defaultLayout);
  }

  /** A serialized default arrangement for form-designed layouts. The Panels
   * row declares its ids first; the designer can then show this arrangement
   * without running the form's program.
   *
   * @wren-design row=dockLayout label=Default_Layout
   * @wren-default ""
   */
  startupLayout(value: string): this {
    if (this.#startupLayoutText === value) return this;
    this.defaultLayout(parse(value, dockLayout(dockCenter())));
    this.#startupLayoutText = value;
    return this;
  }

  /** The serialized default arrangement shown by the form designer. */
  getStartupLayout(): string {
    return this.#startupLayoutText;
  }

  /**
   * The note shown while it has no panels ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No panels"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no panels. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no panels (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /**
   * The arrangement changed: a panel moved, opened, closed, floated, was
   * pinned or resized.
   *
   * @wren-design
   */
  onLayoutChange(handler: (value: DockLayoutValue) => void): this {
    this.#onLayoutChange.set(handler);
    return this;
  }

  /** A panel without `content` is showing for the first time: build it and
   *  hand it over with `panelContent(id, widget)`. */
  onPanelNeeded(handler: (id: string) => void): this {
    this.#onPanelNeeded.set(handler);
    // Panels already showing ask now.
    uncaptured(() => {
      for (const [id, entry] of this.#panels)
        if (entry.built && !entry.spec.content) this.#askContent(id, entry, true);
    });
    return this;
  }

  /** A panel dropped onto this layout from another DockLayout sharing its drag
   *  key (D6). Called after the panel has been docked here. */
  onPanelAdopt(handler: (request: DockPanelAdoptRequest) => void): this {
    this.#onPanelAdopt.set(handler);
    return this;
  }

  /** The content of panel `id` (the answer to `onPanelNeeded`), replacing
   *  what it showed. */
  panelContent(id: string, widget: Widget): this {
    const entry = this.#panels.get(id);
    if (!entry) throw new Error(`no dock panel "${id}"`);
    for (const old of entry.host.childNodes) old.dispose();
    entry.host.replaceChildren([widget]);
    const wired = wirePicks(
      entry.host,
      this.#pickWired,
      () => {
        this.#phoneToCenter();
      },
      true,
    );
    phoneDbg("content", id, wired, "new lists");
    return this;
  }

  /** Lets panels float in tool windows of their own (Float, or a drag out
   *  past the layout's edge). Off: there is no Float affordance, and a drag
   *  released outside the layout is cancelled. Needs a desktop to mount the
   *  windows on. */
  floating(on = true): this {
    this.#floating = on;
    if (this.lifecycle === "mounted") this.#syncFloats(untrack(() => this.#displayedValue()));
    return this;
  }

  /** Whether panels may float (`floating`). */
  isFloatingEnabled(): boolean {
    return this.#floating;
  }

  /** The float host of the environment the layout is in, while floating is
   *  on and the host says it can float. Resolved at each use: a layout moved
   *  to another environment floats with that one's. */
  get #floatHost(): DockFloatHost | null {
    if (!this.#floating) return null;
    const host = this.hostServices?.dockFloat;
    const available = host?.available() ?? false;
    flagLog(
      "yore.gui.hostDebug",
      "gui-host",
      "DockLayout",
      "dockFloat",
      host ? "present" : "absent",
      host ? (available ? "available" : "unavailable") : "",
    );
    return available ? requiredValue(host, "dock-layout.ts: expected host") : null;
  }

  // ── Commands ──────────────────────────────────────────────────────────────

  /** Open a panel: reopen a closed one where it last sat, activate a docked
   *  one, slide an auto-hidden one out. */
  show(id: string): this {
    if (untrack(() => this.#compact.get())) {
      if (!isPanelOpen(this.value(), id))
        this.#apply((value) => showPanel(value, id, this.#mode_().defaultLayout));
      this.#phoneShow(id);
      return this;
    }
    const displayed = untrack(() => this.#displayedValue());
    if (autoHideSideOf(displayed, id)) {
      this.#openFlyout(id, "command");
      return this;
    }
    if (floatingOf(displayed, id)) {
      this.#floats.get(id)?.window?.activate();
      return this;
    }
    this.#apply((value) => showPanel(value, id, this.#mode_().defaultLayout));
    return this;
  }

  /** Closes a panel; `show` (or the View menu) reopens it where it was. */
  close(id: string): this {
    if (this.#flyout?.panel === id) this.#closeFlyout({ animate: false });
    return this.#apply((value) => closePanel(value, id));
  }

  /** Closes an open panel, shows a closed one. */
  toggle(id: string): this {
    return isPanelOpen(this.value(), id) ? this.close(id) : this.show(id);
  }

  /** Brings a panel to the front of its tab group. */
  activatePanel(id: string): this {
    return this.#apply((value) => activatePanel(value, id));
  }

  /** Auto-hide a docked panel into an edge strip — by default the edge it sits
   *  nearest. */
  pin(id: string, side?: DockSide): this {
    return this.#apply((value) => pinPanel(value, id, side));
  }

  /** Dock an auto-hidden panel back where it was pinned from. */
  unpin(id: string): this {
    return this.#apply((value) => unpinPanel(value, id, this.#mode_().defaultLayout));
  }

  /** @internal Whether the layout is in its phone layout: the open panels'
   *  screen, then the center's. */
  _isCompact(): boolean {
    return this.#compact.get();
  }

  /** @internal The phone's drill, while the layout is in its phone layout. */
  _phoneSplit(): SplitView | null {
    return this.#phone?.split ?? null;
  }

  /**
   * Which screen a phone shows first: "panels" (the open panels, as tabs,
   * with a bar forward to the work area) or "center" (the work area, with a
   * bar back to the panels). Set while a phone shows the layout, it moves
   * there. A pick in a panel's list, tree or sidebar goes to the center.
   *
   * @wren-design label=Phone_Pane
   * @wren-default panels
   */
  phonePane(pane: "panels" | "center"): this {
    this.#phoneStart = pane;
    this.#phone?.split._setCompactPane(pane === "center" ? "b" : "a");
    return this;
  }

  /** The screen a phone shows: "panels" or "center". */
  getPhonePane(): "panels" | "center" {
    const split = this.#phone?.split;
    if (!split) return this.#phoneStart;
    return split._getCompactPane() === "b" ? "center" : "panels";
  }

  /**
   * The back bar's text over the work area on a phone ("" for the shown
   * panel's title).
   *
   * @wren-design label=Back_Label
   * @wren-default ""
   */
  backLabel(text: string): this {
    this.#backLabel.set(text);
    return this;
  }

  /** The back bar's text on a phone, as given ("" for the panel's title). */
  getBackLabel(): string {
    return this.#backLabel.get();
  }

  /** `backLabel()` that follows a signal. */
  bindBackLabel(text: ReadSignal<string>): this {
    return this.own(effect(() => this.backLabel(text.get())));
  }

  /**
   * The work area's name on the phone's forward bar over the panels ("" for
   * the window's title): the folder a mail list shows, say.
   *
   * @wren-design label=Center_Label
   * @wren-default ""
   */
  centerLabel(text: string): this {
    this.#centerLabel.set(text);
    return this;
  }

  /** The work area's name on the phone's forward bar, as given. */
  getCenterLabel(): string {
    return this.#centerLabel.get();
  }

  /** `centerLabel()` that follows a signal. */
  bindCenterLabel(text: ReadSignal<string>): this {
    return this.own(effect(() => this.centerLabel(text.get())));
  }

  /** Float a panel in its own tool window at `rect` (desktop pixels) — by
   *  default just off where it is docked. Needs `floating`. */
  float(id: string, rect?: DockFloatRect): this {
    if (!this.#floatHost || !this.#panels.has(id)) return this;
    const target = rect ?? this.#defaultFloatRect(id);
    if (floatingOf(this.value(), id)) {
      return this.#apply((value) => floatPanel(value, id, target));
    }
    this.#beginFloat(id, target);
    return this;
  }

  /** Dock a floating or auto-hidden panel back where it came from. */
  dock(id: string): this {
    if (autoHideSideOf(this.value(), id)) return this.unpin(id);
    return this.#apply((value) => dockFloating(value, id, null, this.#mode_().defaultLayout));
  }

  /** Whether a panel is floating in a tool window. */
  isFloating(id: string): boolean {
    return floatingOf(this.#signal().get(), id) !== null;
  }

  /** Restore the current mode's default arrangement. */
  reset(): this {
    this.#abandonOpeningFloats();
    const { defaultLayout } = this.#mode_();
    return this.#apply(() => reconcile(defaultLayout, [...this.#panels.keys()], defaultLayout));
  }

  /** The current mode's arrangement. */
  value(): DockLayoutValue {
    return untrack(() => this.#signal().get());
  }

  /** The current mode's arrangement as text, the form `startupLayout`
   *  takes: a designer that let the user arrange the panels stores it. */
  layoutText(): string {
    return serialize(this.value());
  }

  /** Switch to a named mode (or back to `DOCK_DEFAULT_MODE`). Each mode keeps
   *  its own arrangement; switching moves the live panel content into the
   *  other arrangement — content is never rebuilt. */
  mode(name: string): this {
    if (!this.#modes.has(name)) throw new Error(`unknown dock mode "${name}"`);
    if (name === untrack(() => this.#mode.get())) return this;
    this.#closeFlyout({ animate: false });
    this.#abandonOpeningFloats();
    this.#activeLayout.set(null);
    this.#mode.set(name);
    return this;
  }

  /** The current mode's name. */
  getMode(): string {
    return this.#mode.get();
  }

  // ── Named layouts (D5) ────────────────────────────────────────────────────

  /** The names of user-saved layouts, in save order. */
  savedLayouts(): string[] {
    this.#refreshNamedLayouts();
    return [...this.#namedLayouts.keys()];
  }

  /** The saved layout currently applied, or null once modified or reset. */
  activeLayout(): string | null {
    return this.#activeLayout.get();
  }

  /** Save the current arrangement under `name` (overwriting if it exists). */
  saveLayout(name: string): this {
    const trimmed = name.trim();
    if (!trimmed) return this;
    this.#refreshNamedLayouts();
    if (!this.#namedLayouts.has(trimmed)) {
      structuralLimit("DockLayout layouts", this.#namedLayouts.size + 1, MAX_NAMED_LAYOUTS);
    }
    this.#namedLayouts.set(trimmed, this.value());
    this.#activeLayout.set(trimmed);
    this.#persistNamedLayouts();
    return this;
  }

  /** Apply a previously saved named layout, moving live panel content without
   *  rebuilding it. No-op when `name` is not saved. */
  applyLayout(name: string): this {
    this.#refreshNamedLayouts();
    const saved = this.#namedLayouts.get(name);
    if (!saved) return this;
    this.#closeFlyout({ animate: false });
    this.#abandonOpeningFloats();
    const { defaultLayout } = this.#mode_();
    this.#apply(() => reconcile(saved, [...this.#panels.keys()], defaultLayout));
    this.#activeLayout.set(name);
    return this;
  }

  /** Delete a saved named layout. */
  deleteLayout(name: string): this {
    this.#refreshNamedLayouts();
    if (!this.#namedLayouts.delete(name)) return this;
    if (untrack(() => this.#activeLayout.get()) === name) this.#activeLayout.set(null);
    this.#persistNamedLayouts();
    return this;
  }

  /** Ready-made "Layouts" submenu: saved layouts (checked when active),
   *  Save Layout…, and Delete Layout ▸ — rebuilt as it opens. */
  layoutsMenu(): Menu {
    if (this.#layoutsMenu) return this.#layoutsMenu;
    const menu = new Menu("Layouts");
    menu.onOpen(() => {
      const names = this.savedLayouts();
      const active = untrack(() => this.#activeLayout.get());
      const rows: Menu[] = names.map((name) =>
        new Menu(name)
          .indicator("radio")
          .checked(active === name)
          .onClick(() => void this.applyLayout(name)),
      );
      if (rows.length) rows.push(new Menu().separator());
      rows.push(this.#saveLayoutCommand.menuItem());
      if (names.length) {
        rows.push(
          new Menu("Delete Layout")
            .icon("trash")
            .replaceItems(
              names.map((name) => new Menu(name).onClick(() => void this.deleteLayout(name))),
            ),
        );
      }
      menu.replaceItems(rows);
    });
    return (this.#layoutsMenu = menu);
  }

  /** Docked, floating or auto-hidden — true until the panel is closed. */
  isPanelVisible(id: string): boolean {
    return isPanelOpen(this.#signal().get(), id);
  }

  /** The auto-hidden panel currently slid out, or null. */
  slidOut(): string | null {
    return this.#openPanel.get();
  }

  /** Ready-made "View" items, made fresh: the rows of the panels' View
   *  commands (one per closable panel, checked while it is docked, tabbed,
   *  floating or auto-hidden; choosing it toggles the panel), then Layouts ▸
   *  and Reset Layout — for an app's own View menu to include as it opens. */
  viewMenuItems(): Menu[] {
    const rows = [...this.#panels.keys()].flatMap((id) => {
      const entry = this.#panelCommands.get(id);
      return entry ? [entry.command.menuItem()] : [];
    });
    return [
      ...rows,
      new Menu().separator(),
      this.#layoutsCommand.menuItem(),
      this.#resetCommand.menuItem(),
    ];
  }

  // ── Commands on the window ────────────────────────────────────────────────
  // Each closable panel is a View command in the layout's window
  // (`view.panel.<id>`: its title and glyph, checked while open, toggling
  // it), with Reset Layout (`view.reset-layout`), so the title palette finds
  // them and an app can bind their keys. They go on the window when the
  // layout is mounted in it, as the view's own commands: a hot rebuild takes
  // them off with the view's content generation and the new layout puts its
  // own back.

  /** Makes, updates or drops panel `id`'s View command. */
  #syncPanelCommand(id: string): void {
    const spec = this.#panels.get(id)?.spec;
    const existing = this.#panelCommands.get(id);
    if (!spec || spec.closable === false) {
      if (!existing) return;
      this.#panelCommands.delete(id);
      this.#withdraw(existing.command);
      existing.dispose();
      return;
    }
    const entry =
      existing ??
      root((dispose) => {
        const command = new Command(`view.panel.${id}`, spec.title)
          .group("View")
          .bindChecked(computed(() => this.isPanelVisible(id)))
          .onRun(() => void this.toggle(id));
        return { command, dispose };
      });
    this.#panelCommands.set(id, entry);
    entry.command.label(spec.title).icon(spec.icon ?? null);
    this.#offerCommands();
  }

  /** Puts the layout's commands on the window it is mounted in, skipping
   *  ids the window already has; Reset Layout stays after the panels. */
  #offerCommands(): void {
    if (this.lifecycle !== "mounted") return;
    // Design-time content (a layout a designer is presenting) is a picture
    // of a program's layout: its panels are not the designer's window's.
    const win = this.#isDesignContent() ? null : this.#ownerWindow();
    if (win !== this.#commandWindow) {
      this.#withdrawCommands();
      this.#commandWindow = win;
    }
    if (!win) return;
    const has = (command: Command) => untrack(() => win.command(command.id)) !== null;
    const trailing = [this.#layoutsCommand, this.#saveLayoutCommand, this.#resetCommand];
    const missing = [...this.#panelCommands.values()]
      .map(({ command }) => command)
      .filter((command) => !has(command));
    if (missing.length) {
      for (const command of trailing) {
        if (this.#addedCommands.has(command)) this.#withdraw(command);
      }
    }
    for (const command of [...missing, ...trailing]) {
      if (has(command)) continue;
      win.addCommand(command);
      this.#addedCommands.add(command);
    }
  }

  /** Whether the layout is design-time content: presented by a designer
   *  (design mode, on it or a widget around it) or hosted on a
   *  DesignSurface, inside its window. */
  #isDesignContent(): boolean {
    if (widgetDesignMode(this)) return true;
    for (let node = this.parent; node && !(node instanceof Window); node = node.parent) {
      if (node instanceof DesignSurface) return true;
      if (node instanceof Widget && widgetDesignMode(node)) return true;
    }
    return false;
  }

  protected override designModeChanged(value: boolean): void {
    super.designModeChanged(value);
    this.#syncCompact();
    this.#offerCommands();
    this.#syncPeer();
  }

  /** Takes one of the layout's commands off its window, if it put it there. */
  #withdraw(command: Command): void {
    const win = this.#commandWindow;
    if (!this.#addedCommands.delete(command) || !win) return;
    if (untrack(() => win.command(command.id)) === command) win.removeCommand(command.id);
  }

  #withdrawCommands(): void {
    // Deleting the entry being visited is safe while iterating a Set.
    for (const command of this.#addedCommands) this.#withdraw(command);
  }

  override _publishLifecycle(): void {
    super._publishLifecycle();
    this.#syncCompact();
    this.#offerCommands();
    this.#syncPeer();
  }

  // ── Cross-window peer (D6) ────────────────────────────────────────────────

  #syncPeer(): void {
    const active =
      this.lifecycle === "mounted" && this.#dragKey !== null && !this.#isDesignContent();
    if (!active) {
      this.#unregisterPeer?.();
      this.#unregisterPeer = null;
      return;
    }
    if (this.#unregisterPeer) return;
    const key = requiredValue(this.#dragKey, "dock-layout.ts: expected drag key");
    this.#peer ??= {
      key,
      window: () => this.#ownerWindow(),
      frameId: () => {
        const win = this.#ownerWindow();
        return win ? String(windowSystem(win).frameId()) : null;
      },
      bounds: () => toDockRect(this.measure()),
      measure: () => this.#measureRects(),
      hasPanel: (id) => this.#panels.has(id),
      prepareRelease: (id) => this.#prepareRelease(id),
      closeForPeer: (id) => {
        this.close(id);
      },
      adoptPanel: (id, target, from) => this.#adoptPanel(id, target, from),
    };
    this.#unregisterPeer = dockDrag(this.environment).register(this.#peer);
  }

  #prepareRelease(id: string): DockPanelRelease | null {
    const entry = this.#panels.get(id);
    if (!entry) return null;
    // Detach header tools before the target builds its frame so they move
    // cleanly; keep `entry.host` mounted until the target's phase-2 move runs.
    const path = pathOfPanel(this.value().root, id);
    const node = path ? nodeAt(this.value().root, path) : null;
    const shell = node ? this.#shells.get(node) : undefined;
    if (shell?.kind === "tabs") shell.widget.releaseTools();
    const pinned = this.#pinned.get(id);
    if (pinned) pinned.frame.releaseTools();
    const floated = this.#floats.get(id);
    if (floated?.toolRow) {
      for (const tool of entry.tools ?? []) {
        if (tool.parent === floated.toolRow) floated.toolRow.remove(tool);
      }
    }
    const handoff = {
      spec: entry.spec,
      host: entry.host,
      tools: entry.tools,
      built: entry.built,
      disposeScope: entry.disposeScope,
    };
    return {
      handoff,
      finish: () => {
        if (this.#panels.get(id) !== entry) return;
        this.#panels.delete(id);
        this.#syncPanelCommand(id);
        if (this.#flyout?.panel === id) this.#closeFlyout({ animate: false });
        this.#apply((value) => removePanel(value, id));
        this.#reconcile();
      },
    };
  }

  #adoptPanel(id: string, target: DropTarget, from: DockPeer): boolean {
    if (this.lifecycle === "disposed") return false;
    const sourceWindow = from.window();
    if (this.#panels.has(id)) {
      from.closeForPeer(id);
      this.#apply((value) => dockPanel(value, id, target));
      this.#ownerWindow()?.activate();
      this.#onPanelAdopt.get()?.({ panel: id, from: sourceWindow, transferred: false });
      return true;
    }
    structuralLimit("DockLayout", this.#panels.size + 1, 64);
    const release = from.prepareRelease(id);
    if (!release) return false;
    const { handoff } = release;
    this.#panels.set(id, {
      spec: handoff.spec,
      host: handoff.host,
      tools: handoff.tools,
      built: handoff.built,
      asked: false,
      disposeScope: handoff.disposeScope,
    });
    this.#populated.set(true);
    this.#syncPanelCommand(id);
    this.#apply((value) => dockPanel(value, id, target));
    release.finish();
    this.#ownerWindow()?.activate();
    this.#onPanelAdopt.get()?.({ panel: id, from: sourceWindow, transferred: true });
    return true;
  }

  #measurePeerRects(): Map<DockPeer, DockHitRects> {
    const map = new Map<DockPeer, DockHitRects>();
    if (!this.#peer || !this.#dragKey) return map;
    for (const peer of dockDrag(this.environment).peers(this.#dragKey)) {
      if (peer === this.#peer) continue;
      map.set(peer, peer.measure());
    }
    return map;
  }

  #rectsForPeer(peer: DockPeer, cache: Map<DockPeer, DockHitRects>): DockHitRects {
    let rects = cache.get(peer);
    if (!rects) {
      rects = peer.measure();
      cache.set(peer, rects);
    }
    return rects;
  }

  /** The View items as one menu (the Panels▾ button's), rebuilt as it opens. */
  viewMenu(): Menu {
    if (this.#viewMenu) return this.#viewMenu;
    const menu = new Menu();
    menu.onOpen(() => menu.replaceItems(this.viewMenuItems()));
    return (this.#viewMenu = menu);
  }

  /** The standard Panels▾ button: an icon menu button (the renderer draws
   *  its caret) whose menu is `viewMenu()`, filled as it opens so the
   *  checks follow the dock. Every dock app puts it LAST in its status bar,
   *  at the trailing edge — never in a toolbar. `shortcut` is the hint its
   *  tooltip names, when the app binds a key to show the menu. */
  panelsButton(shortcut: string | null = null): Button {
    return new Button()
      .look("tool")
      .icon("sidebar")
      .tooltip("Panels")
      .ariaLabel("Panels")
      .shortcut(shortcut)
      .menu(this.viewMenu())
      .mL(6);
  }

  // ── Value plumbing ────────────────────────────────────────────────────────

  #addMode(name: string, defaultLayout: DockLayoutValue, suffix: string): void {
    assertDockLayoutSize(defaultLayout);
    const key = this.#options.persistKey;
    const storageKey = key ? `yore-dock.${key}${suffix}` : null;
    // What was stored is read where the layout is shown (`#restore`).
    const loaded = defaultLayout;
    this.#modes.set(name, {
      name,
      defaultLayout,
      storageKey,
      loaded,
      pristine: true,
      // Nothing is registered yet, so nothing renders yet: each `.panel()`
      // call re-derives the arrangement from the persisted blob.
      value: signal(reconcile(loaded, [], defaultLayout)),
      early: [],
    });
  }

  /** The store where the layout is shown now; null while it is not. */
  #store(): WidgetStateStore | null {
    return widgetStateIn(this.hostServices, "DockLayout");
  }

  /** `mode`'s stored arrangement in `store`, or its default. */
  #load(mode: ModeState, store: WidgetStateStore | null): DockLayoutValue {
    const loaded =
      mode.storageKey && store
        ? parse(store.read(mode.storageKey), mode.defaultLayout)
        : mode.defaultLayout;
    assertDockLayoutSize(loaded);
    return loaded;
  }

  /** Shown for the first time: every mode takes the arrangement `store`
   *  remembers, with the changes made before then applied on top of it. */
  #restore(store: WidgetStateStore | null): void {
    this.#restored = true;
    if (this.#namedLayoutsKey && store) {
      const stored = parseNamedLayouts(store.read(this.#namedLayoutsKey));
      if (stored.size) {
        for (const [name, layout] of this.#namedLayouts) stored.set(name, layout);
        this.#namedLayouts = stored;
      } else if (this.#namedLayouts.size) {
        store.write(this.#namedLayoutsKey, serializeNamedLayouts(this.#namedLayouts));
      }
    }
    const ids = [...this.#panels.keys()];
    for (const mode of this.#modes.values()) {
      const early = mode.early.splice(0);
      if (!mode.storageKey || !store || store.read(mode.storageKey) === null) continue;
      mode.loaded = this.#load(mode, store);
      if (mode.pristine) continue;
      let next = reconcile(mode.loaded, ids, mode.defaultLayout);
      for (const change of early) next = change(next);
      mode.value.set(next);
      store.write(mode.storageKey, serialize(next));
    }
    this.#reconcile();
    // Ask for what shows now; a held panel that no longer shows asks when
    // it first does.
    this.#asksHeld = false;
    const value = untrack(() => this.#displayedValue());
    const showing = new Set<string>();
    const walk = (node: DockTree): void => {
      if (node.kind === "tabs") showing.add(node.active);
      else if (node.kind === "split") node.children.forEach(walk);
    };
    walk(value.root);
    for (const id of this.#heldAsks) {
      const entry = this.#panels.get(id);
      if (!entry) continue;
      if (showing.has(id) || floatingOf(value, id)) this.#askContent(id, entry);
      else entry.built = false;
    }
    this.#heldAsks.clear();
  }

  #mode_(): ModeState {
    return requiredValue(
      this.#modes.get(this.#mode.get()),
      "dock-layout.ts: expected this.#modes.get(this.#mode.get())",
    );
  }

  #signal(): Signal<DockLayoutValue> {
    return this.#mode_().value;
  }

  #displayedValue(): DockLayoutValue {
    return this.#signal().get();
  }

  #isCoarse(): boolean {
    return coarsePointer() || (this.environment?.services.pointer?.coarse?.() ?? false);
  }

  #screenWidth(): number {
    return this.environment?.services.geometry.read().width ?? 0;
  }

  /** A dock arranges its panels in whatever room it is given (its splits
   *  and panels resize), so Fill sets no floor at its content's minimum. A
   *  floor let a wide center push the layout past a phone's width, out of
   *  the phone layout and back again. */
  protected override fillsWithoutContentFloor(): boolean {
    return true;
  }

  /** The phone layout when narrower than a phone (the same rule SplitView
   *  keeps, so a layout and the splits in it agree); never while a designer
   *  presents the layout. */
  #syncCompact(): void {
    const narrow =
      !this.#isDesignContent() && phoneLayoutAt(this.#hostWidth, () => this.#screenWidth());
    if (narrow === untrack(() => this.#compact.get())) return;
    phoneDbg("compact", narrow, "width", this.#hostWidth, "design", this.#isDesignContent());
    this.#closeFlyout({ animate: false });
    this.#compact.set(narrow);
  }

  /** Until the user changes something, a mode's arrangement is re-derived from
   *  its persisted blob each time a panel registers — reconciling against a
   *  half-registered set would drop the positions of panels not declared yet.
   *  Every mode is reconciled, not just the showing one. */
  #reconcile(): void {
    const ids = [...this.#panels.keys()];
    for (const mode of this.#modes.values()) {
      const current = untrack(() => mode.value.get());
      const next = reconcile(mode.pristine ? mode.loaded : current, ids, mode.defaultLayout);
      if (next !== current) mode.value.set(next);
    }
  }

  #apply(change: (value: DockLayoutValue) => DockLayoutValue): this {
    const before = this.value();
    const next = change(before);
    if (next === before) return this;
    if (!this.#restored) untrack(() => this.#mode_()).early.push(change);
    this.#commit(next);
    return this;
  }

  #refreshNamedLayouts(): void {
    if (!this.#namedLayoutsKey || !this.#restored) return;
    const store = this.#store();
    if (!store) return;
    this.#namedLayouts = parseNamedLayouts(store.read(this.#namedLayoutsKey));
    const active = untrack(() => this.#activeLayout.get());
    if (active !== null && !this.#namedLayouts.has(active)) this.#activeLayout.set(null);
  }

  #persistNamedLayouts(): void {
    if (!this.#namedLayoutsKey) return;
    this.#store()?.write(
      this.#namedLayoutsKey,
      this.#namedLayouts.size ? serializeNamedLayouts(this.#namedLayouts) : null,
    );
  }

  async #promptSaveLayout(): Promise<void> {
    const windows = this.hostServices?.windows;
    const owner = this.#ownerWindow();
    if (!windows?.prompt || !owner) return;
    const answer = await windows.prompt(owner, {
      message: "Layout name:",
      title: "Save Layout",
      okLabel: "Save",
      defaultValue: untrack(() => this.#activeLayout.get()) ?? "",
    });
    if (this.lifecycle === "disposed" || answer === null) return;
    const name = answer.trim();
    if (name) this.saveLayout(name);
  }

  #commit(next: DockLayoutValue): void {
    const mode = untrack(() => this.#mode_());
    mode.pristine = false;
    this.#activeLayout.set(null);
    mode.value.set(next);
    if (mode.storageKey) this.#store()?.write(mode.storageKey, serialize(next));
    this.#onLayoutChange.get()?.(next);
  }

  // ── Rendering ─────────────────────────────────────────────────────────────

  #render(value: DockLayoutValue, phone: boolean): void {
    if (value === this.#rendered && phone === this.#renderedPhone) return;
    const entering = phone && !this.#renderedPhone;
    this.#rendered = value;
    this.#renderedPhone = phone;
    if (phone) {
      this.#renderPhone(value, entering);
      return;
    }
    phoneDbg("render desktop");
    const previous = this.#shells;
    const next = new Map<DockTree, Shell>();
    // Two phases, because the DOM renderer can only move an element with its
    // state intact (scroll offset, focus, a canvas) when BOTH ends are already
    // in the document. Phase 1 builds the new shell empty and attaches it;
    // after a flush it is live, and phase 2 moves the retained widgets in.
    const moves: (() => void)[] = [];
    const fresh = new Set<Shell>();
    const root = this.#build(value.root, previous, next, new Set(), moves, fresh);
    if (root.widget.parent !== this.#shellHost) {
      if (fresh.has(root)) this.#shellHost.child(root.widget);
      else moves.push(() => this.#shellHost.child(root.widget));
    }
    // Auto-hidden panels whose content exists get (or keep) a slide-out; one
    // built this render is attached empty now and filled in phase 2.
    for (const side of DOCK_SIDES) {
      for (const panel of value.autoHide[side]) {
        const entry = this.#panels.get(panel);
        if (!entry?.built) continue;
        const shell = this.#pinned.get(panel);
        if (shell) this.#placePinned(shell, side, autoHideExtent(value, panel));
        else moves.push(this.#buildPinned(panel, side, autoHideExtent(value, panel)));
      }
    }
    // Floating panels whose tool window is up move into it. Until that window
    // exists, stage the live host in the float hold (attached, not
    // display:none) so a restored float keeps scroll, focus, and caret.
    for (const entry of value.floating) {
      const shell = this.#floats.get(entry.panel);
      const panelEntry = this.#panels.get(entry.panel);
      if (shell?.body)
        moves.push(() => {
          this.#placeFloating(shell);
        });
      else if (panelEntry?.built) {
        moves.push(() => {
          if (panelEntry.host.parent !== this.#floatHold) this.#floatHold.child(panelEntry.host);
        });
      }
    }
    if (moves.length) {
      this.flush();
      for (const move of moves) move();
    }

    // A closed panel's content is parked (hidden, alive) before the frame
    // that held it is disposed.
    for (const entry of this.#panels.values()) {
      const id = entry.spec.id;
      const held =
        isPanelVisible(value, id) ||
        (autoHideSideOf(value, id) && this.#pinned.has(id)) ||
        floatingOf(value, id) !== null;
      if (entry.built && !held && entry.host.parent !== this.#park) this.#park.child(entry.host);
    }
    // Back from the phone layout: its content has moved into the arrangement.
    this.#disposePhone();
    const kept = new Set(next.values());
    for (const shell of previous.values()) {
      if (kept.has(shell)) continue;
      if (shell.kind === "tabs") shell.widget.releaseTools();
      if (shell.kind !== "center") shell.widget.dispose();
    }
    this.#shells = next;
    for (const shell of this.#pinned.values()) {
      if (autoHideSideOf(value, shell.panel)) continue;
      if (this.#flyout?.panel === shell.panel) this.#closeFlyout({ animate: false });
      this.#pinned.delete(shell.panel);
      shell.frame.releaseTools();
      shell.container.dispose();
    }
    this.#syncStrips(value);
    this.#syncFloats(value);
  }

  // ── Phone layout ──────────────────────────────────────────────────────────
  //
  // Narrower than a phone, every open panel — docked, auto-hidden or
  // floating — is a tab of one screen, and the center is the next screen:
  // SplitView's "drill", so the bars, Escape and a drilled split inside the
  // center (Mail's list over its reader) behave as a ListDetail's do. The
  // arrangement is left as it is; the desktop one comes back when the layout
  // is wide again. Content moves between the two, never rebuilt.

  #renderPhone(value: DockLayoutValue, entering: boolean): void {
    phoneDbg("render", entering ? "entering" : "update");
    const panels = phonePanels(value).filter((id) => this.#panels.has(id));
    const phone = this.#phone ?? this.#buildPhone();
    const key = panels.join("\u0000");
    let stale: DockPanelFrame | null = null;
    if (key !== phone.key) {
      stale = phone.frame;
      const kept = stale?.activePanel();
      const active =
        kept !== undefined && panels.includes(kept) ? kept : phoneActivePanel(value, panels);
      phone.frame = active === null ? null : this.#buildPhoneFrame(panels, active);
      phone.key = key;
      if (phone.frame) phone.panels.child(phone.frame);
    }
    if (phone.split.parent !== this.#shellHost) this.#shellHost.child(phone.split);
    // Moved once both ends are live, as the desktop render's moves are.
    this.flush();
    const frame = phone.frame;
    if (frame) this.#syncPanes(frame, panels);
    if (this.#centerSlot.parent !== phone.center) phone.center.child(this.#centerSlot);
    for (const entry of this.#panels.values()) {
      if (entry.built && !panels.includes(entry.spec.id) && entry.host.parent !== this.#park)
        this.#park.child(entry.host);
    }
    if (entering) this.#disposeDesktop();
    if (stale) {
      stale.releaseTools();
      stale.dispose();
    }
    phone.split.showA(panels.length > 0);
    this.#syncStrips(value);
    this.#syncFloats(value);
    this.#syncPhoneLabels();
    this.#wirePanelPicks();
  }

  #buildPhone(): PhoneShell {
    const panels = new Box().flexCol().items("stretch").grow().minW(0).minH(0);
    const center = new Box().flexCol().items("stretch").grow().minW(0).minH(0);
    const split = new SplitView(panels, center, { mobileBehavior: "drill" })._forceCompact(true);
    split._setCompactPane(this.#phoneStart === "center" ? "b" : "a");
    this.#phone = { split, panels, center, frame: null, key: "" };
    return this.#phone;
  }

  /** The panels screen: the open panels as tabs, each closable. No pushpin
   *  and no drag: a phone has no edges to pin to or windows to float in. */
  #buildPhoneFrame(panels: readonly string[], active: string): DockPanelFrame {
    const items = panels.map((id) => {
      const spec = this.#panels.get(id)?.spec;
      const entry = id === active ? this.#entry(id) : this.#panels.get(id);
      return {
        id,
        title: spec?.title ?? id,
        icon: spec?.icon,
        closable: spec?.closable,
        tools: entry?.tools ?? [],
        menu: spec?.menu,
      };
    });
    const frame = new DockPanelFrame(items, active)
      .onActivate((panel) => {
        this.#phoneActivate(frame, panel);
      })
      .onClose((panel) => this.close(panel));
    return frame;
  }

  #phoneActivate(frame: DockPanelFrame, panel: string): void {
    phoneDbg("activate", panel);
    const entry = this.#entry(panel);
    frame.setActivePanel(panel);
    if (entry) frame.setItemTools(panel, entry.tools ?? []);
    this.#syncPanes(frame, phonePanels(this.value()));
    this.#syncPhoneLabels();
    this.#wirePanelPicks();
  }

  /** `show(id)` on a phone: the panels screen, with `id` in front. */
  #phoneShow(id: string): void {
    phoneDbg("show", id);
    const phone = this.#phone;
    if (!phone) return;
    if (phone.frame && phone.frame.activePanel() !== id) this.#phoneActivate(phone.frame, id);
    phone.split._setCompactPane("a");
  }

  /** A pick in a panel's list, tree or sidebar opens it in the center. */
  #phoneToCenter(): void {
    const compact = untrack(() => this.#compact.get());
    phoneDbg("pick", compact ? "to center" : "not a phone");
    if (!compact) return;
    this.#phone?.split._setCompactPane("b");
  }

  #wirePanelPicks(): void {
    for (const entry of this.#panels.values()) {
      if (!entry.built) continue;
      const wired = wirePicks(
        entry.host,
        this.#pickWired,
        () => {
          this.#phoneToCenter();
        },
        true,
      );
      phoneDbg("wire", entry.spec.id, wired, "new lists");
    }
  }

  /** The bars' text: the back bar names the panel shown (unless the program
   *  names it), the forward bar the work area (else the window's title). */
  #syncPhoneLabels(): void {
    const phone = this.#phone;
    if (!phone) return;
    const active = phone.frame?.activePanel() ?? null;
    const title = active === null ? "" : (this.#panels.get(active)?.spec.title ?? active);
    const back = untrack(() => this.#backLabel.get());
    phone.split.backLabel(back || title || "Back");
    const center = untrack(() => this.#centerLabel.get());
    const win = this.#ownerWindow();
    const titled = win ? untrack(() => win.getTitle()) : "";
    phone.split._forwardLabel(center || titled || "Next");
  }

  /** Leaving the desktop arrangement for the phone's: its frames, splits and
   *  slide-outs go (their content has moved into the phone's). */
  #disposeDesktop(): void {
    this.#closeFlyout({ animate: false });
    for (const shell of this.#shells.values())
      if (shell.kind === "tabs") shell.widget.releaseTools();
    for (const shell of this.#shells.values()) if (shell.kind !== "center") shell.widget.dispose();
    this.#shells = new Map();
    for (const shell of this.#pinned.values()) {
      shell.frame.releaseTools();
      shell.container.dispose();
    }
    this.#pinned.clear();
  }

  #disposePhone(): void {
    const phone = this.#phone;
    if (!phone) return;
    this.#phone = null;
    phone.frame?.releaseTools();
    phone.split.dispose();
  }

  /** Reuse order: the same node object (an untouched subtree, kept whole);
   *  then a live shell of the same shape — a frame over the same panels, a
   *  split over the same child widgets — so an activated tab or a resized
   *  split is adopted in place; only then a new shell, into which retained
   *  children are MOVED. */
  #build(
    node: DockTree,
    previous: Map<DockTree, Shell>,
    next: Map<DockTree, Shell>,
    claimed: Set<Shell>,
    moves: (() => void)[],
    fresh: Set<Shell>,
  ): Shell {
    const cached = previous.get(node);
    if (cached && !claimed.has(cached)) {
      this.#keep(cached, previous, next, claimed);
      return cached;
    }
    let shell: Shell | undefined;
    if (node.kind === "center") {
      shell = { kind: "center", node, widget: this.#centerSlot };
    } else if (node.kind === "tabs") {
      const panels = node.panels.join("\u0000");
      for (const candidate of previous.values()) {
        if (candidate.kind !== "tabs" || claimed.has(candidate)) continue;
        if (candidate.node.panels.join("\u0000") !== panels) continue;
        candidate.node = node;
        if (node.active !== candidate.widget.activePanel()) {
          const entry = this.#entry(node.active);
          if (entry) candidate.widget.setItemTools(node.active, entry.tools ?? []);
        }
        candidate.widget.setActivePanel(node.active);
        this.#syncPanes(candidate.widget, node.panels);
        shell = candidate;
        break;
      }
      if (!shell) {
        const frame = this.#buildFrame(node);
        shell = { kind: "tabs", node, widget: frame };
        fresh.add(shell);
        moves.push(() => {
          this.#syncPanes(frame, node.panels);
        });
      }
    } else {
      const children = node.children.map((child) =>
        this.#build(child, previous, next, claimed, moves, fresh),
      );
      const widgets = children.map((child) => child.widget);
      for (const candidate of previous.values()) {
        if (candidate.kind !== "split" || claimed.has(candidate)) continue;
        if (!adoptSplitShell(candidate, node, widgets, DOCK_SIZE_POLICY)) continue;
        shell = candidate;
        break;
      }
      if (!shell) {
        // A shell built this render has no state to lose; a retained one
        // moves only once its slot is live.
        shell = createSplitShell(node, this.#splitShell, (slot, index) => {
          const child = requiredItem(children, index);
          if (fresh.has(child)) slot.child(child.widget);
          else moves.push(() => slot.child(child.widget));
        });
        fresh.add(shell);
      }
    }
    claimed.add(shell);
    next.set(node, shell);
    return shell;
  }

  /** A cached subtree is identical all the way down: carry it over whole. */
  #keep(
    shell: Shell,
    previous: Map<DockTree, Shell>,
    next: Map<DockTree, Shell>,
    claimed: Set<Shell>,
  ): void {
    claimed.add(shell);
    next.set(shell.node, shell);
    if (shell.node.kind !== "split") return;
    for (const child of shell.node.children) {
      const childShell = previous.get(child);
      if (childShell) this.#keep(childShell, previous, next, claimed);
    }
  }

  #entry(id: string): PanelEntry | undefined {
    const entry = this.#panels.get(id);
    if (entry && !entry.built) {
      entry.built = true;
      // Content is built once and lives as long as the layout, so it gets a
      // reactive scope of its own. Built under whatever owner asked for it (a
      // render pass), its computeds and effects would be disposed the next
      // time that pass re-ran — a float or re-dock — leaving a mounted panel
      // that no longer reacts.
      entry.tools = entry.spec.headerTools ?? [];
      if (entry.spec.content) entry.host.child(entry.spec.content);
      else this.#askContent(id, entry);
    }
    return entry;
  }

  /** Ask for a lazy panel's content: at once when it first shows, or —
   *  for a panel that showed before `onPanelNeeded` was given (the layout
   *  still being declared, the caller's variable not yet assigned) — after
   *  the current turn. */
  #askContent(id: string, entry: PanelEntry, later = false): void {
    if (this.#asksHeld) {
      this.#heldAsks.add(id);
      return;
    }
    if (entry.asked || !this.#onPanelNeeded.get()) return;
    entry.asked = true;
    const ask = () => {
      if (this.lifecycle === "disposed" || entry.host.childNodes.length) return;
      // Its own reactive scope, stored on the entry so it travels if the
      // panel transfers to another window's DockLayout.
      root((dispose) => {
        entry.disposeScope = dispose;
        this.#onPanelNeeded.get()?.(id);
      });
    };
    if (later) queueMicrotask(ask);
    else ask();
  }

  #buildFrame(node: DockTabs): DockPanelFrame {
    const items = node.panels.map((id) => {
      const spec = this.#panels.get(id)?.spec;
      // Tools are only materialized with the content, on first showing.
      const entry = id === node.active ? this.#entry(id) : this.#panels.get(id);
      return {
        id,
        title: spec?.title ?? id,
        icon: spec?.icon,
        closable: spec?.closable,
        tools: entry?.tools ?? [],
        menu: spec?.menu,
      };
    });
    const frame = new DockPanelFrame(items, node.active)
      .onActivate((panel) => {
        const entry = this.#entry(panel);
        if (entry) frame.setItemTools(panel, entry.tools ?? []);
        this.#syncPanes(frame, node.panels);
        this.#apply((value) => activatePanel(value, panel));
      })
      .onClose((panel) => this.close(panel))
      .onPin((panel) => this.pin(panel))
      .onReorder((panel, index) => {
        const path = pathOfPanel(this.value().root, panel);
        if (path) this.#apply((value) => reorderTab(value, path, panel, index));
      })
      .onMenu((panel, x, y) => {
        this.#openPanelMenu(panel, x, y);
      })
      .onGrip((sample) => {
        this.#onGrip(sample);
      });
    // The panels' content is adopted in the render's second phase.
    return frame;
  }

  /** Inactive panes stay laid out but invisible, so a scrolled list or a
   *  half-typed field is still there when its tab comes back. */
  #syncPanes(frame: DockPanelFrame, panels: readonly string[]): void {
    for (const id of panels) {
      const entry = this.#panels.get(id);
      if (!entry?.built) continue;
      if (entry.host.parent !== frame.body) frame.body.child(entry.host);
      const showing = id === frame.activePanel();
      entry.host
        .visibility(showing ? "visible" : "hidden")
        .pointerEvents(showing ? "auto" : "none");
    }
  }

  /** Slide-out floor for `side`: the panel's declared minimum on that axis,
   *  and never below the global dock floor. */
  #autoHideMin(panel: string, side: DockSide): number {
    const spec = this.#panels.get(panel)?.spec;
    const declared = (side === "left" || side === "right" ? spec?.minWidth : spec?.minHeight) ?? 0;
    return Math.max(DOCK_MIN_PX, declared);
  }

  #minExtent(node: DockTree, axis: "x" | "y"): number {
    if (node.kind === "center") return CENTER_MIN_PX;
    if (node.kind === "tabs") {
      const declared = node.panels.map((id) => {
        const spec = this.#panels.get(id)?.spec;
        return (axis === "x" ? spec?.minWidth : spec?.minHeight) ?? 0;
      });
      return Math.max(DOCK_MIN_PX, ...declared);
    }
    const parts = node.children.map((child) => this.#minExtent(child, axis));
    return node.axis === axis ? parts.reduce((sum, part) => sum + part, 0) : Math.max(...parts);
  }

  #pathOf(target: DockTree): DockPath | null {
    const find = (node: DockTree, path: number[]): DockPath | null => {
      if (node === target) return path;
      if (node.kind !== "split") return null;
      for (let i = 0; i < node.children.length; i++) {
        const found = find(requiredItem(node.children, i), [...path, i]);
        if (found) return found;
      }
      return null;
    };
    return find(this.value().root, []);
  }

  // ── Auto-hide ─────────────────────────────────────────────────────────────

  #buildStrip(side: DockSide): Box {
    const vertical = side === "left" || side === "right";
    const stripPx = STRIP_PX;
    const strip = widgetKernel(new Box().flexNone().gap(2).background(buttonColor()))
      .semantics({ role: "toolbar", label: `Auto-hidden panels, ${side} edge` })
      .hidden();
    if (vertical) strip.flexCol().items("stretch").w(stripPx).padY(4);
    else strip.flexRow().items("stretch").h(stripPx).padX(4);
    const edge = foregroundColor(0.15);
    if (side === "left") strip.borderRight(edge);
    else if (side === "right") strip.borderLeft(edge);
    else if (side === "top") strip.borderBottom(edge);
    else strip.borderTop(edge);
    return strip;
  }

  /** Rebuild a strip's tabs when its panel list changes; hide it when empty. */
  #syncStrips(value: DockLayoutValue): void {
    // A phone has no edge strips: its auto-hidden panels are tabs too.
    const phone = untrack(() => this.#compact.get());
    for (const side of DOCK_SIDES) {
      const panels = phone ? [] : value.autoHide[side];
      const key = panels.join("\u0000");
      if (key === this.#stripKeys[side]) continue;
      this.#stripKeys[side] = key;
      const strip = this.#strips[side];
      for (const child of strip.childNodes.slice()) child.dispose();
      for (const panel of panels) {
        const tab = this.#buildStripTab(panel, side);
        this.#stripTabs.set(panel, tab);
        strip.child(tab);
      }
      strip.hidden(!panels.length);
    }
    for (const [panel, tab] of this.#stripTabs) {
      if (tab.lifecycle === "disposed" || !autoHideSideOf(value, panel)) {
        if (this.#stripTabs.get(panel) === tab) this.#stripTabs.delete(panel);
      }
    }
  }

  #buildStripTab(panel: string, side: DockSide): Box {
    const spec = this.#panels.get(panel)?.spec;
    const title = spec?.title ?? panel;
    const vertical = side === "left" || side === "right";
    const label = new Text(title).style("inline").size(12).nowrap();
    if (vertical) label.verticalText();
    const tab = widgetKernel(
      widgetKernel(
        new Box()
          .inlineFlex()
          .items("center")
          .gap(4)
          .flexNone()
          .cursor("pointer")
          .noSelect()
          .foreground(foregroundColor(0.75)),
      )
        .semantics({ role: "button", label: title, focusable: true, tabIndex: 0 })
        .hover(new Style().background(foregroundColor(0.08)).foreground(foregroundColor()))
        .bindSelected(computed(() => this.#openPanel.get() === panel))
        .selectedStyle(new Style().background(accentColor(0.15)).foreground(foregroundColor()))
        .onClick(() => {
          const open = this.#flyout;
          if (open?.panel === panel && open.sticky) this.#closeFlyout({ restoreFocus: false });
          else this.#openFlyout(panel, "click");
        }),
    )
      .onKeyEvent((event) => {
        if (event.kind !== "down" || (event.key !== "Enter" && event.key !== " ")) return;
        // A hover-shown slide-out is not sticky. Enter pins it open (and
        // focuses it), matching a click; only a second press toggles it shut.
        const open = this.#flyout;
        if (open?.panel === panel && open.sticky) this.#closeFlyout({ restoreFocus: true });
        else this.#openFlyout(panel, "key");
        return { type: "consume" };
      })
      .onHoverChange((hovered) => {
        if (this.#isCoarse()) return;
        this.#cancelHover();
        if (hovered) {
          if (this.#flyout?.panel !== panel) {
            this.#later(HOVER_OPEN_MS, () => {
              this.#openFlyout(panel, "hover");
            });
          }
        } else this.#closeUnlessSticky();
      });
    const touchSized = this.#isCoarse();
    if (vertical)
      tab
        .flexCol()
        .padY(touchSized ? 10 : 6)
        .padX(touchSized ? 4 : 2);
    else tab.padX(touchSized ? 10 : 6).padY(touchSized ? 4 : 2);
    if (spec?.icon) tab.child(new Icon(spec.icon).w(12).h(12));
    tab.child(label);
    return tab;
  }

  /** Build an auto-hidden panel's slide-out, attached (closed) to the stage.
   *  Returns the phase-2 move that brings the retained content in. */
  #buildPinned(panel: string, side: DockSide, extent: number): () => void {
    const entry = requiredValue(
      this.#panels.get(panel),
      "dock-layout.ts: expected this.#panels.get(panel)",
    );
    const spec = entry.spec;
    const frame = new DockPanelFrame(
      [
        {
          id: panel,
          title: spec.title,
          icon: spec.icon,
          closable: spec.closable,
          tools: entry.tools ?? [],
          menu: spec.menu,
        },
      ],
      panel,
    )
      .autoHidden()
      .onPin((id) => this.unpin(id))
      .onClose((id) => this.close(id))
      .onMenu((id, x, y) => {
        this.#openPanelMenu(id, x, y);
      })
      .onGrip((sample) => {
        this.#onGrip(sample);
      });
    const container = widgetKernel(
      widgetKernel(
        new Box()
          .absolute()
          .z(10)
          .items("stretch")
          .background(buttonColor())
          .shadow(foregroundColor(0.3), 0, 0, 10),
      )
        .semantics({ role: "group", label: spec.title, focusable: true, tabIndex: -1 })
        .visibility("hidden")
        .pointerEvents("none")
        .onPointer((event) => {
          // A press inside a hover-shown slide-out keeps it open.
          if (event.phase === "down" && this.#flyout?.panel === panel) this.#flyout.sticky = true;
        })
        .onHoverChange((hovered) => {
          this.#cancelHover();
          if (!hovered) this.#closeUnlessSticky();
        }),
    ).onOutsidePressEvent((event) => {
      if (this.#flyout?.panel !== panel) return;
      const tab = this.#stripTabs.get(panel);
      if (tab && event.targetWidgets.includes(tab.id)) return;
      this.#closeFlyout({ restoreFocus: false });
    });
    const shell: PinnedShell = {
      panel,
      side,
      container,
      frame,
      divider: null,
      extent,
    };
    this.#pinned.set(panel, shell);
    this.#placePinned(shell, side, extent);
    this.#stage.child(container);
    return () => {
      frame.body.child(entry.host);
      const open = this.#flyout?.panel === panel;
      entry.host.visibility(open ? "visible" : "hidden").pointerEvents(open ? "auto" : "none");
    };
  }

  /** Anchor a slide-out to its edge of the stage, divider on the inner side.
   *  The extent is at least the panel's declared minimum, so a default or a
   *  saved size from before that floor cannot open the flyout smaller. */
  #placePinned(shell: PinnedShell, side: DockSide, extent: number): void {
    const { container, frame } = shell;
    const vertical = side === "left" || side === "right";
    const axis = vertical ? "x" : "y";
    const moved = shell.side !== side || !shell.divider;
    const min = this.#autoHideMin(shell.panel, side);
    const size = Math.max(extent, min);
    shell.side = side;
    shell.extent = size;
    widgetKernel(container).layout({
      left: side === "right" ? undefined : px(0),
      right: side === "left" ? undefined : px(0),
      top: side === "bottom" ? undefined : px(0),
      bottom: side === "top" ? undefined : px(0),
      width: vertical ? px(size) : undefined,
      height: vertical ? undefined : px(size),
    });
    if (moved) {
      if (vertical) container.flexRow();
      else container.flexCol();
      container.items("stretch");
      if (shell.divider?.axis !== axis) {
        shell.divider?.handle.dispose();
        shell.divider = this.#buildFlyoutDivider(shell.panel, axis);
      }
      const handle = shell.divider.handle;
      const before = side === "right" || side === "bottom";
      container.children(before ? [handle, frame] : [frame, handle]);
    }
    requiredValue(shell.divider, "dock-layout.ts: expected shell.divider").value(
      size,
      min,
      undefined,
    );
    if (size !== extent) this.#apply((value) => resizeAutoHide(value, shell.panel, size));
  }

  #buildFlyoutDivider(panel: string, axis: "x" | "y"): SplitDivider & { axis: "x" | "y" } {
    let start = 0;
    const shell = () => this.#pinned.get(panel);
    const resize = (delta: number) => {
      const pinned = shell();
      if (!pinned) return;
      const stage = this.#stage.measure();
      const room = pinned.side === "left" || pinned.side === "right" ? stage.width : stage.height;
      const sign = pinned.side === "right" || pinned.side === "bottom" ? -1 : 1;
      const extent = Math.round(
        Math.max(
          this.#autoHideMin(panel, pinned.side),
          Math.min(room - STRIP_PX * 2, start + sign * delta),
        ),
      );
      this.#placePinned(pinned, pinned.side, extent);
    };
    const divider = createSplitDivider({
      axis,
      color: accentColor(0.3),
      hoverColor: accentColor(0.6),
      label: "Resize panel",
      onDragStart: () => {
        start = shell()?.extent ?? 0;
      },
      onDragMove: (delta) => {
        resize(delta);
      },
      onKey: (key, big) => {
        // A key step is pointer travel: "lower" moves the divider left/up.
        start = shell()?.extent ?? 0;
        const stride = big ? 80 : 8;
        resize(key === "lower" ? -stride : key === "upper" ? stride : key === "home" ? -1e6 : 1e6);
      },
      onCommit: () => {
        const pinned = shell();
        if (pinned) this.#apply((value) => resizeAutoHide(value, panel, pinned.extent));
      },
    });
    return { ...divider, axis };
  }

  #later(ms: number, run: () => void): void {
    this.#cancelHover();
    const scheduler = this.environment?.services.scheduler;
    if (!scheduler) return;
    this.#hoverTimer = scheduler.delay(ms, () => {
      this.#hoverTimer = null;
      run();
    });
  }

  #cancelHover(): void {
    this.#hoverTimer?.();
    this.#hoverTimer = null;
  }

  #closeUnlessSticky(): void {
    if (this.#flyout && !this.#flyout.sticky) {
      this.#later(HOVER_CLOSE_MS, () => {
        if (this.#flyout && !this.#flyout.sticky) this.#closeFlyout({ restoreFocus: false });
      });
    }
  }

  /** Slide an auto-hidden panel out. `hover` shows it until the pointer
   *  leaves; anything else keeps it until an outside press, Escape, or its
   *  tab. `key` also moves focus into it. */
  #openFlyout(panel: string, how: "hover" | "click" | "key" | "command"): void {
    this.#cancelHover();
    const value = untrack(() => this.#displayedValue());
    if (!autoHideSideOf(value, panel)) return;
    if (this.#flyout?.panel === panel) {
      if (how !== "hover") this.#flyout.sticky = true;
      if (how === "key" || how === "command") this.#pinned.get(panel)?.container.focus();
      return;
    }
    this.#closeFlyout({ animate: false });
    const entry = this.#entry(panel);
    if (!entry) return;
    if (!this.#pinned.has(panel)) {
      const side = requiredValue(
        autoHideSideOf(value, panel),
        "dock-layout.ts: expected autoHideSideOf(value, panel)",
      );
      const move = this.#buildPinned(panel, side, autoHideExtent(value, panel));
      this.flush();
      move();
    }
    const shell = requiredValue(
      this.#pinned.get(panel),
      "dock-layout.ts: expected this.#pinned.get(panel)",
    );
    this.#flyout = { panel, sticky: how !== "hover", releaseEscape: null };
    this.#openPanel.set(panel);
    this.#stage.clip();
    // While open the slide-out is a tab stop, so Tab from it walks into its
    // content instead of restarting at the window's first stop.
    widgetKernel(
      widgetKernel(shell.container.visibility("visible").pointerEvents("auto")).semantics({
        tabIndex: 0,
      }),
    ).interactions({ outsidePress: true });
    entry.host.visibility("visible").pointerEvents("auto");
    if (this.environment) {
      const flyout = this.#flyout;
      flyout.releaseEscape = this.environment.services.keyboard.push(
        "dock-flyout",
        (event) => {
          if (event.kind !== "down" || event.key !== "Escape" || this.#flyout !== flyout) return;
          this.#closeFlyout({ restoreFocus: true });
          return true;
        },
        { tier: "transient" },
      );
      shell.container.enter(this.#offstage(shell), SLIDE_MS);
    }
    if (how === "key" || how === "command") shell.container.focus();
  }

  #offstage(shell: PinnedShell): MotionFrame {
    const distance = shell.extent + 8;
    if (shell.side === "left") return { translateX: px(-distance) };
    if (shell.side === "right") return { translateX: px(distance) };
    if (shell.side === "top") return { translateY: px(-distance) };
    return { translateY: px(distance) };
  }

  #closeFlyout(options: { animate?: boolean; restoreFocus?: boolean } = {}): void {
    this.#cancelHover();
    if (!this.#flyout) {
      // The slide-out is already logically closed, but its exit may still be
      // translating it offstage. Snap that home before a reopen reads it.
      if (options.animate === false) this.#flyoutExit?.finish();
      return;
    }
    const flyout = this.#flyout;
    this.#flyout = null;
    this.#openPanel.set(null);
    flyout.releaseEscape?.();
    const shell = this.#pinned.get(flyout.panel);
    const host = this.#panels.get(flyout.panel)?.host;
    if (options.restoreFocus) {
      const tab = this.#stripTabs.get(flyout.panel);
      if (tab?.lifecycle === "mounted") tab.focus();
    }
    if (!shell || shell.container.lifecycle === "disposed") return;
    widgetKernel(shell.container).interactions({ outsidePress: false });
    const settle = () => {
      if (this.#flyoutExit?.panel === flyout.panel) this.#flyoutExit = null;
      if (this.#flyout?.panel === flyout.panel || shell.container.lifecycle === "disposed") return;
      widgetKernel(
        widgetKernel(shell.container)
          .paint({ motion: undefined })
          .visibility("hidden")
          .pointerEvents("none"),
      )
        .semantics({ tabIndex: -1 })
        .translate(0, 0);
      if (host && host.parent === shell.frame.body) host.visibility("hidden").pointerEvents("none");
      if (!this.#flyout) this.#stage.overflow("visible");
    };
    const reduced = this.environment?.services.preferences.read().reducedMotion ?? true;
    if (options.animate === false || reduced) {
      settle();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      settle();
    };
    this.#flyoutExit = { panel: flyout.panel, finish };
    void shell.container.exit(this.#offstage(shell), SLIDE_MS).then(finish);
  }

  // ── Drag to dock ──────────────────────────────────────────────────────────

  #onGrip(sample: DockPanelGrip): void {
    if (untrack(() => this.#compact.get())) return;
    if (sample.phase === "down") {
      this.#endDrag();
      let strip: Rect | null = null;
      if (sample.fromTab) {
        const path = pathOfPanel(this.value().root, sample.panel);
        const node = path ? nodeAt(this.value().root, path) : null;
        const shell = node ? this.#shells.get(node) : undefined;
        if (shell?.kind === "tabs") strip = shell.widget.tabStripRect();
      }
      this.#drag = {
        panel: sample.panel,
        pointerId: sample.pointerId,
        startX: sample.x,
        startY: sample.y,
        strip,
        size: FLOAT_DEFAULT,
        phase: "armed",
        rects: null,
        peerRects: new Map(),
        targetPeer: null,
        target: null,
        releaseEscape: null,
      };
      return;
    }
    const drag = this.#drag;
    if (!drag || drag.pointerId !== sample.pointerId) return;
    if (sample.phase === "cancel") {
      this.#endDrag();
      return;
    }

    if (drag.phase === "armed") {
      const far = Math.hypot(sample.x - drag.startX, sample.y - drag.startY) >= DRAG_THRESHOLD;
      // A tab reorders inside its own strip; the dock drag lifts on the way out.
      const lifted = far && !(drag.strip && inside(drag.strip, sample.x, sample.y, 2));
      if (lifted && sample.phase === "move") this.#beginDrag(drag);
    }
    if (drag.phase === "dragging") this.#trackDrag(drag, sample.x, sample.y);

    if (sample.phase === "up") {
      const dragging = drag.phase === "dragging";
      const target = dragging ? drag.target : null;
      const targetPeer = dragging ? drag.targetPeer : null;
      const floats = dragging && !target && this.#outside(drag.rects, sample.x, sample.y);
      const panel = drag.panel;
      const size = drag.size;
      this.#endDrag();
      if (target && targetPeer && this.#peer) targetPeer.adoptPanel(panel, target, this.#peer);
      else if (target) this.#apply((value) => dockPanel(value, panel, target));
      else if (floats) {
        this.float(panel, {
          x: sample.x - 30,
          y: sample.y - Math.round(FLOAT_TITLE_PX / 2),
          width: size.width,
          height: size.height + FLOAT_TITLE_PX,
        });
      }
    }
  }

  /** Released outside the layout, far enough to mean "tear it off". Only
   *  meaningful with a float host. */
  #outside(rects: DockHitRects | null, x: number, y: number): boolean {
    if (!rects || !this.#floatHost) return false;
    const { left, top, width, height } = rects.bounds;
    return (
      x < left - FLOAT_MARGIN ||
      y < top - FLOAT_MARGIN ||
      x > left + width + FLOAT_MARGIN ||
      y > top + height + FLOAT_MARGIN
    );
  }

  #measureRects(): DockHitRects {
    const root = this.value().root;
    return {
      bounds: toDockRect(this.measure()),
      center: toDockRect(this.#centerSlot.measure()),
      groups: groupsIn(root).flatMap(({ path, group }) => {
        const shell = this.#shells.get(group);
        return shell ? [{ path, rect: toDockRect(shell.widget.measure()) }] : [];
      }),
    };
  }

  #beginDrag(drag: DragState): void {
    drag.phase = "dragging";
    drag.rects = this.#measureRects();
    drag.peerRects.clear();
    for (const [peer, rects] of this.#measurePeerRects()) drag.peerRects.set(peer, rects);
    // A panel torn off opens at its group's size.
    const path = pathOfPanel(this.value().root, drag.panel);
    const group = path
      ? drag.rects.groups.find((entry) => entry.path.join(".") === path.join("."))
      : undefined;
    if (group && group.rect.width > 0 && group.rect.height > 0)
      drag.size = { width: group.rect.width, height: group.rect.height };
    this.#openGuides();
    if (this.environment) {
      drag.releaseEscape = this.environment.services.keyboard.push(
        "dock-drag",
        (event) => {
          if (event.kind !== "down" || event.key !== "Escape") return;
          if (this.#drag === drag) {
            drag.phase = "cancelled";
            drag.targetPeer = null;
            drag.target = null;
            this.#closeGuides();
          }
          return true;
        },
        { tier: "transient" },
      );
    }
  }

  #trackDrag(drag: DragState, x: number, y: number): void {
    const ownRects = drag.rects;
    if (!ownRects) return;
    const ownStrip = drag.strip !== null && inside(drag.strip, x, y, 2);
    let activeRects = ownRects;
    let activePeer: DockPeer | null = null;
    let showGuides = !ownStrip;
    if (this.#peer && this.#dragKey && hasWindowStack()) {
      const hovered = dockDrag(this.environment).peerAt(this.#dragKey, x, y);
      if (hovered === this.#peer) {
        activePeer = null;
        activeRects = ownRects;
        showGuides = !ownStrip;
      } else if (hovered) {
        activePeer = hovered;
        activeRects = this.#rectsForPeer(hovered, drag.peerRects);
        showGuides = true;
      } else {
        activePeer = null;
        showGuides = false;
      }
    }
    drag.targetPeer = activePeer;
    drag.target = showGuides ? hitTest(activeRects, x, y) : null;
    const tearing = !drag.target && this.#outside(ownRects, x, y);
    this.#paintGuides(activeRects, showGuides ? guidesAt(activeRects, x, y) : [], drag.target, {
      x,
      y,
      size: tearing ? drag.size : null,
    });
  }

  #endDrag(): void {
    const drag = this.#drag;
    if (!drag) return;
    this.#drag = null;
    drag.releaseEscape?.();
    this.#closeGuides();
  }

  // ── Guide overlay ─────────────────────────────────────────────────────────

  #openGuides(): void {
    if (this.#guides || !this.environment) return;
    const tint = new Box()
      .absolute()
      .background(accentColor(0.22))
      .border(accentColor(0.7))
      .hidden();
    const ghost = new Box()
      .absolute()
      .w(120)
      .h(72)
      .border(accentColor(0.9), 2, "dashed")
      .background(accentColor(0.08))
      .hidden();
    const surface = new Surface()
      .fixed()
      .inset(0)
      .noPointer()
      .z(Z_BANDS.dockGuide)
      .ariaHidden()
      .children([tint, ghost]);
    surface.open(this.environment);
    this.#guides = { surface, tint, ghost, buttons: new Map() };
  }

  /** Show `guides`, tint `target`'s drop area, and put the ghost by the
   *  pointer — window-sized when the drop would tear the panel off. */
  #paintGuides(
    rects: DockHitRects,
    guides: readonly { target: DropTarget; rect: DockRect }[],
    target: DropTarget | null,
    ghost: { x: number; y: number; size: { width: number; height: number } | null } | null,
  ): void {
    const overlay = this.#guides;
    if (!overlay) return;
    const wanted = new Set<string>();
    for (const guide of guides) {
      const key = targetKey(guide.target);
      wanted.add(key);
      let button = overlay.buttons.get(key);
      if (!button) {
        const zone = guide.target.kind === "group" ? guide.target.zone : guide.target.side;
        button = new Box()
          .absolute()
          .w(DOCK_GUIDE_SIZE)
          .h(DOCK_GUIDE_SIZE)
          .flexRow()
          .justify("center")
          .rounded(3)
          .border(accentColor(0.8))
          .shadow(accentColor(0.35), 0, 1, 4)
          .child(new Icon(GUIDE_ICON[zone]).w(16).h(16));
        overlay.buttons.set(key, button);
        overlay.surface.child(button);
      }
      const hot = target !== null && targetKey(target) === key;
      button
        .left(guide.rect.left)
        .top(guide.rect.top)
        .background(hot ? accentColor(0.55) : windowColor())
        .hidden(false);
    }
    for (const [key, button] of overlay.buttons) if (!wanted.has(key)) button.hidden();

    const area = target ? dropRect(rects, target) : null;
    if (area) {
      overlay.tint.left(area.left).top(area.top).w(area.width).h(area.height).hidden(false);
    } else overlay.tint.hidden();
    if (ghost) {
      const size = ghost.size ?? { width: 120, height: 72 };
      overlay.ghost
        .left(ghost.x + (ghost.size ? -30 : 10))
        .top(ghost.y + (ghost.size ? -Math.round(FLOAT_TITLE_PX / 2) : 10))
        .w(size.width)
        .h(size.height + (ghost.size ? FLOAT_TITLE_PX : 0))
        .hidden(false);
    } else overlay.ghost.hidden();
  }

  #closeGuides(): void {
    const overlay = this.#guides;
    if (!overlay) return;
    this.#guides = null;
    overlay.surface.close();
  }

  // ── Header menu ───────────────────────────────────────────────────────────

  #openPanelMenu(panel: string, x: number, y: number): void {
    if (!this.environment) return;
    openContextMenu(x, y, this.#panelMenuRows(panel), this.environment);
  }

  /** The header's right-click menu for one panel: the panel's own menu
   *  (`DockPanelSpec.menu`, which alone makes up its ⋯ menu), then Float
   *  (with a float host), Auto Hide or Dock, and Close. */
  #panelMenuRows(panel: string): MenuItem[] {
    const spec = this.#panels.get(panel)?.spec;
    if (!spec) return [];
    if (spec.menu) menuOpening(spec.menu);
    const own = spec.menu ? menuRows(spec.menu) : [];
    const standard = this.#standardPanelItems(panel, spec);
    return own.length && standard.length
      ? [...own, { separator: true }, ...standard]
      : [...own, ...standard];
  }

  #standardPanelItems(panel: string, spec: DockPanelSpec): MenuItem[] {
    const value = this.value();
    const compact = untrack(() => this.#compact.get());
    const items: MenuItem[] = [];
    if (!compact && this.#floatHost && !floatingOf(value, panel)) {
      items.push({
        label: "Float",
        iconName: "external-link",
        action: () => {
          this.float(panel);
        },
      });
    }
    if (!compact) {
      if (autoHideSideOf(value, panel)) {
        items.push({
          label: "Dock",
          iconName: "pin-sideways",
          action: () => {
            this.unpin(panel);
          },
        });
      } else if (isPanelVisible(value, panel)) {
        items.push({
          label: "Auto Hide",
          iconName: "pin",
          action: () => {
            this.pin(panel);
          },
        });
      }
    }
    if (spec.closable !== false) {
      items.push({
        label: "Close",
        iconName: "close",
        action: () => {
          this.close(panel);
        },
      });
    }
    return items;
  }

  // ── Floating tool windows ─────────────────────────────────────────────────

  #ownerWindow(): Window | null {
    for (let node = this.parent; node; node = node.parent) {
      if (node instanceof Window) return node;
    }
    return null;
  }

  /** Just below-right of where the panel is docked, or near the owner's middle. */
  #defaultFloatRect(panel: string): DockFloatRect {
    const path = pathOfPanel(this.value().root, panel);
    const node = path ? nodeAt(this.value().root, path) : null;
    const shell = node ? this.#shells.get(node) : undefined;
    const pinned = this.#pinned.get(panel);
    const rect =
      shell?.kind === "tabs"
        ? shell.widget.measure()
        : pinned && this.#openPanel.get() === panel
          ? pinned.container.measure()
          : null;
    if (rect && rect.width > 0 && rect.height > 0) {
      return {
        x: rect.left + 24,
        y: rect.top + 24,
        width: rect.width,
        height: rect.height + FLOAT_TITLE_PX,
      };
    }
    const bounds = this.lifecycle === "mounted" ? this.measure() : null;
    const cx = bounds ? bounds.left + bounds.width / 2 : 200;
    const cy = bounds ? bounds.top + bounds.height / 2 : 200;
    return {
      x: cx - FLOAT_DEFAULT.width / 2,
      y: cy - FLOAT_DEFAULT.height / 2,
      ...FLOAT_DEFAULT,
    };
  }

  /** Drop tool windows that have not opened yet. Reset and a mode switch
   *  replace the arrangement; applying the in-flight `floatPanel` afterwards
   *  would write that float into the replacement. */
  #abandonOpeningFloats(): void {
    const opening: FloatShell[] = [];
    for (const shell of this.#floats.values()) if (!shell.window) opening.push(shell);
    for (const shell of opening) {
      shell.closed = true;
      this.#floats.delete(shell.panel);
    }
  }

  /** Float a panel that is not floating yet: open its tool window first, and
   *  only once it is up move the panel into the value — so the content goes
   *  straight from its dock frame into the window, never through the park. */
  #beginFloat(panel: string, rect: DockFloatRect): void {
    if (this.#floats.has(panel)) return;
    this.#entry(panel);
    const epoch = this.value();
    this.#openFloat(
      panel,
      rect,
      epoch,
      () => {
        const shell = this.#floats.get(panel);
        if (!shell || shell.closed) return;
        this.#apply((value) => floatPanel(value, panel, rect));
      },
      true,
    );
  }

  /** Open (or re-open after a reload or mode switch) the tool windows the
   *  value lists, and close the ones it no longer does. */
  #syncFloats(given: DockLayoutValue): void {
    // A phone has no tool windows: its floating panels are tabs of its
    // panels screen, and float again when the layout is wide.
    const value = untrack(() => this.#compact.get()) ? { ...given, floating: [] } : given;
    for (const shell of this.#floats.values()) {
      if (floatingOf(value, shell.panel)) continue;
      if (shell.window) this.#closeFloat(shell);
      else if (pendingFloatSuperseded(shell.epoch, value, shell.panel)) {
        // Pinned, moved, or closed while the window was opening. Another
        // panel's float, a tab, or a splitter keeps this open alive: the
        // panel is not in `floating` until this open finishes.
        shell.closed = true;
        this.#floats.delete(shell.panel);
      }
    }
    if (!this.#floatHost || this.lifecycle !== "mounted") return;
    for (const entry of value.floating) {
      const shell = this.#floats.get(entry.panel);
      if (!shell) {
        const clamped = clampFloatRect(rectOf(entry), viewport());
        if (!sameRect(clamped, entry)) {
          // Persist the corrected rect, then let the re-render open it once.
          this.#apply((current) => moveFloating(current, entry.panel, clamped));
          return;
        }
        this.#openFloat(entry.panel, clamped, value, null, false);
      } else if (shell.window && !sameRect(shell.rect, entry)) {
        shell.rect = rectOf(entry);
        shell.window.setGeometry({
          left: entry.x,
          top: entry.y,
          width: entry.width,
          height: entry.height,
        });
      }
    }
  }

  #openFloat(
    panel: string,
    rect: DockFloatRect,
    epoch: DockLayoutValue,
    onReady: (() => void) | null,
    focus: boolean,
  ): void {
    const host = this.#floatHost;
    const owner = this.#ownerWindow();
    const spec = this.#panels.get(panel)?.spec;
    if (!host || !owner || !spec) return;
    const shell: FloatShell = {
      panel,
      window: null,
      body: null,
      toolRow: null,
      more: null,
      rect: rectOf(rect),
      epoch,
      host,
      disposers: [],
      closed: false,
    };
    this.#floats.set(panel, shell);
    host
      .open({
        owner,
        panel,
        title: spec.title,
        icon: spec.icon,
        rect: shell.rect,
        onClose: () => {
          if (this.#floats.get(panel) === shell) this.dock(panel);
        },
        onOwnerClose: () => {
          if (this.#floats.get(panel) === shell) this.#closeFloat(shell);
        },
        focus,
      })
      .then(
        (window) => {
          if (shell.closed || this.#floats.get(panel) !== shell || this.lifecycle === "disposed") {
            host.close(window);
            return;
          }
          const current = this.value();
          if (pendingFloatSuperseded(shell.epoch, current, panel)) {
            shell.closed = true;
            if (this.#floats.get(panel) === shell) this.#floats.delete(panel);
            host.close(window);
            return;
          }
          this.#wireFloat(shell, window);
          if (onReady && !floatingOf(this.value(), panel)) onReady();
          else if (floatingOf(this.value(), panel)) this.#placeFloating(shell);
          else this.#closeFloat(shell);
        },
        () => {
          if (this.#floats.get(panel) === shell) this.#floats.delete(panel);
        },
      );
  }

  /** Build the tool window's content: a slim tool row (the panel's header
   *  tools) over the body the panel's content lives in. */
  #wireFloat(shell: FloatShell, window: Window): void {
    shell.window = window;
    const body = new Box().relative().grow().minW(0).minH(0);
    const toolRow = new Box()
      .flexRow()
      .justify("end")
      .flexNone()
      .padX(4)
      .padY(1)
      .gap(1)
      .background(foregroundColor(0.03))
      .borderBottom(foregroundColor(0.1))
      .hidden();
    // A tool window has no header band, so a panel with its own menu rows
    // keeps their ⋯ at the end of the tool row.
    const panel = shell.panel;
    const menu = this.#panels.get(panel)?.spec.menu;
    if (menu) {
      shell.more = dockPanelMenuButton(menu);
      toolRow.child(shell.more);
    }
    window
      .flexCol()
      .items("stretch")
      .background(buttonColor())
      .minW(0)
      .minH(0)
      .children([toolRow, body]);
    // The empty frame is live before any content moves in (see #render).
    window.flush();
    shell.body = body;
    shell.toolRow = toolRow;
    shell.disposers.push(
      windowSystem(window).onFrameEvent((event) => {
        if (event.type === "drag-start") {
          this.#beginFloatDrag(panel, event.gesture.pointer.x, event.gesture.pointer.y);
        } else if (event.type === "drag-move") {
          const drag = this.#floatDrag;
          if (drag?.panel === panel)
            this.#trackFloatDrag(
              drag,
              drag.startX + event.gesture.delta.x,
              drag.startY + event.gesture.delta.y,
            );
        } else if (event.type === "drag-end") {
          const drag = this.#floatDrag;
          if (drag?.panel !== panel) return;
          const target = drag.cancelled ? null : drag.target;
          const targetPeer = drag.cancelled ? null : drag.targetPeer;
          this.#endFloatDrag();
          if (target && targetPeer && this.#peer) {
            targetPeer.adoptPanel(panel, target, this.#peer);
          } else if (target) {
            this.#apply((value) => dockFloating(value, panel, target, this.#mode_().defaultLayout));
          }
        } else if (event.type === "geometry-settled") {
          const rect = {
            x: event.frame.left,
            y: event.frame.top,
            width: event.frame.width,
            height: event.frame.height,
          };
          shell.rect = rectOf(rect);
          if (floatingOf(this.value(), panel)) {
            this.#apply((value) => moveFloating(value, panel, rect));
            shell.rect = rectOf(floatingOf(this.value(), panel) ?? rect);
          }
        }
      }),
    );
    window.onKey((event) => {
      if (event.key !== "Escape" || event.inText) return;
      this.dock(panel);
      event.consume();
    });
  }

  /** Move the panel's content and header tools into its tool window. */
  #placeFloating(shell: FloatShell): void {
    const body = shell.body;
    const window = shell.window;
    if (!body || !window || shell.closed) return;
    const entry = this.#entry(shell.panel);
    if (!entry) return;
    if (entry.host.parent !== body) body.child(entry.host);
    entry.host.visibility("visible").pointerEvents("auto");
    const tools = entry.tools ?? [];
    const toolRow = requiredValue(shell.toolRow, "dock-layout.ts: expected shell.toolRow");
    for (const tool of tools) {
      if (tool.parent !== toolRow)
        toolRow.insert(tool, toolRow.childNodes.length - (shell.more ? 1 : 0));
    }
    toolRow.hidden(!tools.length && !shell.more);
    // Adopt now, while the old frame still holds the content live.
    window.flush();
  }

  /** Close a tool window whose panel no longer floats. The content has
   *  already moved on (docked, pinned, or parked) in the render that got here;
   *  anything still inside is parked first so the window takes nothing with it. */
  #closeFloat(shell: FloatShell): void {
    if (shell.closed) return;
    shell.closed = true;
    if (this.#floats.get(shell.panel) === shell) this.#floats.delete(shell.panel);
    if (this.#floatDrag?.panel === shell.panel) this.#endFloatDrag();
    for (const dispose of shell.disposers.splice(0)) dispose();
    const window = shell.window;
    if (!window) return;
    const entry = this.#panels.get(shell.panel);
    if (entry && shell.body?.contains(entry.host) && this.lifecycle !== "disposed") {
      this.#park.child(entry.host);
    }
    for (const tool of entry?.tools ?? []) {
      if (tool.parent === shell.toolRow)
        requiredValue(shell.toolRow, "dock-layout.ts: expected shell.toolRow").remove(tool);
    }
    if (window.lifecycle === "mounted") window.onKey(null);
    if (this.lifecycle !== "disposed") this.flush();
    shell.host.close(window);
  }

  #beginFloatDrag(panel: string, x: number, y: number): void {
    this.#endFloatDrag();
    if (this.lifecycle !== "mounted") return;
    const floatWin = this.#floats.get(panel)?.window;
    const drag: FloatDragState = {
      panel,
      startX: x,
      startY: y,
      excludeFrameId: floatWin ? String(windowSystem(floatWin).frameId()) : undefined,
      rects: this.#measureRects(),
      peerRects: this.#measurePeerRects(),
      targetPeer: null,
      target: null,
      cancelled: false,
      releaseEscape: null,
    };
    this.#floatDrag = drag;
    this.#openGuides();
    if (this.environment) {
      drag.releaseEscape = this.environment.services.keyboard.push(
        "dock-float-drag",
        (event) => {
          if (event.kind !== "down" || event.key !== "Escape" || this.#floatDrag !== drag) return;
          drag.cancelled = true;
          drag.targetPeer = null;
          drag.target = null;
          this.#closeGuides();
          return true;
        },
        { tier: "transient" },
      );
    }
  }

  /** The compass shows while the pointer is over this layout or a same-key peer. */
  #trackFloatDrag(drag: FloatDragState, x: number, y: number): void {
    if (drag.cancelled) return;
    let activeRects = drag.rects;
    let activePeer: DockPeer | null = null;
    let over = false;
    if (this.#peer && this.#dragKey && hasWindowStack()) {
      const hovered = dockDrag(this.environment).peerAt(this.#dragKey, x, y, drag.excludeFrameId);
      if (hovered === this.#peer) {
        activePeer = null;
        activeRects = drag.rects;
        over = true;
      } else if (hovered) {
        activePeer = hovered;
        activeRects = this.#rectsForPeer(hovered, drag.peerRects);
        over = true;
      }
    } else {
      const { bounds } = drag.rects;
      over =
        x >= bounds.left &&
        x < bounds.left + bounds.width &&
        y >= bounds.top &&
        y < bounds.top + bounds.height;
    }
    drag.targetPeer = activePeer;
    drag.target = over ? hitTest(activeRects, x, y) : null;
    this.#paintGuides(activeRects, over ? guidesAt(activeRects, x, y) : [], drag.target, null);
  }

  #endFloatDrag(): void {
    const drag = this.#floatDrag;
    if (!drag) return;
    this.#floatDrag = null;
    drag.releaseEscape?.();
    this.#closeGuides();
  }
}
