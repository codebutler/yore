// Brush body view — the toolkit window for ONE brush window: the left toolbox
// (the shared ToolPalette: 8 tools 2-up, 4 size pips in its options slot), the fg/bg swatch stack + 28-color palette, and
// the yore-statusbar (tool name, coords, collab share-status chip). The center
// is the toolkit Artboard; brush-window.ts composes the artwork, preview, and
// cursor canvases into it and owns the size its resize handles propose. Everything else about a brush window (drawing, undo, file
// load/save, collab, peer windows, followById) is lifecycle in index.ts over
// the driver. Zero app CSS: fluent styles + token colors only (dark mode flips
// for free); the Win95 bevels are inset box-shadows off the accent token, same
// values the old style.css used.

import {
  Artboard,
  Box,
  Button,
  Icon,
  StatusBar,
  ToolPalette,
  Spacer,
  ShareStatus,
  signal,
  computed,
  effect,
  accentColor as accent,
  foregroundColor as fg,
  buttonColor as bgButton,
  windowColor as bgWindow,
  hexColor,
  rgbColor as rgb,
  type ShareStatusInfo,
  type Window,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { PALETTE } from "./palette.ts";
import { TOOLS, SIZES, toolLabel } from "./brush-model.ts";

export interface BrushViewOpts {
  onToolPick: (tool: string) => void;
  onSizePick: (size: number) => void;
  /** A palette swatch was pressed. `secondary` = right button → sets bg. */
  onColorPick: (hex: string, secondary: boolean) => void;
  onSwapColors: () => void;
  /** Clear Canvas: fill the board with the background colour (one undo step). */
  onClear: () => void;
  /** Optional mobile quick-action callbacks. */
  onUndo?: () => void;
  onRedo?: () => void;
  onFit?: () => void;
  onSave?: () => void;
  /** Start or stop YoreLink sharing. */
  onShare: (() => void) | (() => Promise<void> | undefined);
  /** A joining peer's window cannot start a share of its own. */
  canShare: boolean;
  onShareStatusClick: (() => void) | (() => Promise<void> | undefined);
}

export interface BrushViewHandle {
  root: Window;
  canvasHost: Artboard;
  setActiveTool(tool: string): void;
  setActiveSize(size: number): void;
  setFg(hex: string): void;
  setBg(hex: string): void;
  setStatus(text: string): void;
  setCoords(text: string): void;
  /** Keep the YoreLink command's label in step with whether the board is shared. */
  setSharing(on: boolean): void;
  /** A read-only window (a peer without a verified host) cannot draw or clear. */
  setReadOnly(on: boolean): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
}

function brushView(cx: ViewCx, opts: BrushViewOpts): BrushViewHandle {
  const mobile = isMobile();
  const activeTool = signal("pencil");
  const activeSize = signal(1);
  const fgColor = signal(hexColor("#000000"));
  const bgColor = signal(hexColor("#ffffff"));
  const statusText = signal(toolLabel("pencil"));
  const coordsText = signal("");
  const sharing = signal(false);
  const readOnly = signal(false);
  const { window } = cx;

  // ── Commands ────────────────────────────────────────────────────────────
  // One per tool (a plain letter, so it never fires while typing), Clear
  // Canvas and YoreLink. The ToolPalette below stays the picker; it and the
  // commands drive the same tool, so the palette follows a chord and the
  // chord's toggle follows a palette click.
  const toolCommands = TOOLS.map((tool) =>
    new Command(`brush.tool-${tool.id}`, tool.label)
      .icon(tool.icon)
      .group("Tools")
      .shortcut(tool.shortcut.toLowerCase())
      .bindChecked(computed(() => activeTool.get() === tool.id))
      .onRun(() => {
        opts.onToolPick(tool.id);
      }),
  );
  const clearCommand = new Command("brush.clear", "Clear Canvas")
    .icon("trash")
    .group("Image")
    .shortcut("delete", "backspace")
    .bindEnabled(computed(() => !readOnly.get()))
    .onRun(() => {
      opts.onClear();
    });
  // A joining peer's window has no YoreLink command: it leaves by closing.
  const shareCommand = opts.canShare
    ? new Command("brush.share", "YoreLink…")
        .icon("handshake")
        .group("Share")
        // A picture Brush could not open is not shared.
        .bindEnabled(computed(() => sharing.get() || !readOnly.get()))
        .onRun(() => opts.onShare())
    : null;
  if (shareCommand)
    effect(() => void shareCommand.label(sharing.get() ? "Stop YoreLink" : "YoreLink…"));
  for (const command of [...toolCommands, clearCommand, ...(shareCommand ? [shareCommand] : [])])
    window.addCommand(command);
  // The one row the titlebar menu appended.
  window.titleCommands(shareCommand ? ["brush.share"] : []);
  // A fresh Brush draws no toolbar strip: its commands are in the title
  // palette. Show Toolbar or Customize Toolbar… adds one.
  window.toolbar([], { id: "main" });

  // ── Toolbox: the shared tool palette, size pips in its options slot ────
  const sizePips = new Box()
    .flexCol()
    .gap(2)
    .children(
      SIZES.map((sz) =>
        new Box()
          .h(18)
          .flexRow()
          .items("center")
          .justify("center")
          .background(bgWindow())
          .border(accent(0.4))
          .cursor("pointer")
          .tooltip(sz.label)
          .child(new Box().w("80%").h(sz.bar).background(fg(0.85)).rounded(1))
          .hover(new Style().background(accent(0.08)))
          .bindSelected(computed(() => activeSize.get() === sz.size))
          .selectedStyle(new Style().background(accent(0.22)))
          .onClick(() => {
            opts.onSizePick(sz.size);
          }),
      ),
    );

  const toolbox = new ToolPalette()
    .groups([{ items: TOOLS }])
    .bindValue(activeTool)
    .onPick((tool) => {
      opts.onToolPick(tool);
    })
    .options(sizePips);

  // ── Canvas host: the toolkit Artboard (sunken backdrop, resize handles);
  // brush-window.ts fills it with the stacked canvases and owns the size ────
  const canvasHost = new Artboard();

  // ── Palette row: fg/bg swatch stack + 28-color grid ─────────────────────
  const swatchDim = mobile ? 22 : 16;
  const swatchStyle = (b: Box) =>
    b
      .absolute()
      .w(swatchDim)
      .h(swatchDim)
      .border(rgb(0, 0, 0, 0.6))
      .shadow(rgb(255, 255, 255, 0.25), 1, 1, 0, 0, true);
  const bgSwatch = swatchStyle(new Box()).right(0).bottom(0).bindBackground(bgColor);
  const fgSwatch = swatchStyle(new Box()).left(0).top(0).z(1).bindBackground(fgColor);
  const currentSwatch = new Box()
    .relative()
    .flexNone()
    .w(mobile ? 36 : 26)
    .h(mobile ? 36 : 26)
    .cursor("pointer")
    .tooltip("Swap colors")
    .children([bgSwatch, fgSwatch])
    .onClick(() => {
      opts.onSwapColors();
    });

  const cellSize = mobile ? 30 : 14;
  const paletteRow = (colors: string[]) =>
    new Box()
      .flexRow()
      .gap(mobile ? 4 : 2)
      .children(
        colors.map((color) =>
          new Box()
            .flexNone()
            .w(cellSize)
            .h(cellSize)
            .rounded(mobile ? 3 : 0)
            .background(hexColor(color))
            .border(rgb(0, 0, 0, 0.55))
            .cursor("pointer")
            .onRightClick(() => {})
            .onPointerPress((event) => {
              event.preventDefault();
              opts.onColorPick(color, event.button === 2);
            }),
        ),
      );

  const palette = new Box()
    .flexCol()
    .gap(mobile ? 4 : 2)
    .children([paletteRow(PALETTE.map((p) => p[0])), paletteRow(PALETTE.map((p) => p[1]))]);
  if (mobile) palette.grow().minW(0).scrollX();

  const paletteBand = new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .border(accent(0.4))
    .background(bgButton())
    .padX(6)
    .padY(mobile ? 6 : 4)
    .minH(mobile ? 76 : 36)
    .children([currentSwatch, palette]);

  let workspace: Box;
  let mobileBar: Box | null = null;
  if (mobile) {
    const actionBtn = (label: string, onClick: () => void) =>
      new Button(label)
        .look("tool")
        .focusOnPress(false)
        .flexNone()
        .h(34)
        .padX(10)
        .size(13)
        .ariaLabel(label)
        .onClick(onClick);
    mobileBar = new Box()
      .flexRow()
      .flexNone()
      .items("center")
      .gap(4)
      .padX(6)
      .padY(4)
      .scrollX()
      .borderBottom(accent(0.25))
      .background(bgButton())
      .children([
        actionBtn("Undo", () => {
          if (opts.onUndo) opts.onUndo();
          else void window.command("edit.undo")?.run();
        }),
        actionBtn("Redo", () => {
          if (opts.onRedo) opts.onRedo();
          else void window.command("edit.redo")?.run();
        }),
        actionBtn("Fit", () => {
          opts.onFit?.();
        }),
        actionBtn("Clear", () => {
          if (!readOnly.get()) opts.onClear();
        }),
        actionBtn("Save", () => {
          if (opts.onSave) opts.onSave();
          else void window.command("doc.save")?.run();
        }),
      ]);

    const mobileTools = new Box()
      .flexRow()
      .flexNone()
      .items("center")
      .gap(4)
      .padX(4)
      .padY(4)
      .scrollX()
      .border(accent(0.3))
      .background(bgButton())
      .children([
        ...TOOLS.map((tool) =>
          new Button()
            .look("tool")
            .focusOnPress(false)
            .flexNone()
            .w(36)
            .h(36)
            .minW(36)
            .p(0)
            .ariaLabel(tool.label)
            .child(new Icon(tool.icon).size(18))
            .bindPressed(computed(() => activeTool.get() === tool.id))
            .onClick(() => {
              opts.onToolPick(tool.id);
            }),
        ),
        new Box().flexNone().w(1).h(24).background(accent(0.25)),
        ...SIZES.map((sz) =>
          new Box()
            .flexNone()
            .w(32)
            .h(34)
            .flexRow()
            .items("center")
            .justify("center")
            .background(bgWindow())
            .border(accent(0.4))
            .rounded(3)
            .cursor("pointer")
            .ariaLabel(sz.label)
            .child(new Box().w("75%").h(sz.bar).background(fg(0.85)).rounded(1))
            .bindSelected(computed(() => activeSize.get() === sz.size))
            .selectedStyle(new Style().background(accent(0.22)))
            .onClick(() => {
              opts.onSizePick(sz.size);
            }),
        ),
      ]);

    workspace = new Box()
      .flexCol()
      .items("stretch")
      .grow()
      .minW(0)
      .minH(0)
      .gap(4)
      .p(4)
      .children([mobileTools, canvasHost, paletteBand]);
  } else {
    const rightCol = new Box()
      .flexCol()
      .grow()
      .minW(0)
      .minH(0)
      .gap(6)
      .children([canvasHost, paletteBand]);

    workspace = new Box()
      .flexRow()
      .items("stretch")
      .grow()
      .minH(0)
      .gap(6)
      .p(8)
      .children([toolbox, rightCol]);
  }

  // ── Statusbar ───────────────────────────────────────────────────────────
  const statusLabel = new Text().minW(60).foreground(fg(0.85)).bindText(statusText);
  const coordsLabel = new Text().minW(70).foreground(fg(0.55)).tabularNums().bindText(coordsText);
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  const statusbar = new StatusBar().gap(10).children([statusLabel, coordsLabel, new Spacer()]);
  statusbar.child(shareStatus);

  cx.window.flexCol().fill().background(bgWindow());
  const root = cx.window.children(
    mobileBar ? [mobileBar, workspace, statusbar] : [workspace, statusbar],
  );

  return {
    root,
    canvasHost,
    setActiveTool: (tool) => {
      activeTool.set(tool);
      statusText.set(toolLabel(tool));
    },
    setActiveSize: (size) => {
      activeSize.set(size);
    },
    setFg: (hex) => {
      fgColor.set(hexColor(hex));
    },
    setBg: (hex) => {
      bgColor.set(hexColor(hex));
    },
    setStatus: (text) => {
      statusText.set(text);
    },
    setCoords: (text) => {
      coordsText.set(text);
    },
    setSharing: (on) => {
      sharing.set(on);
    },
    setReadOnly: (on) => {
      readOnly.set(on);
    },
    setShareStatus: (info: ShareStatusInfo) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}

export function buildBrushView(window: Window, opts: BrushViewOpts): MountedView<BrushViewHandle> {
  return mountView(window, (cx) => brushView(cx, opts));
}
