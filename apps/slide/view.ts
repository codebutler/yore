// Slide body view — the toolkit window for ONE stack window: the authoring
// toolbar (background toggle + card ops + play/present), the play bar (shown
// while a windowed Play run is live), the left tool palette (the authoring
// tools, plus the paint sub-tools, colour and size while Paint is active), the
// card stage host, and the yore-statusbar (prev/next nav, a
// clickable card-label that opens the jump menu, a background-layer chip, and
// the collab share-status chip). The public Slide widget owns the card surface
// and reports semantic edits to slide-window.ts; file load/save, history,
// links, dialogs, collaboration, and presentation remain app policy.
// Zero app CSS: fluent styles + token colors only.

import {
  Box as ToolbarBox,
  Toolbar,
  ToolbarSeparator,
  Button,
  Slider,
  StatusBar,
  ShareStatus,
  ToolPalette,
  signal,
  computed,
  effect,
  accentColor,
  foregroundColor,
  windowColor,
  type PressSample,
  type ShareStatusInfo,
  type Window,
  Slide,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { buildSlideDesignView, type SlideDesignView } from "./slide-design-view.ts";
import { Box } from "../../sdk/gui/toolkit.ts";
import { TOOLS, PAINT_TOOLS } from "./slide-model.ts";

export interface SlideViewOpts {
  onToolPick: (tool: string) => void;
  onClipart: () => void;
  onBgToggle: () => void;
  onNewCard: () => void;
  onNewBg: () => void;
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
  author: SlideDesignView;
  paintColorHost: ToolbarBox;
  setActiveTool(tool: string): void;
  setActivePaintTool(tool: string): void;
  setPaintActive(active: boolean): void;
  setPlayActive(active: boolean): void;
  setBgActive(active: boolean): void;
  setCardLabel(text: string): void;
  setLayerChip(text: string): void;
  /** The proposed stack size while a resize handle drags; null hides it. */
  setSizeReadout(text: string | null): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
  /** null hides the read-only / session banner; a string shows it. */
  setBanner(text: string | null): void;
  /** Tool palette and card editing commands. A read-only peer's palette stays
   *  visible, inert, and dimmed. Play, Present, navigation and the background
   *  view toggle stay available. */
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
  const sizeReadout = signal<string | null>(null);
  const bannerText = signal<string | null>(null);
  const authoringButtons: Button[] = [];
  const authoringEnabled = signal(true);

  // Read-only / shared-session banner. Null hides it. Same narration as Text.
  const banner = new Box()
    .flexNone()
    .padX(10)
    .padY(4)
    .background(foregroundColor(0.06))
    .borderBottom(foregroundColor(0.2))
    .size(13)
    .lineHeight(1.3)
    .bindText(computed(() => bannerText.get() ?? ""))
    .bindHidden(computed(() => bannerText.get() == null));

  // ── Tool palette (left) + authoring toolbar ─────────────────────────────
  // The authoring tools and Insert Clipart live in the shared ToolPalette.
  // Paint's sub-tools are a second selection set in the same palette, shown
  // only while Paint is the tool, with the brush colour and size under them.
  const asTool = (t: { id: string; glyph: string; label: string }) => ({
    id: t.id,
    icon: t.glyph,
    label: t.label,
  });
  // Parked host for the brush colour: slide-window.ts fills it with the
  // toolkit `ColorPicker` once the paint tools exist.
  const paintColorHost = new ToolbarBox().w(28).h(22).tooltip("Color");
  const paintSize = new Slider({ min: 1, max: 12 })
    .value(1)
    .m(0)
    .w("100%")
    .tooltip("Size")
    .onInput((v) => opts.onPaintSize(v));
  const paintOptions = new Box().flexCol().gap(6).children([paintColorHost, paintSize]);
  const palette = new ToolPalette()
    .groups([
      { items: TOOLS.map(asTool) },
      { items: [{ kind: "action", id: "clipart", icon: "images", label: "Insert Clipart" }] },
      { id: "paint", own: true, items: PAINT_TOOLS.map(asTool) },
    ])
    .bindValue(activeTool)
    .onPick((tool) => opts.onToolPick(tool))
    .onAction(() => opts.onClipart())
    .onGroupPick(({ tool }) => opts.onPaintToolPick(tool))
    .options(paintOptions)
    .bindOptionsVisible(paintActive)
    .m(6)
    .bindVisible(computed(() => !playActive.get()))
    // A read-only peer keeps the palette in view. Inert takes the tools,
    // Insert Clipart and paint options out of pointer and focus input, and
    // the dimming shows why.
    .bindInert(computed(() => !authoringEnabled.get()))
    .bindOpacity(computed(() => (authoringEnabled.get() ? 1 : 0.45)));
  // Paint's sub-tools show only while Paint is the tool.
  palette.own(effect(() => palette.groupValue("paint", activePaintTool.get())));
  palette.own(effect(() => palette.groupVisible("paint", paintActive.get())));

  const actionButton = (glyph: string, tip: string, fn: () => void) =>
    new Button().look("tool").icon(glyph).tooltip(tip).onClick(fn);
  const authoringAction = (glyph: string, tip: string, fn: () => void) => {
    const button = actionButton(glyph, tip, fn);
    authoringButtons.push(button);
    return button;
  };

  const bgToggleBtn = new Button()
    .look("tool")
    .icon("section-copy")
    .tooltip("Edit Background")
    .bindSelected(bgActive)
    .selectedStyle(new Style().background(accentColor(0.25)))
    .onClick(() => opts.onBgToggle());

  // Visibility is driven via `display` (not `bindHidden`): the `hidden`
  // attribute's UA `display:none` is overridden by these widgets' explicit
  // inline/CSS `display:flex`, so we toggle display directly.
  const toolbar = new Toolbar().child(bgToggleBtn);
  toolbar.child(new ToolbarSeparator());
  toolbar
    .child(authoringAction("plus", "New Card", () => opts.onNewCard()))
    .child(authoringAction("section-plus", "New Background", () => opts.onNewBg()))
    // Duplicate Card is not a toolbar button (gui-apps.md's toolbar rule):
    // it lives in the card's right-click menu, the titlebar menu's Card
    // submenu and on Ctrl/⌘+D, like Undo/Redo/History.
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
    .background(accentColor(0.18))
    .borderBottom(accentColor(0.4))
    .size(12)
    .foreground(foregroundColor(0.85))
    .child(new Text().text("PLAYING").letterSpacing(0.08))
    .child(
      new Button("Stop")
        .size(13)
        .padX(10)
        .padY(2)
        .minW(0)
        .onClick(() => opts.onPlayStop()),
    )
    .bindVisible(playActive);

  // ── Semantic card editor ──────────────────────────────────────────────────
  const stageHost = new Slide().grow().minH(0).flexCol();
  const author = buildSlideDesignView(playActive);
  const stage = new Box()
    .grow()
    .minH(0)
    .flexCol()
    .children([author.root, stageHost.bindVisible(playActive)]);

  // ── Statusbar ─────────────────────────────────────────────────────────────
  const prevBtn = new Button()
    .look("tool")
    .icon("chevron-left")
    .tooltip("Previous Card")
    .onClick(() => opts.onPrev());
  const nextBtn = new Button()
    .look("tool")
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
    .foreground(accentColor())
    .padX(6)
    .padY(2)
    .mR(6)
    .rounded(3)
    .border(accentColor(0.5))
    .bindText(layerChip)
    .bindHidden(computed(() => layerChip.get() === ""));
  const readout = new ToolbarBox()
    .size(12)
    .mR(6)
    .foreground(foregroundColor(0.75))
    .bindText(computed(() => sizeReadout.get() ?? ""))
    .bindHidden(computed(() => sizeReadout.get() == null));
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());

  const statusbar = new StatusBar()
    .items("center")
    .child(prevBtn)
    .child(label)
    .child(readout)
    .child(chip)
    .child(nextBtn);
  statusbar.child(shareStatus);
  statusbar.bindVisible(computed(() => !playActive.get()));

  const root = window;
  root
    .flexCol()
    .fill()
    .background(windowColor())
    .foreground(foregroundColor())
    .children([
      banner,
      toolbar,
      playBar,
      new Box().flexRow().items("stretch").grow().minH(0).children([palette, stage]),
      statusbar,
    ]);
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
    setSizeReadout: (text) => sizeReadout.set(text),
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
    setBanner: (text) => bannerText.set(text),
    setAuthoringEnabled: (enabled) => {
      for (const button of authoringButtons) button.enabled(enabled);
      authoringEnabled.set(enabled);
    },
  };
}
