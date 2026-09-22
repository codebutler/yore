// Burst body view — the toolkit tree for one Burst window. Properties and
// Layers are DockLayout panels the user can re-dock, tab, auto-hide to an edge
// strip (the header pushpin), close and reopen (View, in the document menu);
// the tool palette is fixed chrome beside the canvas inside the dock's
// center, not a panel. Burst uses no named dock modes: symbol editing wants
// the same two panels as the document, so a second arrangement would only be
// a demo. The canvas
// accepts closed SVG scene values and emits semantic interaction samples; its
// native SVG and text editor stay private to the renderer.

import {
  Label,
  Button,
  Box,
  DockLayout,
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
  accentColor as accent,
  autoLength,
  foregroundColor as fg,
  windowColor as bgWindow,
  type ShareStatusInfo,
  type ToolPaletteTool,
  type Window,
} from "../../../sdk/gui/toolkit.ts";

// Tool ids match the classic data-tool values / setTool names. Icons are bare
// px- names, the same sprites the classic template used. The shortcuts are
// bound in burst-window.ts's onKey; the palette only shows them.
const TOOLS: ToolPaletteTool[] = [
  { id: "select", icon: "cursor", label: "Select", shortcut: "V" },
  { id: "rect", icon: "square", label: "Rectangle", shortcut: "R" },
  { id: "ellipse", icon: "circle", label: "Ellipse", shortcut: "O" },
  { id: "line", icon: "minus", label: "Line", shortcut: "L" },
  { id: "pen", icon: "pen-square", label: "Pen", shortcut: "P" },
  { id: "subselect", icon: "node", label: "Edit points", shortcut: "A" },
  { id: "text", icon: "text-box", label: "Text", shortcut: "T" },
  { id: "slice", icon: "scissors", label: "Slice (web export region)" },
];

// Today's arrangement: a 200px rail right of the canvas, Properties over
// Layers. Properties used to be content-sized; a dock slot cannot be, so the
// 1:2 weights put the Layers band where it sat (y=171 of 514) for an empty
// selection at the default window size. The boundary is now a divider.
const BURST_DEFAULT_LAYOUT = dockLayout(
  dockSplit(
    "x",
    [dockCenter(), dockSplit("y", [dockTabs(["props"]), dockTabs(["layers"])], [1, 2])],
    [1, 200],
  ),
);

export interface BurstViewOpts {
  onToolPick: (tool: string) => void;
  onSnapToggle: () => void;
  onPlace: () => void;
  onExitSymbol: () => void;
  onShareStatusClick: () => void;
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
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
}

export function buildBurstView(window: Window, opts: BurstViewOpts): BurstViewHandle {
  const activeTool = signal("select");
  const snap = signal(true);
  const statusText = signal("Ready");
  const coordsText = signal("");
  const editName = signal("");

  // ── Left tool palette: the tools, then Place image + Snap ─────────────────
  const toolbox = new ToolPalette({
    groups: [
      TOOLS,
      [
        {
          kind: "action",
          id: "place",
          icon: "image",
          label: "Place image…",
          onPress: () => opts.onPlace(),
        },
        {
          kind: "toggle",
          id: "snap",
          icon: "grid-2x2",
          label: "Snap to pixel grid",
          pressed: snap,
          onToggle: () => opts.onSnapToggle(),
        },
      ],
    ],
    value: activeTool,
    onPick: (tool) => opts.onToolPick(tool),
  }).m(6);

  // ── Symbol-edit banner ────────────────────────────────────────────────────
  const banner = new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .gap(8)
    .padX(8)
    .padY(3)
    .bg(accent(0.18))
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

  // ── Center (tool strip + canvas) and the dockable panels ────────────────
  const canvas = new VectorCanvas();
  const host = () => new Box().flexCol().items("stretch").grow().minH(0);
  const propsHost = host();
  const layersHost = host();
  const layerToolsHost = new Box().inlineFlex();

  // flexRow() sets align-items:center — force stretch so the toolbox and the
  // canvas fill the full center height.
  const workArea = new Box()
    .flexRow()
    .items("stretch")
    .grow()
    .minW(0)
    .minH(0)
    .child(toolbox)
    .child(canvas.grow().minW(0).minH(0));

  const dock = new DockLayout({ persistKey: "burst.dock", defaultLayout: BURST_DEFAULT_LAYOUT })
    .panel({ id: "props", title: "Properties", minWidth: 150, content: () => propsHost })
    .panel({
      id: "layers",
      title: "Layers",
      minWidth: 150,
      content: () => layersHost,
      headerTools: () => [layerToolsHost],
    })
    .center(workArea)
    .grow()
    .minW(0)
    .minH(0);

  // ── Statusbar ─────────────────────────────────────────────────────────────
  const status = new Label().bindText(statusText);
  const coords = new Label().bindText(coordsText).mL(autoLength()).tabularNums().selectable();
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  const statusbar = new StatusBar().items("center").child(status).child(coords);
  statusbar.child(shareStatus);

  const root = window;
  root.flexCol().fill().bg(bgWindow()).color(fg()).children([banner, dock, statusbar]);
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
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}
