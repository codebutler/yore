// Burst body view — the toolkit chrome for ONE Burst window: the left tool
// toolbox (select / shape / pen / subselect / text / slice tools, then the
// place-image action + pixel-snap toggle), the symbol-edit banner (shown while
// editing a symbol master), and the yore-statusbar (status text + live pointer
// coords + the collab share chip). The one irreducibly-DOM region — the SVG
// document canvas + selection overlay — is an empty host box handed to
// burst-window.ts (the DOM driver) via `.hostEl()`; the Properties/Layers rail
// is a SECOND host box, but the driver only mounts a panels.ts widget tree
// into it (`createPanelsView` — issue #554 PR-B1) rather than owning its DOM
// directly. Both hosts sit in a resizable SplitView. Zero app CSS: fluent
// styles + token colors only; the canvas's own styling is the driver's
// adopted sheet.

import {
  Window,
  Box,
  Label,
  Button,
  IconButton,
  SplitView,
  StatusBar,
  ShareStatus,
  signal,
  computed,
  accent,
  fg,
  bgWindow,
  bgButton,
  type ShareStatusInfo,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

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
  /** Hand the canvas stage host (SplitView pane A) to the driver. */
  withStageHost(fn: (el: Host) => void): void;
  /** Hand the Properties/Layers rail host (SplitView pane B) to the driver. */
  withRailHost(fn: (el: Host) => void): void;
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

  const activeStyle = (s: { border: (c: string) => unknown; bg: (c: string) => unknown }) => {
    s.border(accent(0.6));
    s.bg(accent(0.15));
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
    .bindStyle(
      "display",
      computed(() => (editName.get() ? "flex" : "none")),
    );

  // ── Canvas stage (pane A) + rail (pane B) ─────────────────────────────────
  const stageHost = new Box().grow().minW(0).minH(0);
  const railHost = new Box().minH(0);
  const split = new SplitView(stageHost, railHost, {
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
  const coords = new Label().bindText(coordsText).mL("auto").tabularNums().cls("yore-selectable");
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  const statusbar = new StatusBar().items("center").child(status).child(coords).child(shareStatus);

  const root = new Window(chrome)
    .flexCol()
    .fill()
    .bg(bgWindow())
    .color(fg())
    .children([banner, workspace, statusbar]);

  return {
    root,
    withStageHost: (fn) => stageHost.hostEl(fn),
    withRailHost: (fn) => railHost.hostEl(fn),
    setActiveTool: (tool) => activeTool.set(tool),
    setSnap: (on) => snap.set(on),
    setStatus: (text) => statusText.set(text),
    setCoords: (text) => coordsText.set(text),
    setEditBanner: (name) => editName.set(name ? `Editing symbol: ${name}` : ""),
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}
