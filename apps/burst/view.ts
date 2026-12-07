// Burst body view — the toolkit tree for one Burst window. Tools, Properties
// and Layers are DockLayout panels the user can re-dock, tab, auto-hide to an
// edge strip (the header pushpin), float, close and reopen (View, in the
// document menu) — a tool palette is a dock panel in an app that already has
// dock panels. Burst uses no named dock modes: symbol editing wants
// the same two panels as the document, so a second arrangement would only be
// a demo. The document sits on the toolkit `Artboard` (Brush's sunken,
// scrolling client area with right/bottom/corner handles); its size is the
// model's scaled by the active zoom, and a handle drag reports proposals the
// driver commits. The canvas accepts closed SVG scene values and emits semantic
// interaction samples; its native SVG and text editor stay private to the
// renderer.

import {
  Artboard,
  Button,
  Box,
  Color,
  ColorPicker,
  DockLayout,
  Menu,
  closePanel,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  StatusBar,
  ShareStatus,
  ToolPalette,
  VectorCanvas,
  signal,
  computed,
  effect,
  accentColor as accent,
  autoLength,
  foregroundColor as fg,
  windowColor as bgWindow,
  type ArtboardResize,
  type EditOperation,
  type ShareStatusInfo,
  type ToolPaletteItem,
  type Widget,
  type Window,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { liveMenu } from "../../sdk/gui/menu.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { Command } from "../../sdk/gui/commands.ts";

// Tool ids match setTool names; grouped in the classic Macromedia Fireworks
// toolbox order (Select, Vector, Web/Color, View). The shortcuts are the
// `burst.tool-<id>` commands' plain-letter chords; the palette only shows them.
const SELECT_TOOLS: ToolPaletteItem[] = [
  { id: "select", icon: "cursor", label: "Select", shortcut: "V" },
  { id: "subselect", icon: "node", label: "Subselect / Edit points", shortcut: "A" },
];
const VECTOR_TOOLS: ToolPaletteItem[] = [
  { id: "rect", icon: "square", label: "Rectangle", shortcut: "R" },
  { id: "ellipse", icon: "circle", label: "Ellipse", shortcut: "O" },
  { id: "polygon", icon: "star", label: "Star / Polygon", shortcut: "S" },
  { id: "line", icon: "minus", label: "Line", shortcut: "L" },
  { id: "pen", icon: "pen-square", label: "Pen", shortcut: "P" },
  { id: "text", icon: "text-box", label: "Text", shortcut: "T" },
];
const WEB_COLOR_TOOLS: ToolPaletteItem[] = [
  { id: "slice", icon: "scissors", label: "Slice (web export region)", shortcut: "K" },
  { id: "eyedropper", icon: "paint-eyedropper", label: "Eyedropper", shortcut: "I" },
];
const VIEW_TOOLS: ToolPaletteItem[] = [
  { id: "hand", icon: "hand", label: "Hand (pan)", shortcut: "H" },
  { id: "zoom", icon: "search", label: "Zoom", shortcut: "Z" },
];
const ALL_TOOLS: ToolPaletteItem[] = [
  ...SELECT_TOOLS,
  ...VECTOR_TOOLS,
  ...WEB_COLOR_TOOLS,
  ...VIEW_TOOLS,
];
const READ_ONLY_TOOLS = new Set(["hand", "zoom"]);

export const ZOOM_LEVELS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8] as const;

// Today's arrangement: the tool palette in a narrow left column (wide enough
// for its header — title, ⋯, pushpin, close — which fits the icon view's
// 3-up grid), and a 210px rail right of the canvas, Properties over Layers.
const TOOLS_COLUMN_PX = 112;
// History (the shared document History panel) is a tab-mate of Layers that
// starts CLOSED: the default arrangement looks exactly as it did before it
// existed, and View ▸ History (or the document menu's History) opens it there.
const BURST_DEFAULT_LAYOUT = closePanel(
  dockLayout(
    dockSplit(
      "x",
      [
        dockTabs(["tools"]),
        dockCenter(),
        dockSplit("y", [dockTabs(["props"]), dockTabs(["layers", "history"])], [3, 2]),
      ],
      [TOOLS_COLUMN_PX, 1, 224],
    ),
  ),
  "history",
);

export interface BurstViewOpts {
  onToolPick: (tool: string) => unknown;
  onSnapToggle: () => unknown;
  onGridToggle?: () => unknown;
  onPlace: () => unknown;
  onExitSymbol: () => unknown;
  /** Delete the selected objects. */
  onDelete: () => unknown;
  onDuplicate?: () => unknown;
  onFlip?: (axis: "h" | "v") => unknown;
  onCopy?: () => unknown;
  onCut?: () => unknown;
  onPaste?: () => unknown;
  onGroup: () => unknown;
  onUngroup: () => unknown;
  /** Move the selection in the stacking order. */
  onReorder: (where: "up" | "down" | "front" | "back") => unknown;
  /** Select every object on the visible, unlocked layers. */
  onSelectAll: () => unknown;
  onUndo: () => unknown;
  onRedo: () => unknown;
  onZoomIn?: () => unknown;
  onZoomOut?: () => unknown;
  onZoomSet?: (zoom: number) => unknown;
  onZoomFit?: () => unknown;
  onFillColor?: (color: string) => unknown;
  onStrokeColor?: (color: string) => unknown;
  onSwapColors?: () => unknown;
  /** Start or stop YoreLink sharing. */
  onShare: () => unknown;
  /** A joining peer's window cannot start a share of its own. */
  canShare: boolean;
  onShareStatusClick: () => unknown;
  /** An Artboard handle drag — preview/commit/cancel of a new document size. */
  onDocResize: (change: ArtboardResize) => unknown;
  /** Bounds for the handles (the model's). */
  docMin: number;
  docMax: number;
  /** The document History panel for this window (a dock panel here). */
  historyPanel: (window: Window) => Widget;
}

export interface BurstViewHandle {
  root: Window;
  artboard: Artboard;
  canvas: VectorCanvas;
  dock: DockLayout;
  /** Filled by the driver once the panels exist (it is built after the view). */
  propsHost: Box;
  layersHost: Box;
  layerToolsHost: Box;
  setActiveTool(tool: string): void;
  setSnap(on: boolean): void;
  setShowGrid(on: boolean): void;
  setZoom(zoom: number): void;
  setActiveColors(fill: string, stroke: string): void;
  /** A read-only (peer) window edits nothing: its editing commands grey out. */
  setEditable(on: boolean): void;
  /** What the current history can undo and redo (the canvas's Edit commands). */
  setHistoryState(canUndo: boolean, canRedo: boolean): void;
  /** Whether Copy/Cut/Paste are available on the canvas. */
  setClipboardState(hasSelection: boolean, hasClipboard: boolean): void;
  /** Keep the YoreLink command's label in step with whether the document is shared. */
  setSharing(on: boolean): void;
  setStatus(text: string): void;
  setCoords(text: string): void;
  /** null clears the banner; a symbol name shows "Editing symbol: <name>". */
  setEditBanner(name: string | null): void;
  /** The document's size — places the artboard and its handles. */
  setDocSize(width: number, height: number): void;
  /** A read-only (peer) window shows no resize handles. */
  setDocResizable(on: boolean): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
}

const reportedBurstActions = new WeakSet<Promise<unknown>>();
function reportDetachedAction(completion: Promise<unknown>): void {
  if (reportedBurstActions.has(completion)) return;
  reportedBurstActions.add(completion);
  void completion.then(
    () => {
      reportedBurstActions.delete(completion);
    },
    async (error: unknown) => {
      const logger: { error(...args: unknown[]): unknown } = console;
      try {
        await logger.error("[burst] view action failed:", error);
      } catch {
        // Diagnostic failure cannot create another detached rejection.
      } finally {
        reportedBurstActions.delete(completion);
      }
    },
  );
}

export function buildBurstView(window: Window, opts: BurstViewOpts): BurstViewHandle {
  // These notifications ignore scalar replies. Native async work still
  // belongs to the real window that admitted it, even if the callback closes it.
  function notifyAction(launch: () => unknown): void {
    const owner = mountedEnvironmentOf(window);
    const result = launch();
    if (!(result instanceof Promise)) return;
    if (owner) owner.retirement.own(result);
    else reportDetachedAction(result);
  }

  const activeTool = signal("select");
  const snap = signal(true);
  const showGrid = signal(false);
  const zoom = signal(1);
  const activeFill = signal(Color.hex("#4a90d9"));
  const activeStroke = signal(Color.hex("#1f3a5f"));
  const statusText = signal("Ready");
  const coordsText = signal("");
  const editName = signal("");
  const docSize = signal({ width: 480, height: 320 });
  const editable = signal(true);
  const canUndo = signal(false);
  const canRedo = signal(false);
  const hasSelection = signal(false);
  const hasClipboard = signal(false);
  const sharing = signal(false);

  // ── Commands ──────────────────────────────────────────────────────────────
  // One per tool (a plain letter, so it never fires while typing), Place Image,
  // Snap, Grid, Zoom, Duplicate, Flip, the arrange set and Delete. Navigation
  // tools (Hand, Zoom) and View commands stay enabled even in read-only peer
  // windows. Shifted brackets arrive as "}" and "{" on a US layout, so each
  // shifted bracket chord has its produced character as well.
  const editableNow = computed(() => editable.get());
  const toolCommands = ALL_TOOLS.map((tool) => {
    const command = new Command(`burst.tool-${tool.id}`, tool.label)
      .icon(tool.icon)
      .group("Tools")
      .bindChecked(computed(() => activeTool.get() === tool.id))
      .onRun(() => {
        return opts.onToolPick(tool.id);
      });
    if (!READ_ONLY_TOOLS.has(tool.id)) command.bindEnabled(editableNow);
    return tool.shortcut ? command.shortcut(tool.shortcut.toLowerCase()) : command;
  });
  const placeCommand = new Command("burst.place-image", "Place Image…")
    .icon("image")
    .group("Insert")
    .bindEnabled(editableNow)
    .onRun(() => {
      return opts.onPlace();
    });
  const snapCommand = new Command("burst.snap", "Snap to Pixel Grid")
    .icon("wrench-align-grid")
    .group("View")
    .bindChecked(snap)
    .onRun(() => {
      return opts.onSnapToggle();
    });
  const gridCommand = new Command("burst.grid", "Show Pixel Grid")
    .icon("grid-3x3")
    .group("View")
    .shortcut("mod+'")
    .bindChecked(showGrid)
    .onRun(() => {
      return opts.onGridToggle?.();
    });
  const zoomInCommand = new Command("burst.zoom-in", "Zoom In")
    .icon("zoom-in")
    .group("View")
    .shortcut("mod+=", "mod++")
    .onRun(() => {
      return opts.onZoomIn?.();
    });
  const zoomOutCommand = new Command("burst.zoom-out", "Zoom Out")
    .icon("zoom-out")
    .group("View")
    .shortcut("mod+-")
    .onRun(() => {
      return opts.onZoomOut?.();
    });
  const zoomActualCommand = new Command("burst.zoom-actual", "Actual Size (100%)")
    .icon("search")
    .group("View")
    .shortcut("mod+0")
    .onRun(() => {
      return opts.onZoomSet?.(1);
    });
  const zoomFitCommand = new Command("burst.zoom-fit", "Fit to Window")
    .icon("expand")
    .group("View")
    .shortcut("mod+1")
    .onRun(() => {
      return opts.onZoomFit?.();
    });
  const arrange = (
    id: string,
    label: string,
    icon: string,
    chords: readonly string[],
    run: () => unknown,
  ): Command => {
    const command = new Command(`burst.${id}`, label)
      .icon(icon)
      .group("Arrange")
      .bindEnabled(editableNow)
      .onRun(run);
    const [first, ...rest] = chords;
    if (first) command.shortcut(first, ...rest);
    return command;
  };
  const duplicateCommand = new Command("burst.duplicate", "Duplicate")
    .icon("copy")
    .group("Arrange")
    .shortcut("mod+d")
    .bindEnabled(editableNow)
    .onRun(() => {
      return opts.onDuplicate?.();
    });
  const arrangeCommands = [
    duplicateCommand,
    arrange("group", "Group", "box", ["mod+g"], () => opts.onGroup()),
    arrange("ungroup", "Ungroup", "shapes", ["mod+shift+g"], () => opts.onUngroup()),
    arrange("flip-h", "Flip Horizontal", "flip-horizontal", [], () => opts.onFlip?.("h")),
    arrange("flip-v", "Flip Vertical", "flip-vertical", [], () => opts.onFlip?.("v")),
    arrange("bring-forward", "Bring Forward", "arrow-up", ["mod+]"], () => opts.onReorder("up")),
    arrange("send-backward", "Send Backward", "arrow-down", ["mod+["], () =>
      opts.onReorder("down"),
    ),
    arrange("bring-to-front", "Bring to Front", "arrow-bar-up", ["mod+shift+]", "mod+}"], () =>
      opts.onReorder("front"),
    ),
    arrange("send-to-back", "Send to Back", "arrow-bar-down", ["mod+shift+[", "mod+{"], () =>
      opts.onReorder("back"),
    ),
  ];
  const deleteCommand = new Command("burst.delete", "Delete")
    .icon("trash")
    .group("Arrange")
    .shortcut("delete", "backspace")
    .bindEnabled(editableNow)
    .onRun(() => {
      return opts.onDelete();
    });
  // A joining peer's window has no YoreLink command: it leaves by closing.
  const shareCommand = opts.canShare
    ? new Command("burst.share", "YoreLink…")
        .icon("handshake")
        .group("Share")
        .onRun(() => opts.onShare())
    : null;
  if (shareCommand)
    effect(() => void shareCommand.label(sharing.get() ? "Stop YoreLink" : "YoreLink…"));
  for (const command of [
    ...toolCommands,
    placeCommand,
    snapCommand,
    gridCommand,
    zoomInCommand,
    zoomOutCommand,
    zoomActualCommand,
    zoomFitCommand,
    ...arrangeCommands,
    deleteCommand,
    ...(shareCommand ? [shareCommand] : []),
  ])
    window.addCommand(command);
  // The one row the titlebar menu appended (its View rows are the dock's
  // `view.panel.*` commands, reached through search and the palette's View page).
  window.titleCommands(shareCommand ? ["burst.share"] : []);
  // A fresh Burst draws no toolbar strip: its tools live in the Tools panel and
  // its commands in the title palette. Show Toolbar or Customize Toolbar… adds one.
  window.toolbar([], { id: "main" });

  // ── Classic Fireworks Fill & Stroke swatches in the Tools options slot ────
  const fillSwatch = new ColorPicker(activeFill.get())
    .w(24)
    .h(20)
    .tooltip("Fill color")
    .ariaLabel("Fill color")
    .bindValue(activeFill)
    .bindEnabled(editableNow)
    .onChange((change) => {
      if (change.phase === "commit") {
        const hex = String(change.value);
        activeFill.set(change.value);
        notifyAction(() => opts.onFillColor?.(hex));
      }
    });
  const strokeSwatch = new ColorPicker(activeStroke.get())
    .w(24)
    .h(20)
    .tooltip("Stroke color")
    .ariaLabel("Stroke color")
    .bindValue(activeStroke)
    .bindEnabled(editableNow)
    .onChange((change) => {
      if (change.phase === "commit") {
        const hex = String(change.value);
        activeStroke.set(change.value);
        notifyAction(() => opts.onStrokeColor?.(hex));
      }
    });
  const swapColors = new Button("Swap fill and stroke")
    .look("icon")
    .iconName("arrows-horizontal")
    .w(22)
    .h(20)
    .minW(0)
    .padX(0)
    .padY(0)
    .iconSize(12)
    .tooltip("Swap fill & stroke")
    .bindEnabled(editableNow)
    .onClick(() => {
      notifyAction(() => opts.onSwapColors?.());
    });
  const colorSwatches = new Box()
    .flexCol()
    .gap(3)
    .padT(4)
    .borderTop(fg(0.15))
    .child(
      new Box()
        .flexRow()
        .items("center")
        .justify("center")
        .gap(3)
        .children([fillSwatch, strokeSwatch, swapColors]),
    );

  // ── Tool palette (the Tools panel): Fireworks-grouped tools + actions ─────
  const toolbox = new ToolPalette({ label: "Tools", views: { persistKey: "burst.tools" } })
    .groups([
      { items: SELECT_TOOLS },
      { items: VECTOR_TOOLS },
      { items: WEB_COLOR_TOOLS },
      { items: VIEW_TOOLS },
      {
        items: [
          { kind: "action", id: "place", icon: "image", label: "Place image…" },
          // Not grid-2x2: that glyph is the palette's Icons view row.
          { kind: "toggle", id: "snap", icon: "wrench-align-grid", label: "Snap to pixel grid" },
          { kind: "toggle", id: "grid", icon: "grid-3x3", label: "Show pixel grid" },
        ],
      },
    ])
    .options(colorSwatches)
    .bindValue(activeTool)
    .onPick((tool) => {
      notifyAction(() => opts.onToolPick(tool));
    })
    .onAction((id) => {
      if (id === "place") notifyAction(() => opts.onPlace());
    })
    .onToggle((id) => {
      if (id === "snap") notifyAction(() => opts.onSnapToggle());
      else if (id === "grid") notifyAction(() => opts.onGridToggle?.());
    })
    .grow()
    .minH(0);
  toolbox.own(effect(() => toolbox.toggled("snap", snap.get())));
  toolbox.own(effect(() => toolbox.toggled("grid", showGrid.get())));

  // ── Symbol-edit banner ────────────────────────────────────────────────────
  const banner = new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .gap(8)
    .padX(8)
    .padY(3)
    .background(accent(0.18))
    .borderBottom(accent(0.5))
    .child(new Text().bindText(editName))
    .child(
      new Button("Done")
        .size(13)
        .padX(10)
        .padY(2)
        .minW(0)
        .onClick(() => opts.onExitSymbol()),
    )
    .bindVisible(computed(() => Boolean(editName.get())));

  // ── Center (the artboard) and the dockable panels ─────────────────────────
  const canvas = new VectorCanvas();
  // Select All, Copy/Cut/Paste, Undo and Redo while the canvas has the focus;
  // the document window's history answers Undo and Redo elsewhere.
  canvas
    .takeFocusOnPress()
    .bindEditOperations(
      computed(() => {
        const operations: EditOperation[] = [];
        if (!editable.get()) return operations;
        operations.push("select-all");
        if (hasSelection.get()) operations.push("copy", "cut");
        if (hasClipboard.get()) operations.push("paste");
        if (canUndo.get()) operations.push("undo");
        if (canRedo.get()) operations.push("redo");
        return operations;
      }),
    )
    .onEditCommand((operation) => {
      if (!editable.get()) return;
      if (operation === "select-all") notifyAction(() => opts.onSelectAll());
      else if (operation === "copy") notifyAction(() => opts.onCopy?.());
      else if (operation === "cut") notifyAction(() => opts.onCut?.());
      else if (operation === "paste") notifyAction(() => opts.onPaste?.());
      else if (operation === "undo") notifyAction(() => opts.onUndo());
      else notifyAction(() => opts.onRedo());
    });
  const host = () => new Box().flexCol().items("stretch").grow().minH(0);
  const propsHost = host();
  const layersHost = host();
  const layerToolsHost = new Box().inlineFlex();

  // The backdrop keeps Burst's old workspace tint and the document a 1px edge
  // (a spread shadow — no layout change): a white page on the light theme's
  // window colour would otherwise have no visible border.
  canvas.shadow(fg(0.35), 0, 0, 0, 1);
  let resizable = false;
  const scaledSurfaceSize = computed(() => {
    const s = docSize.get();
    const z = zoom.get();
    return {
      width: Math.max(1, Math.round(s.width * z)),
      height: Math.max(1, Math.round(s.height * z)),
    };
  });
  const artboard = new Artboard()
    .background(fg(0.06))
    .surface(canvas)
    .bindSurfaceSize(scaledSurfaceSize)
    .onSurfaceResize((change) => {
      const z = zoom.get();
      notifyAction(() =>
        opts.onDocResize({
          width: Math.max(opts.docMin, Math.min(opts.docMax, Math.round(change.width / z))),
          height: Math.max(opts.docMin, Math.min(opts.docMax, Math.round(change.height / z))),
          phase: change.phase,
        }),
      );
    });
  const syncResizable = () => {
    if (!resizable) {
      artboard.noResize();
      return;
    }
    const z = zoom.get();
    artboard.resizable({
      min: {
        width: Math.max(1, Math.round(opts.docMin * z)),
        height: Math.max(1, Math.round(opts.docMin * z)),
      },
      max: { width: Math.round(opts.docMax * z), height: Math.round(opts.docMax * z) },
    });
  };
  artboard.own(
    effect(() => {
      zoom.get();
      if (resizable) syncResizable();
    }),
  );

  const dock = new DockLayout({ persistKey: "burst.dock", defaultLayout: BURST_DEFAULT_LAYOUT })
    .panel({
      id: "tools",
      title: "Tools",
      minWidth: TOOLS_COLUMN_PX,
      content: new Box().flexCol().grow().minH(0).child(toolbox),
      menu: toolbox.viewMenu(),
    })
    .panel({ id: "props", title: "Properties", minWidth: 150, content: propsHost })
    .panel({
      id: "layers",
      title: "Layers",
      minWidth: 150,
      content: layersHost,
      headerTools: [layerToolsHost],
    })
    .panel({
      id: "history",
      title: "History",
      icon: "clock",
      minWidth: 150,
    })
    // Built when first shown: it follows the document's versions.
    .onPanelNeeded((id) => {
      if (id === "history") dock.panelContent(id, opts.historyPanel(window));
    })
    // Properties and Layers can float in tool windows owned by this one.
    .floating()
    .center(artboard)
    .grow()
    .minW(0)
    .minH(0);

  // ── Statusbar ─────────────────────────────────────────────────────────────
  const status = new Text().bindText(statusText);
  const coords = new Text().bindText(coordsText).mL(autoLength()).tabularNums().selectable();
  const zoomLabel = computed(() => `${String(Math.round(zoom.get() * 100))}%`);
  const zoomMenu = liveMenu("", () => {
    const current = zoom.get();
    const items: Menu[] = [
      new Menu("Zoom").header(),
      ...ZOOM_LEVELS.map((level) =>
        new Menu(`${String(Math.round(level * 100))}%`)
          .indicator("radio")
          .checked(Math.abs(current - level) < 0.005)
          .onClick(() => {
            notifyAction(() => opts.onZoomSet?.(level));
          }),
      ),
      new Menu().separator(),
      new Menu("Fit to Window").onClick(() => {
        notifyAction(() => opts.onZoomFit?.());
      }),
    ];
    return items;
  });
  const zoomButton = new Button()
    .look("tool")
    .dropdown()
    .h(18)
    .padY(0)
    .size(13)
    .tabularNums()
    .tooltip("Canvas zoom")
    .ariaLabel("Canvas zoom")
    .bindText(zoomLabel)
    .menu(zoomMenu);
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  // Panels▾ ends the status bar, as in every dock app (the document menu's
  // View has the same list).
  const statusbar = new StatusBar()
    .items("center")
    .gap(6)
    .child(status)
    .child(coords)
    .child(zoomButton);
  statusbar.child(shareStatus).child(dock.panelsButton());

  // Select All also works with the focus in a docked panel or the banner
  // (the Layers list, a Properties field's neighbours): they only route the
  // command — neither becomes a Tab stop — and the canvas, nearest the focus
  // when it has it, answers with its own.
  for (const around of [banner, dock])
    around
      .bindEditOperations(computed(() => (editable.get() ? ["select-all" as const] : [])))
      .onEditCommand((operation) => {
        if (editable.get() && operation === "select-all") notifyAction(() => opts.onSelectAll());
      });

  const root = window;
  root.flexCol().fill().background(bgWindow()).foreground(fg()).children([banner, dock, statusbar]);
  return {
    root,
    artboard,
    canvas,
    dock,
    propsHost,
    layersHost,
    layerToolsHost,
    setActiveTool: (tool) => {
      activeTool.set(tool);
    },
    setSnap: (on) => {
      snap.set(on);
    },
    setShowGrid: (on) => {
      showGrid.set(on);
    },
    setZoom: (z) => {
      const clamped = Math.max(0.25, Math.min(8, z));
      if (zoom.get() !== clamped) zoom.set(clamped);
    },
    setActiveColors: (fill, stroke) => {
      const f = Color.parse(fill);
      const s = Color.parse(stroke);
      if (f && String(activeFill.get()) !== String(f)) activeFill.set(f);
      if (s && String(activeStroke.get()) !== String(s)) activeStroke.set(s);
    },
    setEditable: (on) => {
      editable.set(on);
    },
    setHistoryState: (undo, redo) => {
      canUndo.set(undo);
      canRedo.set(redo);
    },
    setClipboardState: (sel, clip) => {
      hasSelection.set(sel);
      hasClipboard.set(clip);
    },
    setSharing: (on) => {
      sharing.set(on);
    },
    setStatus: (text) => {
      statusText.set(text);
    },
    setCoords: (text) => {
      coordsText.set(text);
    },
    setEditBanner: (name) => {
      editName.set(name ? `Editing symbol: ${name}` : "");
    },
    setDocResizable: (on) => {
      if (on === resizable) return;
      resizable = on;
      syncResizable();
    },
    setDocSize: (width, height) => {
      const current = docSize.get();
      if (current.width !== width || current.height !== height) docSize.set({ width, height });
    },
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}
