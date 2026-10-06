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
  Label,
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
  type ShareStatusInfo,
  type ToolPaletteItem,
  type Widget,
  type Window,
} from "../../sdk/gui/toolkit.ts";

// Tool ids match the classic data-tool values / setTool names. Icons are bare
// px- names, the same sprites the classic template used. The shortcuts are
// bound in burst-window.ts's onKey; the palette only shows them.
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
  onToolPick: (tool: string) => void;
  onSnapToggle: () => void;
  onPlace: () => void;
  onExitSymbol: () => void;
  onShareStatusClick: () => void;
  /** An Artboard handle drag — preview/commit/cancel of a new document size. */
  onDocResize: (change: ArtboardResize) => void;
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

export function buildBurstView(window: Window, opts: BurstViewOpts): BurstViewHandle {
  const activeTool = signal("select");
  const snap = signal(true);
  const statusText = signal("Ready");
  const coordsText = signal("");
  const editName = signal("");
  const docSize = signal({ width: 480, height: 320 });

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
    .onPick((tool) => opts.onToolPick(tool))
    .onAction(() => opts.onPlace())
    .onToggle(() => opts.onSnapToggle())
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
    .child(new Label().bindText(editName))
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
    .onSurfaceResize((change) => opts.onDocResize(change));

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
  const status = new Label().bindText(statusText);
  const coords = new Label().bindText(coordsText).mL(autoLength()).tabularNums().selectable();
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  // Panels▾ ends the status bar, as in every dock app (the document menu's
  // View has the same list).
  const statusbar = new StatusBar().items("center").child(status).child(coords);
  statusbar.child(shareStatus).child(dock.panelsButton());

  const root = window;
  root.flexCol().fill().background(bgWindow()).foreground(fg()).children([banner, dock, statusbar]);
  return {
    root,
    canvas,
    dock,
    propsHost,
    layersHost,
    layerToolsHost,
    setActiveTool: (tool) => activeTool.set(tool),
    setSnap: (on) => snap.set(on),
    setStatus: (text) => statusText.set(text),
    setCoords: (text) => coordsText.set(text),
    setEditBanner: (name) => editName.set(name ? `Editing symbol: ${name}` : ""),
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
