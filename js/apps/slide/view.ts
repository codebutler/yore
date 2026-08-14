// Slide body view — the toolkit chrome for ONE stack window: the authoring
// toolbar (tool buttons + card ops + play/present), the play bar (shown while
// a windowed Play run is live), the paint sub-toolbar (shown while the Paint
// tool is active), the card stage host, and the yore-statusbar (prev/next nav, a
// clickable card-label that opens the jump menu, a background-layer chip, and
// the collab share-status chip). The card stage itself — the rendered cards,
// object placement/select/move/resize, inline rich-text editing, the paint
// canvases, and windowed Play — is an empty host `Box` handed to slide-window.ts
// (the DOM driver) via `.hostEl()`. Everything else (file load/save, history,
// collab, followById, present overlay) is lifecycle in index.ts over the driver.
// Zero app CSS: fluent styles + token colors only; the card-content styling is
// the driver's adopted sheet.

import {
  Window,
  Box,
  Label,
  Toolbar,
  ToolButton,
  ToolbarSeparator,
  Button,
  Slider,
  StatusBar,
  ShareStatus,
  signal,
  computed,
  accent,
  fg,
  bgWindow,
  type ClickInfo,
  type ShareStatusInfo,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";
import { TOOLS, PAINT_TOOLS } from "./slide-model.ts";

export interface SlideViewOpts {
  onToolPick: (tool: string) => void;
  onClipart: () => void;
  onBgToggle: () => void;
  onNewCard: () => void;
  onNewBg: () => void;
  onDupCard: () => void;
  onDeleteCard: () => void;
  onPlay: () => void;
  onPresent: () => void;
  onPlayStop: () => void;
  onPrev: () => void;
  onNext: () => void;
  /** The card label was clicked — open the jump menu anchored at its bounds. */
  onCardLabelClick: (e: ClickInfo) => void;
  onPaintToolPick: (tool: string) => void;
  onPaintSize: (size: number) => void;
  onShareStatusClick: () => void;
}

export interface SlideViewHandle {
  root: Window;
  /** Hand the stage host element to the driver (it builds the card DOM +
   *  adopts the card-content sheet inside). */
  withStageHost(fn: (el: Host) => void): void;
  /** Hand the paint color-slot to the driver (it owns `<input type=color>`). */
  withPaintColorHost(fn: (el: Host) => void): void;
  setActiveTool(tool: string): void;
  setActivePaintTool(tool: string): void;
  setPaintActive(active: boolean): void;
  setPlayActive(active: boolean): void;
  setBgActive(active: boolean): void;
  setCardLabel(text: string): void;
  setLayerChip(text: string): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
}

export function buildSlideView(chrome: WindowChrome, opts: SlideViewOpts): SlideViewHandle {
  const activeTool = signal("pointer");
  const activePaintTool = signal("pencil");
  const paintActive = signal(false);
  const playActive = signal(false);
  const bgActive = signal(false);
  const cardLabel = signal("Card 1 of 1");
  const layerChip = signal("");

  // ── Authoring toolbar ─────────────────────────────────────────────────────
  const toolButton = (t: { id: string; glyph: string; label: string }) =>
    new ToolButton()
      .icon(t.glyph)
      .tooltip(t.label)
      .selected(
        computed(() => activeTool.get() === t.id),
        (s) => s.bg(accent(0.25)),
      )
      .onClick(() => opts.onToolPick(t.id));

  const actionButton = (glyph: string, tip: string, fn: () => void) =>
    new ToolButton().icon(glyph).tooltip(tip).onClick(fn);

  const clipartBtn = actionButton("images", "Insert Clipart", () => opts.onClipart());
  const bgToggleBtn = new ToolButton()
    .icon("section-copy")
    .tooltip("Edit Background")
    .selected(bgActive, (s) => s.bg(accent(0.25)))
    .onClick(() => opts.onBgToggle());

  // Visibility is driven via `display` (not `bindHidden`): the `hidden`
  // attribute's UA `display:none` is overridden by these widgets' explicit
  // inline/CSS `display:flex`, so we toggle display directly.
  const toolbar = new Toolbar()
    .children(TOOLS.filter((t) => t.id !== "paint").map(toolButton))
    .child(clipartBtn)
    .child(toolButton(TOOLS.find((t) => t.id === "paint")!))
    .child(new ToolbarSeparator())
    .child(bgToggleBtn)
    .child(new ToolbarSeparator())
    .child(actionButton("plus", "New Card", () => opts.onNewCard()))
    .child(actionButton("section-plus", "New Background", () => opts.onNewBg()))
    .child(actionButton("copy", "Duplicate Card", () => opts.onDupCard()))
    .child(actionButton("trash", "Delete Card", () => opts.onDeleteCard()))
    .child(new ToolbarSeparator())
    .child(actionButton("play", "Play", () => opts.onPlay()))
    .child(actionButton("expand", "Present (Fullscreen)", () => opts.onPresent()))
    .bindStyle(
      "display",
      computed(() => (playActive.get() ? "none" : "flex")),
    );

  // ── Play bar (visible only during a windowed Play run) ────────────────────
  const playBar = new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .padX(6)
    .padY(2)
    .bg(accent(0.18))
    .borderBottom(accent(0.4))
    .size(12)
    .color(fg(0.85))
    .child(new Label().text("PLAYING").letterSpacing(0.08))
    .child(
      new Button("Stop")
        .size(13)
        .padX(10)
        .padY(2)
        .minW(0)
        .onClick(() => opts.onPlayStop()),
    )
    .bindStyle(
      "display",
      computed(() => (playActive.get() ? "flex" : "none")),
    );

  // ── Paint sub-toolbar (visible only while the Paint tool is active) ───────
  const paintToolButton = (t: { id: string; glyph: string; label: string }) =>
    new ToolButton()
      .icon(t.glyph)
      .tooltip(t.label)
      .selected(
        computed(() => activePaintTool.get() === t.id),
        (s) => s.bg(accent(0.25)),
      )
      .onClick(() => opts.onPaintToolPick(t.id));

  // Color picker is a known toolkit gap (`<input type=color>`) — driver-owned.
  const paintColorHost = new Box().w(28).h(22).tooltip("Color");
  const paintSize = new Slider({ min: 1, max: 12 })
    .value(1)
    .w(90)
    .tooltip("Size")
    .onInput((v) => opts.onPaintSize(v));

  const paintToolbar = new Toolbar()
    .children(PAINT_TOOLS.map(paintToolButton))
    .child(paintColorHost)
    .child(paintSize)
    .bindStyle(
      "display",
      computed(() => (paintActive.get() && !playActive.get() ? "flex" : "none")),
    );

  // ── Stage host (driver-owned card region) ─────────────────────────────────
  const stageHost = new Box().grow().minH(0).flexCol();

  // ── Statusbar ─────────────────────────────────────────────────────────────
  const prevBtn = new ToolButton()
    .icon("chevron-left")
    .tooltip("Previous Card")
    .onClick(() => opts.onPrev());
  const nextBtn = new ToolButton()
    .icon("chevron-right")
    .tooltip("Next Card")
    .onClick(() => opts.onNext());
  const label = new Box()
    .grow()
    .align("center")
    .cursor("pointer")
    .cls("yore-selectable")
    .bindText(cardLabel)
    .onClick((e) => opts.onCardLabelClick(e));
  const chip = new Box()
    .size(12)
    .letterSpacing(0.08)
    .upper()
    .color(accent())
    .padX(6)
    .padY(2)
    .mR(6)
    .rounded(3)
    .border(accent(0.5))
    .bindText(layerChip)
    .bindHidden(computed(() => layerChip.get() === ""));
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());

  const statusbar = new StatusBar()
    .items("center")
    .child(prevBtn)
    .child(label)
    .child(chip)
    .child(nextBtn)
    .child(shareStatus)
    .bindStyle(
      "display",
      computed(() => (playActive.get() ? "none" : "flex")),
    );

  const root = new Window(chrome)
    .flexCol()
    .fill()
    .bg(bgWindow())
    .color(fg())
    .children([toolbar, playBar, paintToolbar, stageHost, statusbar]);

  return {
    root,
    withStageHost: (fn) => stageHost.hostEl(fn),
    withPaintColorHost: (fn) => paintColorHost.hostEl(fn),
    setActiveTool: (tool) => activeTool.set(tool),
    setActivePaintTool: (tool) => activePaintTool.set(tool),
    setPaintActive: (active) => paintActive.set(active),
    setPlayActive: (active) => playActive.set(active),
    setBgActive: (active) => bgActive.set(active),
    setCardLabel: (text) => cardLabel.set(text),
    setLayerChip: (text) => layerChip.set(text),
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}
