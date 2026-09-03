// Burst body view — the toolkit tree for one Burst window. The left toolbox,
// vector canvas, Properties/Layers rail, symbol-edit banner, and status bar
// are ordinary widgets composed fluently in a resizable SplitView. The canvas
// accepts closed SVG scene values and emits semantic interaction samples; its
// native SVG and text editor stay private to the renderer.

import {
  Label,
  Button,
  Box,
  IconButton,
  SplitView,
  StatusBar,
  ShareStatus,
  VectorCanvas,
  Window,
  signal,
  computed,
  accentColor as accent,
  accentColor,
  autoLength,
  foregroundColor as fg,
  windowColor as bgWindow,
  buttonColor as bgButton,
  type ShareStatusInfo,
  type WindowChrome,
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
  railHost: Box;
  setActiveTool(tool: string): void;
  setSnap(on: boolean): void;
  setStatus(text: string): void;
  setCoords(text: string): void;
  /** null clears the banner; a symbol name shows "Editing symbol: <name>". */
  setEditBanner(name: string | null): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
}

export function buildBurstView(chrome: WindowChrome, opts: BurstViewOpts): BurstViewHandle {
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

  // ── Canvas stage (pane A) + rail (pane B) ─────────────────────────────────
  const canvas = new VectorCanvas();
  const railHost = new Box().minH(0);
  const split = new SplitView(canvas, railHost, {
    fixedPane: "b",
    defaultPx: 200,
    min: 150,
    max: 420,
    persistKey: "burst.rail",
  })
    .grow()
    .minW(0)
    .minH(0);

  // flexRow() sets align-items:center — force stretch so the toolbox + the
  // SplitView (and thus the scrollable rail) fill the full body height instead
  // of collapsing to content height and centering (which clips the rail).
  const workspace = new Box().flexRow().items("stretch").grow().minH(0).child(toolbox).child(split);

  // ── Statusbar ─────────────────────────────────────────────────────────────
  const status = new Label().bindText(statusText);
  const coords = new Label().bindText(coordsText).mL(autoLength()).tabularNums().selectable();
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  const statusbar = new StatusBar().items("center").child(status).child(coords);
  statusbar.child(shareStatus);

  const root = new Window(chrome)
    .flexCol()
    .fill()
    .bg(bgWindow())
    .color(fg())
    .children([banner, workspace, statusbar]);
  chrome.mountWidget(root);

  return {
    root,
    canvas,
    railHost,
    setActiveTool: (tool) => activeTool.set(tool),
    setSnap: (on) => snap.set(on),
    setStatus: (text) => statusText.set(text),
    setCoords: (text) => coordsText.set(text),
    setEditBanner: (name) => editName.set(name ? `Editing symbol: ${name}` : ""),
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}
