// Slide body view — the toolkit window for ONE stack window: the window's
// commands (Card, Show, File, Share) with their title list, the toolbar slot
// (background toggle + card ops + play/present, hidden while a windowed Play
// run is live), the play bar (shown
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
  Text,
} from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";
import { buildSlideDesignView, type SlideDesignView } from "./slide-design-view.ts";
import { Box } from "../../sdk/gui/toolkit.ts";
import { TOOLS, PAINT_TOOLS } from "./slide-model.ts";

export interface SlideViewOpts {
  onToolPick: (tool: string) => void;
  onClipart: () => void;
  onBgToggle: () => void;
  onNewCard: () => void;
  onNewBg: () => void;
  onDuplicateCard: () => void;
  onDeleteCard: () => unknown;
  onPrint: () => void;
  /** Starts or stops sharing the stack. */
  onShare: (() => void) | (() => Promise<void> | undefined);
  /** Whether this window may start a share (a joining peer's cannot). */
  canShare: boolean;
  onPlay: () => void;
  onPresent: () => void;
  onPlayStop: () => unknown;
  onPrev: () => unknown;
  onNext: () => unknown;
  /** The card label was clicked — open the jump menu anchored at its bounds. */
  onCardLabelClick: (e: PressSample) => unknown;
  onPaintToolPick: (tool: string) => void;
  onPaintSize: (size: number) => void;
  onShareStatusClick: (() => void) | (() => Promise<void> | undefined);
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
  /** Whether the stack is being shared (the YoreLink command's label). */
  setSharing(on: boolean): void;
  setCardLabel(text: string): void;
  /** How many cards the stack has; the last card cannot be deleted. */
  setCardCount(count: number): void;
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
  /** Whether a card's text is being edited in place: Duplicate Card is off
   *  then, so Ctrl/Cmd+D stays with the text (as the author keys did). */
  setEditingText(editing: boolean): void;
}

function slideView(window: Window, opts: SlideViewOpts): SlideViewHandle {
  const activeTool = signal("pointer");
  const activePaintTool = signal("pencil");
  const paintActive = signal(false);
  const playActive = signal(false);
  const bgActive = signal(false);
  const cardLabel = signal("Card 1 of 1");
  const cardCount = signal(1);
  const layerChip = signal("");
  const sizeReadout = signal<string | null>(null);
  const bannerText = signal<string | null>(null);
  const authoringEnabled = signal(true);
  const editingText = signal(false);
  const sharing = signal(false);

  // ── Commands ──────────────────────────────────────────────────────────────
  // Every former toolbar button and titlebar row is a command. The Card
  // commands follow the authoring gate (a read-only peer, a Play run); Play,
  // Present, Print and the background view stay available.
  const editBackground = new Command("slide.edit-background", "Edit Background")
    .icon("section-copy")
    .group("Card")
    .bindChecked(bgActive)
    .onRun(() => {
      opts.onBgToggle();
    });
  const newCard = new Command("slide.new-card", "New Card")
    .icon("plus")
    .group("Card")
    .bindEnabled(authoringEnabled)
    .onRun(() => {
      opts.onNewCard();
    });
  const newBackground = new Command("slide.new-background", "New Background")
    .icon("section-plus")
    .group("Card")
    .bindEnabled(authoringEnabled)
    .onRun(() => {
      opts.onNewBg();
    });
  const duplicateCard = new Command("slide.duplicate-card", "Duplicate Card")
    .icon("copy")
    .group("Card")
    .shortcut("mod+d")
    .bindEnabled(computed(() => authoringEnabled.get() && !editingText.get()))
    .onRun(() => {
      opts.onDuplicateCard();
    });
  const deleteCard = new Command("slide.delete-card", "Delete Card")
    .icon("trash")
    .group("Card")
    .bindEnabled(computed(() => authoringEnabled.get() && cardCount.get() > 1))
    .onRun(() => {
      return opts.onDeleteCard();
    });
  const cardCommand = new Command("slide.card", "Card")
    .group("Card")
    .submenu([newCard, duplicateCard, deleteCard]);
  const playCommand = new Command("slide.play", "Play")
    .icon("play")
    .group("Show")
    .onRun(() => {
      opts.onPlay();
    });
  const presentCommand = new Command("slide.present", "Present")
    .icon("expand")
    .group("Show")
    .onRun(() => {
      opts.onPresent();
    });
  const printCommand = new Command("slide.print", "Print…")
    .icon("printer")
    .group("File")
    .shortcut("mod+p")
    .onRun(() => {
      opts.onPrint();
    });
  // A joining peer's window has no YoreLink command: it leaves by closing.
  const shareCommand = opts.canShare
    ? new Command("slide.share", "YoreLink…")
        .icon("handshake")
        .group("Share")
        .onRun(() => opts.onShare())
    : null;
  if (shareCommand)
    effect(() => void shareCommand.label(sharing.get() ? "Stop YoreLink" : "YoreLink…"));
  for (const command of [
    editBackground,
    newCard,
    newBackground,
    duplicateCard,
    deleteCard,
    cardCommand,
    playCommand,
    presentCommand,
    printCommand,
    ...(shareCommand ? [shareCommand] : []),
  ])
    window.addCommand(command);
  // The rows the titlebar menu appended, in the order it showed them.
  window.titleCommands(
    shareCommand
      ? ["slide.print", "slide.card", "separator", "slide.share"]
      : ["slide.print", "slide.card"],
  );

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
    .onInput((v) => {
      opts.onPaintSize(v);
    });
  const paintOptions = new Box().flexCol().gap(6).children([paintColorHost, paintSize]);
  const palette = new ToolPalette()
    .groups([
      { items: TOOLS.map(asTool) },
      { items: [{ kind: "action", id: "clipart", icon: "images", label: "Insert Clipart" }] },
      { id: "paint", own: true, items: PAINT_TOOLS.map(asTool) },
    ])
    .bindValue(activeTool)
    .onPick((tool) => {
      opts.onToolPick(tool);
    })
    .onAction(() => {
      opts.onClipart();
    })
    .onGroupPick(({ tool }) => {
      opts.onPaintToolPick(tool);
    })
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

  // The slot: the former top toolbar, in its order. Play hides it, as it hid
  // the toolbar (the play bar takes its place).
  window.toolbar(
    [
      "slide.edit-background",
      "separator",
      "slide.new-card",
      "slide.new-background",
      "slide.delete-card",
      "separator",
      "slide.play",
      "slide.present",
    ],
    { id: "main" },
  );
  window.bindToolbarVisible(computed(() => !playActive.get()));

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
      playBar,
      new Box().flexRow().items("stretch").grow().minH(0).children([palette, stage]),
      statusbar,
    ]);
  return {
    root,
    stageHost,
    author,
    paintColorHost,
    setActiveTool: (tool) => {
      activeTool.set(tool);
    },
    setActivePaintTool: (tool) => {
      activePaintTool.set(tool);
    },
    setPaintActive: (active) => {
      paintActive.set(active);
    },
    setPlayActive: (active) => {
      playActive.set(active);
    },
    setBgActive: (active) => {
      bgActive.set(active);
    },
    setSharing: (on) => {
      sharing.set(on);
    },
    setCardLabel: (text) => {
      cardLabel.set(text);
    },
    setCardCount: (count) => {
      cardCount.set(count);
    },
    setLayerChip: (text) => {
      layerChip.set(text);
    },
    setSizeReadout: (text) => {
      sizeReadout.set(text);
    },
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
    setBanner: (text) => {
      bannerText.set(text);
    },
    setAuthoringEnabled: (enabled) => {
      authoringEnabled.set(enabled);
    },
    setEditingText: (editing) => {
      editingText.set(editing);
    },
  };
}

export function buildSlideView(window: Window, opts: SlideViewOpts): MountedView<SlideViewHandle> {
  return mountView(window, (cx) => slideView(cx.window, opts));
}
