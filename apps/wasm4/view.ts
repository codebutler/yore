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
  const store = createWasm4Store();
  cx.window.own(() => store.dispose());
  const player = new Wasm4Console()
    .absolute()
    .inset(0)
    .bindHidden(computed(() => store.mode.get() !== "playing" && store.mode.get() !== "loading"))
    .onState(store.playerState);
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
    .bindOpacity(computed(() => (hovered.get() ? 1 : 0)))
    .background(rgbColor(0, 0, 0, 0.55))
    .foreground(hexColor("#f4f4f4"))
    .tooltip("Back to launcher")
    .onClick(back)
    .bindHidden(computed(() => store.mode.get() !== "playing"));
  cx.window.fill().child(
    new Box()
      .fill()
      .relative()
      .clip()
      .onHoverChange((on) => hovered.set(on))
      .children([catalog, player, overlay, backButton]),
  );
  void store.start();
  return { root: cx.window, console: player, openFiles, showError: store.showError };
}
export function buildWasm4View(window: Window): Wasm4View {
  return mountView(window, wasm4View);
}
