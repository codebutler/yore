// Burst body view — the toolkit tree for one Burst window. Properties and
// Layers are DockLayout panels the user can re-dock, tab, auto-hide to an edge
// strip (the header pushpin), close and reopen (View, in the document menu);
// the 76px tool strip is fixed chrome beside the canvas inside the dock's
// center, not a panel. Burst uses no named dock modes: symbol editing wants
// the same two panels as the document, so a second arrangement would only be
// a demo. The canvas
// accepts closed SVG scene values and emits semantic interaction samples; its
// native SVG and text editor stay private to the renderer.

import {
  Label,
  Button,
  Box,
  IconButton,
  DockLayout,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  StatusBar,
  ShareStatus,
  VectorCanvas,
  signal,
  computed,
  accentColor as accent,
  accentColor,
  autoLength,
  foregroundColor as fg,
  windowColor as bgWindow,
  buttonColor as bgButton,
  type ShareStatusInfo,
  type Window,
} from "../../../sdk/gui/toolkit.ts";

// Tool ids match the classic data-tool values / setTool names. Glyphs are BARE
// px- names (IconButton prepends `px-`), same sprites the classic template used.
const TOOLS = [
  { id: "select", glyph: "cursor", label: "Select (V)" },
  { id: "rect", glyph: "square", label: "Rectangle (R)" },
  { id: "ellipse", glyph: "circle", label: "Ellipse (O)" },
  { id: "line", glyph: "minus", label: "Line (L)" },
  { id: "pen", glyph: "pen-square", label: "Pen (P)" },
  { id: "subselect", glyph: "node", label: "Edit points (A)" },
  { id: "text", glyph: "text-box", label: "Text (T)" },
  { id: "slice", glyph: "scissors", label: "Slice (web export region)" },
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

  const activeStyle: Parameters<IconButton["selected"]>[1] = (s) => {
    s.border(accentColor(0.6));
    s.bg(accentColor(0.15));
  };

  // ── Left tool toolbox (vertical) ──────────────────────────────────────────
  const toolButton = (t: { id: string; glyph: string; label: string }) =>
    new IconButton(t.glyph, t.label)
      .w(32)
      .h(32)
      .selected(
        computed(() => activeTool.get() === t.id),
        activeStyle,
      )
      .onClick(() => opts.onToolPick(t.id));

  const sep = () => new Box().flexNone().h(1).bg(fg(0.15));

  const placeBtn = new IconButton("image", "Place image…")
    .w(32)
    .h(32)
    .onClick(() => opts.onPlace());
  const snapBtn = new IconButton("grid-2x2", "Snap to pixel grid")
    .w(32)
    .h(32)
    .selected(snap, activeStyle)
    .onClick(() => opts.onSnapToggle());

  const toolbox = new Box()
    .flexNone()
    .flexCol()
    .gap(2)
    .padX(4)
    .padY(4)
    .borderRight(fg(0.15))
    .bg(bgButton())
    .children(TOOLS.map(toolButton))
    .child(sep())
    .child(placeBtn)
    .child(sep())
    .child(snapBtn);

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
