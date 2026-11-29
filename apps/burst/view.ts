// Burst body view — the toolkit tree for one Burst window. Tools, Properties
// and Layers are DockLayout panels the user can re-dock, tab, auto-hide to an
// edge strip (the header pushpin), float, close and reopen (View, in the
// document menu) — a tool palette is a dock panel in an app that already has
// dock panels. Burst uses no named dock modes: symbol editing wants
// the same two panels as the document, so a second arrangement would only be
// a demo. The document sits on the toolkit `Artboard` (Brush's sunken,
// scrolling client area with right/bottom/corner handles); its size is the
// model's, and a handle drag reports proposals the driver commits. The canvas
// accepts closed SVG scene values and emits semantic interaction samples; its
// native SVG and text editor stay private to the renderer.

import {
  Artboard,
  Button,
  Box,
  DockLayout,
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
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { Command } from "../../sdk/gui/commands.ts";

// Tool ids match the classic data-tool values / setTool names. Icons are bare
// px- names, the same sprites the classic template used. The shortcuts are
// the `burst.tool-<id>` commands' plain-letter chords; the palette only shows them.
const TOOLS: ToolPaletteItem[] = [
  { id: "select", icon: "cursor", label: "Select", shortcut: "V" },
  { id: "rect", icon: "square", label: "Rectangle", shortcut: "R" },
  { id: "ellipse", icon: "circle", label: "Ellipse", shortcut: "O" },
  { id: "line", icon: "minus", label: "Line", shortcut: "L" },
  { id: "pen", icon: "pen-square", label: "Pen", shortcut: "P" },
  { id: "subselect", icon: "node", label: "Edit points", shortcut: "A" },
  { id: "text", icon: "text-box", label: "Text", shortcut: "T" },
  { id: "slice", icon: "scissors", label: "Slice (web export region)" },
];

// Today's arrangement: the tool palette in a narrow left column (wide enough
// for its header — title, ⋯, pushpin, close — which fits the icon view's
// 3-up grid), and a 200px rail right of
// the canvas, Properties over Layers. Properties used to be content-sized; a
// dock slot cannot be, so the 1:2 weights put the Layers band where it sat
// (y=171 of 514) for an empty selection at the default window size. The
// boundary is now a divider. A layout stored before Tools was a panel gets it
// back here: DockLayout reconciles a newly declared panel into its default
// spot.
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
        dockSplit("y", [dockTabs(["props"]), dockTabs(["layers", "history"])], [1, 2]),
      ],
      [TOOLS_COLUMN_PX, 1, 200],
    ),
  ),
  "history",
);

export interface BurstViewOpts {
  onToolPick: (tool: string) => unknown;
  onSnapToggle: () => unknown;
  onPlace: () => unknown;
  onExitSymbol: () => unknown;
  /** Delete the selected objects. */
  onDelete: () => unknown;
  onGroup: () => unknown;
  onUngroup: () => unknown;
  /** Move the selection in the stacking order. */
  onReorder: (where: "up" | "down" | "front" | "back") => unknown;
  /** Select every object on the visible, unlocked layers. */
  onSelectAll: () => unknown;
  onUndo: () => unknown;
  onRedo: () => unknown;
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
  canvas: VectorCanvas;
  dock: DockLayout;
  /** Filled by the driver once the panels exist (it is built after the view). */
  propsHost: Box;
  layersHost: Box;
  layerToolsHost: Box;
  setActiveTool(tool: string): void;
  setSnap(on: boolean): void;
  /** A read-only (peer) window edits nothing: its editing commands grey out. */
  setEditable(on: boolean): void;
  /** What the current history can undo and redo (the canvas's Edit commands). */
  setHistoryState(canUndo: boolean, canRedo: boolean): void;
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
  const statusText = signal("Ready");
  const coordsText = signal("");
  const editName = signal("");
  const docSize = signal({ width: 480, height: 320 });
  const editable = signal(true);
  const canUndo = signal(false);
  const canRedo = signal(false);
  const sharing = signal(false);

  // ── Commands ──────────────────────────────────────────────────────────────
  // One per tool (a plain letter, so it never fires while typing), Place Image,
  // Snap, the arrange set and Delete. The Tools panel below stays the picker;
  // it and the commands drive the same tool. A peer's read-only window greys
  // the editing ones out. Shifted brackets arrive as "}" and "{" on a US
  // layout, so each shifted bracket chord has its produced character as well.
  const editableNow = computed(() => editable.get());
  const toolCommands = TOOLS.map((tool) => {
    const command = new Command(`burst.tool-${tool.id}`, tool.label)
      .icon(tool.icon)
      .group("Tools")
      .bindChecked(computed(() => activeTool.get() === tool.id))
      .bindEnabled(editableNow)
      .onRun(() => {
        return opts.onToolPick(tool.id);
      });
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
  const arrange = (
    id: string,
    label: string,
    icon: string,
    chords: [string, ...string[]],
    run: () => unknown,
  ): Command =>
    new Command(`burst.${id}`, label)
      .icon(icon)
      .group("Arrange")
      .shortcut(...chords)
      .bindEnabled(editableNow)
      .onRun(run);
  const arrangeCommands = [
    arrange("group", "Group", "box", ["mod+g"], () => opts.onGroup()),
    arrange("ungroup", "Ungroup", "shapes", ["mod+shift+g"], () => opts.onUngroup()),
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

  // ── Tool palette (the Tools panel): the tools, then Place image + Snap ────
  const toolbox = new ToolPalette({ label: "Tools", views: { persistKey: "burst.tools" } })
    .groups([
      { items: TOOLS },
      {
        items: [
          { kind: "action", id: "place", icon: "image", label: "Place image…" },
          // Not grid-2x2: that glyph is the palette's Icons view row.
          { kind: "toggle", id: "snap", icon: "wrench-align-grid", label: "Snap to pixel grid" },
        ],
      },
    ])
    .bindValue(activeTool)
    .onPick((tool) => {
      notifyAction(() => opts.onToolPick(tool));
    })
    .onAction(() => {
      notifyAction(() => opts.onPlace());
    })
    .onToggle(() => {
      notifyAction(() => opts.onSnapToggle());
    })
    .grow()
    .minH(0);
  toolbox.own(effect(() => toolbox.toggled("snap", snap.get())));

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
  // Select All, Undo and Redo while the canvas has the focus; the document
  // window's history answers Undo and Redo elsewhere. Both are the same
  // history, and an Edit command goes to exactly one of them.
  canvas
    .takeFocusOnPress()
    .bindEditOperations(
      computed(() => {
        const operations: EditOperation[] = [];
        if (!editable.get()) return operations;
        operations.push("select-all");
        if (canUndo.get()) operations.push("undo");
        if (canRedo.get()) operations.push("redo");
        return operations;
      }),
    )
    .onEditCommand((operation) => {
      if (!editable.get()) return;
      if (operation === "select-all") notifyAction(() => opts.onSelectAll());
      else if (operation === "undo") notifyAction(() => opts.onUndo());
      else if (operation === "redo") notifyAction(() => opts.onRedo());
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
  const artboard = new Artboard()
    .background(fg(0.06))
    .surface(canvas)
    .bindSurfaceSize(docSize)
    .onSurfaceResize((change) => {
      notifyAction(() => opts.onDocResize(change));
    });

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
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  // Panels▾ ends the status bar, as in every dock app (the document menu's
  // View has the same list).
  const statusbar = new StatusBar().items("center").child(status).child(coords);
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
    setEditable: (on) => {
      editable.set(on);
    },
    setHistoryState: (undo, redo) => {
      canUndo.set(undo);
      canRedo.set(redo);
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
      if (on)
        artboard.resizable({
          min: { width: opts.docMin, height: opts.docMin },
          max: { width: opts.docMax, height: opts.docMax },
        });
      else artboard.noResize();
    },
    setDocSize: (width, height) => {
      const current = docSize.get();
      if (current.width !== width || current.height !== height) docSize.set({ width, height });
    },
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}
