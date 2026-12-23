// The app owns catalog UI and navigation; the capability owns only Ruffle.
import { computed, effect, signal } from "../../sdk/std/signal.ts";
import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";
import {
  Box,
  Button,
  EmptyState,
  Icon,
  IconGrid,
  Image,
  SearchField,
  StatusBar,
  Text,
  Progress,
  Toolbar,
  foregroundColor,
  windowColor,
  hexColor,
  rgbColor,
  Menu,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { createFlashStore, thumbUrl, type CatalogGame } from "./store.ts";
import { FlashConsole } from "./player.ts";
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
function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}
/** The window's commands. The driver gives them their behaviour (`onRun`)
 *  and keeps their enabled state current. */
export interface FlashCommands {
  open: Command;
  /** A submenu command; the driver fills `recentsMenu` as it opens. */
  openRecent: Command;
  catalog: Command;
  rewind: Command;
  play: Command;
  pause: Command;
  about: Command;
}
export type FlashView = MountedView<FlashViewControls>;

interface FlashViewControls {
  root: Window;
  console: FlashConsole;
  commands: FlashCommands;
  recentsMenu: Menu;
  backToCatalog(this: void): void;
  setStatus(text: string): void;
}
function flashView(cx: ViewCx): FlashViewControls {
  const hovered = signal(false);
  const store = createFlashStore();
  cx.window.own(() => {
    store.dispose();
  });
  const playerStatus = signal("No movie loaded");
  const status = computed(() =>
    store.mode.get() === "catalog" ? store.status.get() : playerStatus.get(),
  );
  const player = new FlashConsole()
    .absolute()
    .inset(0)
    .bindHidden(computed(() => store.mode.get() !== "playing"))
    .onState(store.playerState);
  const grid = new IconGrid().tileWidth(132).gridAutoColumns(132).gap(6).p(8).alignContent("start");
  const launch = (game: CatalogGame) => {
    void store.launch(game).then((movie) => {
      if (movie) player.loadMovie(movie.bytes, movie.name);
    });
  };
  grid.onOpen((id) => {
    const game = store.games.get().find((game) => game.id === id);
    if (game) launch(game);
  });
  let rendered: readonly CatalogGame[] = [];
  effect(() => {
    const games = store.games.get();
    if (!rendered.every((game, index) => games[index] === game)) {
      grid.clear();
      rendered = [];
      grid.scrollTo(0, 0);
    }
    for (let i = rendered.length; i < games.length; i++) {
      const game = requiredAt(games, i, "Flash catalog game");
      const color = requiredAt(COLORS, i % COLORS.length, "Flash tile color");
      const image = new Image()
        .lazy()
        .fill()
        .pixelated()
        .widthSizing("fill")
        .heightSizing("hug")
        .aspectRatio(4 / 3)
        .fit("cover")
        .onError(() => image.source(null));
      const label = game.year ? `${game.title} (${String(game.year)})` : game.title;
      const tile = new Box()
        .flexCol()
        .clip()
        .cursor("pointer")
        .background(hexColor(color))
        .w("100%")
        .tooltip(label)
        .onClick(() => {
          launch(game);
        })
        .children([
          image,
          new Text(label)
            .size(12)
            .lineHeight(1.4)
            .textAlign("left")
            .padX(7)
            .padY(5)
            .ellipsis()
            .foreground(hexColor("#f4f4f4")),
        ]);
      tile.observeVisibility(
        grid,
        200,
        () => {
          image.source(thumbUrl(game.id));
          if (store.games.get().at(-1) === game) void store.loadMore();
        },
        () => image.source(null),
      );
      grid.tile(tile, { id: game.id });
      grid.tileWidget(game.id)?.p(0).w("100%").maxW(200).items("stretch");
    }
    rendered = games;
  });
  const catalog = new Box()
    .fill()
    .flexCol()
    .bindHidden(computed(() => store.mode.get() !== "catalog"))
    .children([
      new Toolbar().children([
        new SearchField({ placeholder: "Search Flash games…" }).grow().onInput(store.search),
      ]),
      new Box()
        .grow()
        .minH(0)
        .relative()
        .flexCol()
        .children([
          grid,
          new EmptyState(undefined, { variant: "overlay" })
            .bindText(store.catalogMessage)
            .bindHidden(computed(() => store.games.get().length > 0)),
        ]),
    ]);
  const backToCatalog = () => {
    player.stop();
    store.back();
  };
  const recentsMenu = new Menu();
  const command = (id: string, label: string, icon: string | null, group: string) => {
    const c = new Command("flash." + id, label).group(group);
    return icon ? c.icon(icon) : c;
  };
  // The movie commands work once a movie has started; Back to Catalog while
  // one is loaded. The driver flips these from the player's state.
  const commands = {
    open: command("open", "Open Movie…", "folder", "File").shortcut("mod+o"),
    openRecent: command("open-recent", "Open Recent", null, "File")
      .submenu(recentsMenu)
      .enabled(false),
    catalog: command("catalog", "Back to Catalog", "arrow-left", "File")
      .enabled(false)
      .onRun(backToCatalog),
    rewind: command("rewind", "Rewind", "prev", "Movie").enabled(false),
    play: command("play", "Play", "play", "Movie").enabled(false),
    pause: command("pause", "Pause", "pause", "Movie").enabled(false),
    about: command("about", "About Flash", "info-box", "Help"),
  } satisfies FlashCommands;
  for (const c of Object.values(commands)) cx.window.addCommand(c);
  cx.window.titleCommands([
    "flash.open",
    "flash.open-recent",
    "flash.catalog",
    "separator",
    "flash.about",
  ]);
  cx.window.toolbar(
    [
      "flash.open",
      "flash.open-recent",
      "flash.catalog",
      "separator",
      "flash.rewind",
      "flash.play",
      "flash.pause",
    ],
    { id: "main" },
  );
  const overlay = new Box()
    .absolute()
    .inset(0)
    .flexCol()
    .items("center")
    .justify("center")
    .gap(14)
    .p(24)
    .background(hexColor("#000"))
    .foreground(hexColor("#9a9a9a"))
    .bindHidden(computed(() => store.mode.get() !== "loading" && store.mode.get() !== "error"))
    .children([
      new Progress().w(180).bindHidden(computed(() => store.mode.get() !== "loading")),
      new Icon("info-box")
        .w(32)
        .h(32)
        .bindHidden(computed(() => store.mode.get() !== "error")),
      new Text().bindText(store.message).size(14).textAlign("center"),
      new Button("Back to Catalog").tooltip("Cancel and return to games").onClick(backToCatalog),
    ]);
  const backButton = new Button("Catalog")
    .absolute()
    .top(8)
    .left(8)
    .z(20)
    .bindOpacity(computed(() => (hovered.get() ? 1 : 0)))
    .background(rgbColor(0, 0, 0, 0.55))
    .foreground(hexColor("#f4f4f4"))
    .tooltip("Back to catalog")
    .onClick(backToCatalog)
    .bindHidden(computed(() => store.mode.get() !== "playing"));
  cx.window
    .flexCol()
    .fill()
    .background(windowColor())
    .foreground(foregroundColor())
    .children([
      new Box()
        .grow()
        .minH(0)
        .relative()
        .clip()
        .onHoverChange((on) => {
          hovered.set(on);
        })
        .children([catalog, player, overlay, backButton]),
      new StatusBar().bindText(status),
    ]);
  void store.start();
  return {
    root: cx.window,
    console: player,
    commands,
    recentsMenu,
    backToCatalog,
    setStatus: (text) => {
      playerStatus.set(text);
    },
  };
}
export function buildFlashView(window: Window): FlashView {
  return mountView(window, flashView);
}
