// ScummVM on Linux: the games it keeps, each started in the system's ScummVM.
// Which games there are is written in ScummVM's own settings file, the one the
// browser's version kept, and so are the saved games beside it.
import { mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Window } from "../../../../sdk/gui/toolkit.ts";
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { openFileDialog, openFolderDialog } from "../../../../sdk/system/dialog.ts";
import { libraryFolders } from "../../../../sdk/system/emulated.ts";
import { appDataFolder, folder as userFolder } from "../../../../sdk/system/files.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import { runApart, startApart } from "../shelf/apart.ts";
import { unpack } from "../shelf/folders.ts";
import { readHeld, replaceHeld } from "../shelf/held.ts";
import { openShelf } from "../shelf/shelf.ts";
import { buildShelfView, type ShelfView } from "../shelf/view.ts";
import {
  DEFAULTS,
  firstSettings,
  fromBrowser,
  gamesIn,
  optionsOf,
  SETTINGS,
  withoutGame,
} from "./configuration.ts";
import { roomIn } from "./room.ts";

const APP = "scummvm";
const LAUNCHER = "launcher";
/** What came with Yore (`content` in manifest.ts). */
const SHIPPED = [
  { id: "sky", label: "Beneath a Steel Sky" },
  { id: "queen", label: "Flight of the Amazon Queen" },
  { id: "lure", label: "Lure of the Temptress" },
];

export function create(context: AppFactoryContext) {
  const games = () => userFolder("games");
  const shipped = join(dirname(process.execPath), "assets/vendor/scummvm/games");
  // ScummVM writes in there: from here nothing in it is reached by a path.
  mkdirSync(appDataFolder(APP), { recursive: true });
  const kept = realpathSync(appDataFolder(APP));
  const file = join(kept, "scummvm.ini");
  const own = [`--config=${file}`, `--savepath=${kept}`];

  const shelf = openShelf({
    app: APP,
    icon: "px-castle",
    packages: ["scummvm", "bubblewrap"],
    purpose: "The games run in it.",
    fixed: [{ id: LAUNCHER, name: "ScummVM’s Own Window", place: "", menu: false, values: {} }],
    async start(item, names) {
      const home = userFolder("home");
      const { shown, besides } = await roomIn(home, libraryFolders());
      const elsewhere = async (place: string) => (await besides(place)) ?? [];
      const others = [shipped, ...shelf.items.get().flatMap(({ place }) => place || [])];
      if (item.place && !(await besides(item.place)))
        throw new Error(
          `ScummVM is not shown ${item.place}. Move the game to a folder of yours and add it again.`,
        );
      return startApart({
        app: APP,
        item,
        names,
        sandbox: {
          folder: kept,
          folders: [
            ...shown,
            ...(await Promise.all([...new Set(others)].map(elsewhere))).flat(),
            { from: kept, to: kept, writable: true },
          ],
          environment: {
            HOME: home,
            // What it keeps besides is for this once.
            XDG_CONFIG_HOME: "/tmp",
            XDG_DATA_HOME: "/tmp",
            XDG_CACHE_HOME: "/tmp",
          },
          controllers: true,
        },
        command: [
          "scummvm",
          ...own,
          ...(item.id === LAUNCHER ? [] : [...optionsOf(item.values), item.id]),
        ],
      });
    },
  });

  const write = (text: string) => replaceHeld(kept, file, text);
  const written = async () => new TextDecoder().decode(await readHeld(file));
  /** Shows the games the file has now: ScummVM's own window changes them too. */
  const read = async () => {
    const text = await written().catch(() => null);
    const next =
      text === null
        ? firstSettings(shipped, SHIPPED)
        : fromBrowser(text, { shipped, games: games() });
    if (next !== text) await write(next);
    shelf.hold(gamesIn(next));
  };
  let reading = read().catch((error: unknown) => {
    console.warn("[scummvm] its settings cannot be read:", String(error));
  });
  const readAgain = () => (reading = reading.then(read));

  /** Adds what ScummVM finds in `folder`; the first of them. */
  const addFolder = async (folder: string, win: Window): Promise<string | null> => {
    await reading;
    if (!(await shelf.ready(win))) return null;
    const { shown, besides } = await roomIn(userFolder("home"), libraryFolders());
    const beside = await besides(folder);
    if (!beside) throw new Error(`ScummVM is not shown ${folder}. Choose a folder of yours in it.`);
    const before = new Set(shelf.items.get().map(({ id }) => id));
    await runApart(
      [...shown, ...beside, { from: kept, to: kept, writable: true }],
      ["scummvm", ...own, "--add", "--recursive", `--path=${folder}`],
    );
    await readAgain();
    const added = shelf.items.get().find(({ id }) => !before.has(id));
    if (!added) throw new Error(`ScummVM knows no game in ${folder}, or has it already.`);
    return added.id;
  };

  const app = toolkitApp<ShelfView>(
    context,
    {
      app: APP,
      title: "ScummVM",
      label: "ScummVM",
      singleton: true,
      width: 680,
      height: 460,
      minWidth: 420,
      minHeight: 300,
    },
    (win) =>
      buildShelfView(win, {
        shelf,
        app: APP,
        icon: "px-castle",
        adding: [
          {
            id: "add-folder",
            label: "Add Folder…",
            icon: "px-folder-plus",
            async run(parent) {
              const folder = await openFolderDialog({
                title: "Add a Game’s Folder",
                folder: games(),
                okLabel: "Add",
                parent,
              });
              return folder === null ? null : addFolder(folder, parent);
            },
          },
          {
            id: "add-archive",
            label: "Add Archive…",
            icon: "px-archive",
            async run(parent) {
              const archive = await openFileDialog({
                title: "Add a Game’s Archive",
                fileAccept: ".zip,.7z,.rar,.lzh,.tar,.gz",
                okLabel: "Add",
                parent,
              });
              if (archive === null || !(await shelf.ready(parent))) return null;
              return addFolder(await unpack(archive, games()), parent);
            },
          },
        ],
        defaults: DEFAULTS,
        settings: (item) => (item.id === LAUNCHER ? [] : SETTINGS),
        folder: (item) => item.place || null,
        removal: (item) =>
          `Its files stay where they are, in ${item.place}, and so do its saved games.`,
        async removed({ id }) {
          await write(withoutGame(await written(), id));
        },
      }),
    {
      onShow() {
        void readAgain();
      },
      onQuit(view) {
        view.dispose();
      },
    },
  );

  return {
    ...app,
    /** `scummvm:play/<id>`: what a game's own icon does. */
    async openUrl(url: string | URL) {
      const id = /^scummvm:\/*play\/([^/?#]+)$/.exec(String(url))?.[1];
      await reading;
      if (id && shelf.find(id)) await shelf.play(id);
      else await app.show();
    },
    async onQuit() {
      await reading;
      await shelf.settled();
      shelf.dispose();
      await app.onQuit();
    },
  };
}
