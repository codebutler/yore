// App-owned launcher UI composed from ordinary toolkit controls.
import {
  Box,
  Button,
  EmptyState,
  Icon,
  IconGrid,
  Image,
  SearchField,
  Text,
  Progress,
  Toolbar,
  hexColor,
  rgbColor,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { computed, effect, signal } from "../../sdk/std/signal.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { createWasm4Store, type CatalogGame } from "./store.ts";
import { Wasm4Console } from "./player.ts";
import { createWasm4Netplay } from "./net.ts";
import {
  confirmDialog,
  openFileDialog,
  promptDialog,
  saveFileDialog,
} from "../../sdk/system/dialog.ts";
import { readBlob, writeBlob, folder } from "../../sdk/system/files.ts";
import { isMobile, isTouch } from "../../sdk/system/environment.ts";
import { Command } from "../../sdk/gui/commands.ts";
const COLORS = [
  "#3b5dc9",
  "#257179",
  "#38b764",
  "#b13e53",
  "#5d275d",
  "#29366f",
  "#41a6f6",
  "#7b5e2a",
];
/** The window's commands. The driver gives `open` its behaviour; the rest run
 *  against the player here. */
export interface Wasm4Commands {
  open: Command;
  launcher: Command;
  saveState: Command;
  loadState: Command;
  restart: Command;
  screenshot: Command;
  importDisk: Command;
  exportDisk: Command;
  clearDisk: Command;
  hostNetplay: Command;
  joinNetplay: Command;
  leaveNetplay: Command;
}
export interface Wasm4View {
  root: Window;
  console: Wasm4Console;
  commands: Wasm4Commands;
  showError(message: string): void;
}
function wasm4View(cx: ViewCx): Wasm4View {
  const notice = signal("");
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  cx.window.own(() => {
    if (noticeTimer) clearTimeout(noticeTimer);
  });
  const store = createWasm4Store();
  cx.window.own(() => {
    store.dispose();
  });
  const showNotice = (message: string) => {
    notice.set(message);
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      notice.set("");
    }, 2_000);
  };
  const netplayActive = signal(false);
  const player = new Wasm4Console()
    .absolute()
    .inset(0)
    .w("100%")
    .h("100%")
    .bindHidden(computed(() => store.mode.get() !== "playing" && store.mode.get() !== "loading"))
    .onState(store.playerState)
    .onNotice(showNotice);
  const netplay = createWasm4Netplay({
    onStatus(status) {
      netplayActive.set(status.active);
      player.setNetplay(status.active, status.playerIndex);
    },
    onRemoteGamepad(playerIndex, mask) {
      player.setRemoteGamepad(playerIndex, mask);
    },
    exportState: () => player.exportState(),
    importState: (state) => player.importState(state),
    onNotice: showNotice,
  });
  player.onLocalInput((mask) => {
    netplay.sendLocalInput(mask);
  });
  cx.window.own(() => {
    netplay.leave();
  });
  const grid = new IconGrid().tileWidth(104).gridAutoColumns(104).gap(6).p(8).alignContent("start");
  const launch = (game: CatalogGame) => {
    void store.launch(game).then((cart) => {
      if (cart) player.openCart(cart.bytes, cart.name);
    });
  };
  grid.onOpen((id) => {
    const game = store.games.get().find((game) => game.slug === id);
    if (game) launch(game);
  });
  effect(() => {
    grid.clear();
    for (const game of store.visible.get()) {
      const image = new Image()
        .lazy()
        .fill()
        .pixelated()
        .widthSizing("fill")
        .heightSizing("hug")
        .aspectRatio(1)
        .fit("cover");
      const tile = new Box()
        .flexCol()
        .clip()
        .cursor("pointer")
        .background(hexColor(colorForGame(game, store.games.get())))
        .w("100%")
        .tooltip(game.label)
        .onClick(() => {
          launch(game);
        })
        .children([
          image,
          new Text(game.label)
            .size(11)
            .lineHeight(1.6)
            .textAlign("left")
            .padX(7)
            .padY(4)
            .ellipsis()
            .foreground(hexColor("#f4f4f4")),
        ]);
      let visible = false;
      tile.observeVisibility(
        grid,
        200,
        () => {
          visible = true;
          void store.thumbnail(game).then((url) => {
            if (visible && tile.lifecycle !== "disposed") image.source(url);
          });
        },
        () => {
          visible = false;
          image.source(null);
        },
      );
      grid.tile(tile, { id: game.slug });
      grid.tileWidget(game.slug)?.p(0).w("100%").maxW(168).items("stretch");
    }
  });
  const catalog = new Box()
    .fill()
    .flexCol()
    .bindHidden(computed(() => store.mode.get() !== "catalog"))
    .children([
      new Toolbar().children([
        new SearchField({ placeholder: "Search games…" }).grow().onInput((value) => {
          store.query.set(value);
        }),
      ]),
      new Box()
        .grow()
        .minH(0)
        .relative()
        .flexCol()
        .children([
          grid,
          new EmptyState(undefined, { variant: "overlay" })
            .bindText(computed(() => store.message.get() || "No games found."))
            .bindHidden(computed(() => store.visible.get().length > 0)),
        ]),
    ]);
  const back = () => {
    netplay.leave();
    player.stop();
    store.back();
  };
  const overlay = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(14)
    .p(24)
    .background(hexColor("#1a1c2c"))
    .foreground(hexColor("#94b0c2"))
    .bindHidden(computed(() => store.mode.get() !== "loading" && store.mode.get() !== "error"))
    .children([
      new Progress().w(180).bindHidden(computed(() => store.mode.get() !== "loading")),
      new Icon("info-box")
        .w(32)
        .h(32)
        .bindHidden(computed(() => store.mode.get() !== "error")),
      new Text().bindText(store.message).size(14).textAlign("center"),
      new Button("Back to Launcher").onClick(back).tooltip("Cancel and return to games"),
    ]);
  const diskError = (error: unknown) => {
    console.warn("[wasm4] file action failed", error);
    notice.set(error instanceof Error ? error.message : String(error));
  };
  const importDisk = async () => {
    const path = await openFileDialog({
      title: "Import WASM-4 Disk",
      folder: folder("home"),
      parent: cx.window,
    });
    if (!path) return;
    try {
      await player.importDisk(new Uint8Array(await (await readBlob(path)).arrayBuffer()));
    } catch (error) {
      diskError(error);
    }
  };
  const exportDisk = async () => {
    try {
      const bytes = await player.exportDisk();
      const path = await saveFileDialog({
        title: "Export WASM-4 Disk",
        folder: folder("documents"),
        name: "cartridge.disk",
        parent: cx.window,
      });
      if (!path) return;
      await writeBlob(path, bytes);
      notice.set("Disk exported");
    } catch (error) {
      diskError(error);
    }
  };
  const clearDisk = async () => {
    if (
      !(await confirmDialog("Clear this cartridge's saved disk?", {
        title: "Clear WASM-4 Disk",
        okLabel: "Clear Disk",
        cancelLabel: "Cancel",
        parent: cx.window,
      }))
    )
      return;
    try {
      await player.importDisk(new Uint8Array());
      notice.set("Disk cleared");
    } catch (error) {
      diskError(error);
    }
  };
  const exportFrame = async () => {
    try {
      const bytes = player.framePng();
      const path = await saveFileDialog({
        title: "Save WASM-4 Screenshot",
        folder: folder("documents"),
        name: "wasm4-screenshot.png",
        parent: cx.window,
      });
      if (!path) return;
      await writeBlob(path, bytes);
      notice.set("Screenshot saved");
    } catch (error) {
      diskError(error);
    }
  };
  const hostNetplay = async () => {
    try {
      const code = await netplay.host();
      showNotice(`Hosting netplay room: ${code}`);
    } catch (error) {
      diskError(error);
    }
  };
  const joinNetplay = async () => {
    const code = await promptDialog("Enter a WASM-4 netplay room code:", {
      title: "Join Netplay Room",
      okLabel: "Join",
      cancelLabel: "Cancel",
      trim: true,
      parent: cx.window,
    });
    if (!code) return;
    try {
      await netplay.join(code);
      showNotice(`Joined netplay room: ${code}`);
    } catch (error) {
      diskError(error);
    }
  };
  const leaveNetplay = () => {
    const guest = netplay.status().role === "guest";
    netplay.leave();
    showNotice(guest ? "Left netplay room. Restart for your own saved disk." : "Left netplay room");
  };
  // Save/Load/Restart were text buttons: no glyph, so the toolbar shows their
  // label as before. They (and the disk commands) need a running cartridge.
  const playing = computed(() => store.mode.get() === "playing");
  const canLeaveNetplay = computed(() => playing.get() && netplayActive.get());
  const commands = {
    open: new Command("wasm4.open", "Open Cartridge…")
      .group("File")
      .icon("folder")
      .shortcut("mod+o")
      .tooltip("Open a cartridge from Files"),
    launcher: new Command("wasm4.launcher", "Back to Launcher")
      .group("File")
      .icon("arrow-left")
      .bindEnabled(playing)
      .onRun(back),
    saveState: new Command("wasm4.save-state", "Save")
      .group("Game")
      .shortcut("2")
      .tooltip("Save state")
      .bindEnabled(playing)
      .onRun(() => void player.saveState()),
    loadState: new Command("wasm4.load-state", "Load")
      .group("Game")
      .shortcut("4")
      .tooltip("Load state")
      .bindEnabled(playing)
      .onRun(() => void player.loadState()),
    restart: new Command("wasm4.restart", "Restart")
      .group("Game")
      .shortcut("r")
      .tooltip("Restart cartridge")
      .bindEnabled(playing)
      .onRun(() => void player.restart()),
    screenshot: new Command("wasm4.screenshot", "Save Screenshot…")
      .group("File")
      .bindEnabled(playing)
      .onRun(() => exportFrame()),
    importDisk: new Command("wasm4.import-disk", "Import Disk…")
      .group("Disk")
      .bindEnabled(playing)
      .onRun(() => importDisk()),
    exportDisk: new Command("wasm4.export-disk", "Export Disk…")
      .group("Disk")
      .bindEnabled(playing)
      .onRun(() => exportDisk()),
    clearDisk: new Command("wasm4.clear-disk", "Clear Disk…")
      .group("Disk")
      .bindEnabled(playing)
      .onRun(() => clearDisk()),
    hostNetplay: new Command("wasm4.host-netplay", "Host Netplay")
      .group("Netplay")
      .bindEnabled(playing)
      .onRun(() => hostNetplay()),
    joinNetplay: new Command("wasm4.join-netplay", "Join Netplay…")
      .group("Netplay")
      .bindEnabled(playing)
      .onRun(() => joinNetplay()),
    leaveNetplay: new Command("wasm4.leave-netplay", "Leave Netplay")
      .group("Netplay")
      .bindEnabled(canLeaveNetplay)
      .onRun(leaveNetplay),
  } satisfies Wasm4Commands;
  for (const command of Object.values(commands)) cx.window.addCommand(command);
  cx.window.titleCommands([
    "wasm4.open",
    "wasm4.screenshot",
    "separator",
    "wasm4.import-disk",
    "wasm4.export-disk",
    "wasm4.clear-disk",
    "separator",
    "wasm4.host-netplay",
    "wasm4.join-netplay",
    "wasm4.leave-netplay",
  ]);
  cx.window.toolbar(
    [
      "wasm4.open",
      "wasm4.launcher",
      "separator",
      "wasm4.save-state",
      "wasm4.load-state",
      "wasm4.restart",
    ],
    { id: "main" },
  );
  const touches = new Map<number, number>();
  const dpadMask = signal(0);
  const syncTouch = () => {
    let mask = 0;
    for (const button of touches.values()) mask |= button;
    dpadMask.set(mask & (16 | 32 | 64 | 128));
    player.virtualGamepad(mask);
  };
  const acceptsVirtualPointer = (pointerType: string): boolean =>
    pointerType === "touch" || isMobile();
  const dpadDirectionForPoint = (
    x: number,
    y: number,
    rect: { left: number; top: number; width: number; height: number },
  ): number => {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = x - cx;
    const dy = y - cy;
    const deadzone = 12;
    if (Math.hypot(dx, dy) < deadzone) return 0;
    let mask = 0;
    if (dx < -deadzone) mask |= 16;
    if (dx > deadzone) mask |= 32;
    if (dy < -deadzone) mask |= 64;
    if (dy > deadzone) mask |= 128;
    return mask;
  };
  const dpadCell = (label: string, bit: number): Box =>
    new Box()
      .w(43)
      .h(43)
      .flexRow()
      .items("center")
      .justify("center")
      .rounded(10)
      .bindBackground(
        computed(() =>
          (dpadMask.get() & bit) !== 0 ? rgbColor(169, 54, 113, 0.9) : rgbColor(40, 43, 58, 0.83),
        ),
      )
      .border(rgbColor(169, 54, 113, 0.9))
      .noPointer()
      .foreground(hexColor("#f4f4f4"))
      .child(new Text(label).size(22));
  const dpad = new Box()
    .absolute()
    .left(16)
    .bottom(16)
    .flexCol()
    .items("center")
    .gap(2)
    .pointerEvents("auto")
    .ownsTouch()
    .children([
      dpadCell("↑", 64),
      new Box()
        .flexRow()
        .gap(2)
        .noPointer()
        .children([dpadCell("←", 16), new Box().w(43).h(43).noPointer(), dpadCell("→", 32)]),
      dpadCell("↓", 128),
    ]);
  const dpadPointers = new Set<number>();
  dpad.onPointer((event) => {
    if (!acceptsVirtualPointer(event.pointerType)) return;
    if (event.phase === "down") {
      dpadPointers.add(event.pointerId);
      dpad.capturePointer(event.pointerId);
      touches.set(
        event.pointerId,
        dpadDirectionForPoint(event.clientX, event.clientY, dpad.rect()),
      );
      syncTouch();
      return { type: "prevent-default" };
    }
    if (event.phase === "move") {
      if (!dpadPointers.has(event.pointerId)) return;
      touches.set(
        event.pointerId,
        dpadDirectionForPoint(event.clientX, event.clientY, dpad.rect()),
      );
      syncTouch();
      return { type: "prevent-default" };
    }
    if (event.phase === "up" || event.phase === "cancel") {
      dpadPointers.delete(event.pointerId);
      touches.delete(event.pointerId);
      dpad.releasePointer(event.pointerId);
      syncTouch();
      return { type: "prevent-default" };
    }
    return undefined;
  });
  const touchButton = (label: string, button: number): Box => {
    const active = signal(false);
    const control = new Box()
      .w(48)
      .h(48)
      .flexRow()
      .items("center")
      .justify("center")
      .rounded(12)
      .bindBackground(
        computed(() => (active.get() ? rgbColor(169, 54, 113, 0.9) : rgbColor(40, 43, 58, 0.83))),
      )
      .border(rgbColor(169, 54, 113, 0.9))
      .pointerEvents("auto")
      .ownsTouch()
      .foreground(hexColor("#f4f4f4"))
      .child(new Text(label).size(22));
    control.onPointer((event) => {
      if (!acceptsVirtualPointer(event.pointerType)) return;
      if (event.phase === "down") {
        active.set(true);
        touches.set(event.pointerId, button);
        control.capturePointer(event.pointerId);
      } else if (event.phase === "up" || event.phase === "cancel") {
        active.set(false);
        touches.delete(event.pointerId);
        control.releasePointer(event.pointerId);
      }
      syncTouch();
      return { type: "prevent-default" };
    });
    return control;
  };
  const touchControls = new Box()
    .absolute()
    .inset(0)
    .z(15)
    .noPointer()
    .bindHidden(computed(() => !(isTouch() || isMobile()) || store.mode.get() !== "playing"))
    .children([
      dpad,
      new Box()
        .absolute()
        .right(16)
        .bottom(26)
        .flexRow()
        .gap(12)
        .children([touchButton("X", 1), touchButton("Z", 2)]),
    ]);
  cx.window.own(() => {
    dpadPointers.clear();
    touches.clear();
    dpadMask.set(0);
    player.virtualGamepad(0);
  });
  const noticeLabel = new Text()
    .absolute()
    .bottom(10)
    .left(10)
    .z(20)
    .p(6)
    .background(rgbColor(0, 0, 0, 0.7))
    .foreground(hexColor("#f4f4f4"))
    .bindText(notice)
    .bindHidden(computed(() => notice.get() === ""));
  cx.window
    .fill()
    .child(
      new Box()
        .fill()
        .relative()
        .clip()
        .children([catalog, player, overlay, touchControls, noticeLabel]),
    );
  void store.start();
  return {
    root: cx.window,
    console: player,
    commands,
    showError: store.showError,
  };
}

function colorForGame(game: CatalogGame, games: readonly CatalogGame[]): string {
  const index = games.indexOf(game);
  if (index < 0) throw new Error("Cannot choose a color for a game outside the catalog");
  const color = COLORS[index % COLORS.length];
  if (!color) throw new Error("WASM-4 game color palette is empty");
  return color;
}
export function buildWasm4View(window: Window): Wasm4View {
  return mountView(window, wasm4View).handle;
}
