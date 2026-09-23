// Slide body view — the toolkit window for ONE stack window: the authoring
// toolbar (tool buttons + card ops + play/present), the play bar (shown while
// a windowed Play run is live), the paint sub-toolbar (shown while the Paint
// tool is active), the card stage host, and the yore-statusbar (prev/next nav, a
// clickable card-label that opens the jump menu, a background-layer chip, and
// the collab share-status chip). The public Slide widget owns the card surface
// and reports semantic edits to slide-window.ts; file load/save, history,
// links, dialogs, collaboration, and presentation remain app policy.
// Zero app CSS: fluent styles + token colors only.

import {
  Box as ToolbarBox,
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
  accentColor,
  foregroundColor,
  windowColor,
  type PressSample,
  type ShareStatusInfo,
  type Window,
  Slide,
} from "../../../sdk/gui/toolkit.ts";
import { storage } from "../../app-state.ts";
import { slideDesignSurfaceEnabled } from "./slide-adapter.ts";
import { buildSlideDesignView, type SlideDesignView } from "./slide-design-view.ts";
import { Box } from "../../../sdk/gui/toolkit.ts";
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
  onCardLabelClick: (e: PressSample) => void;
  onPaintToolPick: (tool: string) => void;
  onPaintSize: (size: number) => void;
  onShareStatusClick: () => void;
}

export interface SlideViewHandle {
  root: Window;
  stageHost: Slide;
  author: SlideDesignView | null;
  paintColorHost: ToolbarBox;
  setActiveTool(tool: string): void;
  setActivePaintTool(tool: string): void;
  setPaintActive(active: boolean): void;
  setPlayActive(active: boolean): void;
  setBgActive(active: boolean): void;
  setCardLabel(text: string): void;
  setLayerChip(text: string): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
  /** null hides the read-only / session banner; a string shows it. */
  setBanner(text: string | null): void;
  /** Tool and card-mutation buttons. Navigation, play, and present stay live. */
  setAuthoringEnabled(enabled: boolean): void;
}

export function buildSlideView(window: Window, opts: SlideViewOpts): SlideViewHandle {
  const activeTool = signal("pointer");
  const activePaintTool = signal("pencil");
  const paintActive = signal(false);
  const playActive = signal(false);
  const bgActive = signal(false);
  const cardLabel = signal("Card 1 of 1");
  const layerChip = signal("");
  const bannerText = signal<string | null>(null);
  const authoringButtons: ToolButton[] = [];

  // Read-only / shared-session banner. Null hides it. Same narration as Text.
  const banner = new Box()
    .flexNone()
    .padX(10)
    .padY(4)
    .bg(foregroundColor(0.06))
    .borderBottom(foregroundColor(0.2))
    .size(13)
    .lineHeight(1.3)
    .bindText(computed(() => bannerText.get() ?? ""))
    .bindHidden(computed(() => bannerText.get() == null));

  // ── Authoring toolbar ─────────────────────────────────────────────────────
  const toolButton = (t: { id: string; glyph: string; label: string }) => {
    const button = new ToolButton()
      .icon(t.glyph)
      .tooltip(t.label)
      .selected(
        computed(() => activeTool.get() === t.id),
        (s) => s.bg(accentColor(0.25)),
      )
      .onClick(() => opts.onToolPick(t.id));
    authoringButtons.push(button);
    return button;
  };

  const actionButton = (glyph: string, tip: string, fn: () => void) =>
    new ToolButton().icon(glyph).tooltip(tip).onClick(fn);

  const authoringAction = (glyph: string, tip: string, fn: () => void) => {
    const button = actionButton(glyph, tip, fn);
    authoringButtons.push(button);
    return button;
  };

  const clipartBtn = authoringAction("images", "Insert Clipart", () => opts.onClipart());
  const bgToggleBtn = new ToolButton()
    .icon("section-copy")
    .tooltip("Edit Background")
    .selected(bgActive, (s) => s.bg(accentColor(0.25)))
    .onClick(() => opts.onBgToggle());

  // Visibility is driven via `display` (not `bindHidden`): the `hidden`
  // attribute's UA `display:none` is overridden by these widgets' explicit
  // inline/CSS `display:flex`, so we toggle display directly.
  const toolbar = new Toolbar()
    .children(TOOLS.filter((t) => t.id !== "paint").map(toolButton))
    .child(clipartBtn)
    .child(toolButton(TOOLS.find((t) => t.id === "paint")!));
  toolbar.child(new ToolbarSeparator());
  toolbar.child(bgToggleBtn);
  toolbar.child(new ToolbarSeparator());
  toolbar
    .child(authoringAction("plus", "New Card", () => opts.onNewCard()))
    .child(authoringAction("section-plus", "New Background", () => opts.onNewBg()))
    .child(authoringAction("copy", "Duplicate Card", () => opts.onDupCard()))
    .child(authoringAction("trash", "Delete Card", () => opts.onDeleteCard()));
  toolbar.child(new ToolbarSeparator());
  toolbar
    .child(actionButton("play", "Play", () => opts.onPlay()))
    .child(actionButton("expand", "Present (Fullscreen)", () => opts.onPresent()))
    .bindVisible(computed(() => !playActive.get()));

  // ── Play bar (visible only during a windowed Play run) ────────────────────
  const playBar = new Box()
    .flexRow()
    .items("center")
    .justify("between")
    .padX(6)
    .padY(2)
    .bg(accentColor(0.18))
    .borderBottom(accentColor(0.4))
    .size(12)
    .color(foregroundColor(0.85))
    .child(new Label().text("PLAYING").letterSpacing(0.08))
    .child(
      new Button("Stop")
        .size(13)
        .padX(10)
        .padY(2)
        .minW(0)
        .onClick(() => opts.onPlayStop()),
    )
    .bindVisible(playActive);

  // ── Paint sub-toolbar (visible only while the Paint tool is active) ───────
  const paintToolButton = (t: { id: string; glyph: string; label: string }) => {
    const button = new ToolButton()
      .icon(t.glyph)
      .tooltip(t.label)
      .selected(
        computed(() => activePaintTool.get() === t.id),
        (s) => s.bg(accentColor(0.25)),
      )
      .onClick(() => opts.onPaintToolPick(t.id));
    authoringButtons.push(button);
    return button;
  };

  // Parked host for the brush colour: slide-window.ts fills it with the
  // toolkit `ColorPicker` once the paint tools exist.
  const paintColorHost = new ToolbarBox().w(28).h(22).tooltip("Color");
  const paintSize = new Slider({ min: 1, max: 12 })
    .value(1)
    .w(90)
    .tooltip("Size")
    .onInput((v) => opts.onPaintSize(v));

  const paintToolbar = new Toolbar()
    .children(PAINT_TOOLS.map(paintToolButton))
    .child(paintColorHost);
  paintToolbar.child(paintSize);
  paintToolbar.bindVisible(computed(() => paintActive.get() && !playActive.get()));

  // ── Semantic card editor ──────────────────────────────────────────────────
  const stageHost = new Slide().grow().minH(0).flexCol();
  const author = slideDesignSurfaceEnabled(storage.get("yore.slide.designSurface"))
    ? buildSlideDesignView(playActive)
    : null;
  const stage = author
    ? new Box()
        .grow()
        .minH(0)
        .flexCol()
        .children([author.root, stageHost.bindVisible(playActive)])
    : stageHost;

  // ── Statusbar ─────────────────────────────────────────────────────────────
  const prevBtn = new ToolButton()
    .icon("chevron-left")
    .tooltip("Previous Card")
    .onClick(() => opts.onPrev());
  const nextBtn = new ToolButton()
    .icon("chevron-right")
    .tooltip("Next Card")
    .onClick(() => opts.onNext());
  const label = new ToolbarBox()
    .grow()
    .align("center")
    .cursor("pointer")
    .selectable()
    .bindText(cardLabel)
    .onClick((e) => opts.onCardLabelClick(e));
  const chip = new ToolbarBox()
    .size(12)
    .letterSpacing(0.08)
    .uppercase()
    .color(accentColor())
    .padX(6)
    .padY(2)
    .mR(6)
    .rounded(3)
    .border(accentColor(0.5))
    .bindText(layerChip)
    .bindHidden(computed(() => layerChip.get() === ""));
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());

  const statusbar = new StatusBar()
    .items("center")
    .child(prevBtn)
    .child(label)
    .child(chip)
    .child(nextBtn);
  statusbar.child(shareStatus);
  statusbar.bindVisible(computed(() => !playActive.get()));

  const root = window;
  root
    .flexCol()
    .fill()
    .bg(windowColor())
    .color(foregroundColor())
    .children([banner, toolbar, playBar, paintToolbar, stage, statusbar]);
  return {
    root,
    stageHost,
    author,
    paintColorHost,
    setActiveTool: (tool) => activeTool.set(tool),
    setActivePaintTool: (tool) => activePaintTool.set(tool),
    setPaintActive: (active) => paintActive.set(active),
    setPlayActive: (active) => playActive.set(active),
    setBgActive: (active) => bgActive.set(active),
    setCardLabel: (text) => cardLabel.set(text),
    setLayerChip: (text) => layerChip.set(text),
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
    setBanner: (text) => bannerText.set(text),
    setAuthoringEnabled: (enabled) => {
      for (const button of authoringButtons) button.disabled(!enabled);
    },
  };
}
