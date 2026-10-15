// App-owned launcher UI composed from ordinary toolkit controls.
import {
  Box,
  Button,
  EmptyState,
  Icon,
  IconGrid,
  Image,
  Menu,
  SearchField,
  Text,
  Throbber,
  Toolbar,
  hexColor,
  rgbColor,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { computed, effect, signal } from "../../sdk/std/signal.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { createWasm4Store, type CatalogGame } from "./store.ts";
import { Wasm4Console } from "./player.ts";
import { confirmDialog, openFileDialog, saveFileDialog } from "../../sdk/system/dialog.ts";
import { readBlob, writeBlob } from "../../sdk/system/files.ts";
import { isTouch } from "../../sdk/system/environment.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
import { openMenu } from "../../sdk/gui/menu.ts";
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
export interface Wasm4View {
  root: Window;
  console: Wasm4Console;
  openFiles: Button;
  showError(message: string): void;
}
function wasm4View(cx: ViewCx): Wasm4View {
  const hovered = signal(false);
  const notice = signal("");
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  cx.window.own(() => {
    if (noticeTimer) clearTimeout(noticeTimer);
  });
  const store = createWasm4Store();
  cx.window.own(() => store.dispose());
  const player = new Wasm4Console()
    .absolute()
    .inset(0)
    .w("100%")
    .h("100%")
    .bindHidden(computed(() => store.mode.get() !== "playing" && store.mode.get() !== "loading"))
    .onHoverChange((on) => hovered.set(on))
    .onState(store.playerState)
    .onNotice((message) => {
      notice.set(message);
      if (noticeTimer) clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => notice.set(""), 2_000);
    });
  const openFiles = new Button()
    .flexRow()
    .gap(4)
    .children([new Icon("folder"), new Text("Open from Files…")])
    .look("tool")
    .tooltip("Open a cartridge from Files");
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
        .background(hexColor(COLORS[store.games.get().indexOf(game) % COLORS.length]))
        .w("100%")
        .tooltip(game.label)
        .onClick(() => launch(game))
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
        new SearchField({ placeholder: "Search games…" })
          .grow()
          .onInput((value) => store.query.set(value)),
        openFiles,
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
      new Throbber("wasm4").bindHidden(computed(() => store.mode.get() !== "loading")),
      new Icon("info-box")
        .w(32)
        .h(32)
        .bindHidden(computed(() => store.mode.get() !== "error")),
      new Text().bindText(store.message).size(14).textAlign("center"),
      new Button("Back to Launcher").onClick(back).tooltip("Cancel and return to games"),
    ]);
  const backButton = new Button("Launcher")
    .absolute()
    .top(8)
    .left(8)
    .z(20)
    .bindOpacity(computed(() => (hovered.get() || isTouch() ? 1 : 0)))
    .background(rgbColor(0, 0, 0, 0.55))
    .foreground(hexColor("#f4f4f4"))
    .tooltip("Back to launcher")
    .onClick(back)
    .bindHidden(computed(() => store.mode.get() !== "playing"));
  const diskError = (error: unknown) => {
    console.warn("[wasm4] file action failed", error);
    notice.set(error instanceof Error ? error.message : String(error));
  };
  const importDisk = async () => {
    const path = await openFileDialog({
      title: "Import WASM-4 Disk",
      folder: "/Home",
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
        folder: "/Home/Documents",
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
        folder: "/Home/Documents",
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
  const stateControls = new Box()
    .absolute()
    .top(8)
    .right(8)
    .z(20)
    .flexRow()
    .gap(4)
    .bindOpacity(computed(() => (hovered.get() || isTouch() ? 1 : 0)))
    .bindHidden(computed(() => store.mode.get() !== "playing"))
    .children([
      new Button("Save")
        .look("tool")
        .tooltip("Save state (2)")
        .onClick(() => {
          player.saveState();
        }),
      new Button("Load")
        .look("tool")
        .tooltip("Load state (4)")
        .onClick(() => {
          player.loadState();
        }),
      new Button("Restart")
        .look("tool")
        .tooltip("Restart cartridge (R)")
        .onClick(() => {
          player.restart();
        }),
      new Button("Files…")
        .look("tool")
        .tooltip("Screenshot and cartridge disk tools")
        .onClick((event) => {
          openMenu(
            {
              x: event.left,
              y: event.bottom,
              menu: new Menu().replaceItems([
                new Menu("Save Screenshot…").onClick(() => void exportFrame()),
                new Menu("Import Disk…").onClick(() => void importDisk()),
                new Menu("Export Disk…").onClick(() => void exportDisk()),
                new Menu("Clear Disk…").onClick(() => void clearDisk()),
              ]),
            },
            desktopEnvironment(),
          );
        }),
    ]);
  const touches = new Map<number, number>();
  const syncTouch = () => {
    let mask = 0;
    for (const button of touches.values()) mask |= button;
    player.virtualGamepad(mask);
  };
  const touchButton = (label: string, button: number): Box => {
    const control = new Box()
      .w(43)
      .h(43)
      .flexRow()
      .items("center")
      .justify("center")
      .rounded(10)
      .background(rgbColor(40, 43, 58, 0.83))
      .border(rgbColor(169, 54, 113, 0.9))
      .pointerEvents("auto")
      .foreground(hexColor("#f4f4f4"))
      .child(new Text(label).size(22));
    control.onPointer((event) => {
      if (event.pointerType !== "touch") return;
      if (event.phase === "down") {
        touches.set(event.pointerId, button);
        control.capturePointer(event.pointerId);
      } else if (event.phase === "up" || event.phase === "cancel") {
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
    .bindHidden(computed(() => !isTouch() || store.mode.get() !== "playing"))
    .children([
      new Box()
        .absolute()
        .left(16)
        .bottom(16)
        .flexCol()
        .items("center")
        .gap(2)
        .children([
          touchButton("↑", 64),
          new Box()
            .flexRow()
            .gap(2)
            .children([touchButton("←", 16), new Box().w(43), touchButton("→", 32)]),
          touchButton("↓", 128),
        ]),
      new Box()
        .absolute()
        .right(16)
        .bottom(26)
        .flexRow()
        .gap(12)
        .children([touchButton("X", 1), touchButton("Z", 2)]),
    ]);
  cx.window.own(() => {
    touches.clear();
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
  cx.window.fill().child(
    new Box()
      .fill()
      .relative()
      .clip()
      .onHoverChange((on) => hovered.set(on))
      .children([catalog, player, overlay, touchControls, backButton, stateControls, noticeLabel]),
  );
  void store.start();
  return {
    root: cx.window,
    console: player,
    openFiles,
    showError: store.showError,
  };
}
export function buildWasm4View(window: Window): Wasm4View {
  return mountView(window, wasm4View);
}
