// DOSBox on Linux: the games it keeps, each started in the system's DOSBox
// with a disk of its own. This is lifecycle; what a game is on the disk is
// games.ts's to know, and what DOSBox is told configuration.ts's.
import { mkdir, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { signal } from "../../../../sdk/std/signal.ts";
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { openFileDialog, openFolderDialog } from "../../../../sdk/system/dialog.ts";
import { confirmPermission } from "../../../../sdk/system/dialog/internal/open-dialog.ts";
import { appDataFolder, folder as userFolder } from "../../../../sdk/system/files.ts";
import { folderKind } from "../../../../sdk/system/files/internal/files-binding.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import type { Window } from "../../../../sdk/gui/toolkit.ts";
import { startApart } from "../shelf/apart.ts";
import { isFolder, unpack } from "../shelf/folders.ts";
import { holdFolder } from "../shelf/held.ts";
import { openShelf, type ShelfItem } from "../shelf/shelf.ts";
import { buildShelfView, type ShelfView } from "../shelf/view.ts";
import { configuration, DEFAULTS, DISK, PROGRAM_SETTINGS, SETTINGS } from "./configuration.ts";
import { diskOf, dosPath, isDosProgram, programsIn, type FoundProgram } from "./games.ts";

const APP = "dosbox";
const PROMPT = "prompt";
const PROGRAM = "program";

export function create(context: AppFactoryContext) {
  /** Where the games that came in an archive are. */
  const games = () => userFolder("games");
  /** The programs of each game that was looked into. */
  const programs = signal<ReadonlyMap<string, readonly string[]>>(new Map());

  const shelf = openShelf({
    app: APP,
    icon: "px-dosbox",
    packages: ["dosbox", "bubblewrap"],
    purpose: "Programs for DOS run in it.",
    fixed: [
      {
        id: PROMPT,
        name: "DOS Prompt",
        place: appDataFolder(APP),
        menu: false,
        values: {},
      },
    ],
    async start(item, names) {
      if (item.id === PROMPT) await mkdir(item.place, { recursive: true });
      else if (!(await isFolder(item.place)))
        throw new Error(`Its folder ${item.place} is not there any more.`);
      const program = item.values[PROGRAM];
      const settings = "/run/user/yore/dosbox.conf";
      const text = configuration({
        values: item.values,
        ...(typeof program === "string" && program
          ? { program: await dosPath(item.place, program) }
          : {}),
      });
      // No other game may write where the prompt's disk is, and by now one may
      // have written where this one's is.
      const data = await realpath(appDataFolder(APP));
      const place = item.id === PROMPT ? await realpath(item.place) : item.place;
      return startApart({
        app: APP,
        item,
        names,
        sandbox: {
          folder: DISK,
          folders: [{ from: holdFolder(place, data), to: DISK, writable: true }],
          texts: { [settings]: text },
          environment: {},
          controllers: true,
        },
        command: ["dosbox", "-noconsole", "-conf", settings],
      });
    },
  });

  /** Reads what programs a game has, for its settings to offer. */
  const lookInto = async (item: ShelfItem) => {
    const found = await programsIn(item.place).catch(() => []);
    programs.set(new Map([...programs.get(), [item.id, found]]));
  };

  const add = async (name: string, { folder: given, program }: FoundProgram): Promise<string> => {
    const folder = await realpath(given);
    // The same program again is the game that is there.
    const same = shelf.items
      .get()
      .find((item) => item.place === folder && item.values[PROGRAM] === program);
    if (same) return same.id;
    return shelf.add({ name, place: folder, menu: true, values: { [PROGRAM]: program } });
  };

  /** Adds the game in `folder`; throws when there is none. */
  const addFolder = async (folder: string): Promise<string> => {
    // A game writes to its disk, and there is one game to a disk.
    if (folderKind(folder) === "wide")
      throw new Error(`${folder} holds other things too. Choose the folder of one game.`);
    const [program] = await programsIn(folder);
    if (!program) throw new Error(`There is no DOS program in ${folder}.`);
    return add(basename(folder), { folder, program });
  };

  /** Adds the archive or the program `file`, once the user agreed to what the
   *  program gets. */
  const addFile = async (file: string, win?: Window): Promise<string | null> => {
    if (!isDosProgram(file)) return addFolder(await unpack(file, games()));
    const name = basename(file);
    const known = shelf.items
      .get()
      .find((item) => join(item.place, String(item.values[PROGRAM] ?? "")) === file);
    if (known) return known.id;
    const found = await diskOf(file, games(), (folder) =>
      confirmPermission(
        `It can read and change what is in the folder it is in, ${folder}, and nothing else.`,
        { title: `Run ${name}?`, okLabel: "Run", ...(win ? { parent: win } : {}) },
      ),
    );
    return found && add(name.replace(/\.[^.]*$/, ""), found);
  };

  const app = toolkitApp<ShelfView>(
    context,
    {
      app: APP,
      title: "DOSBox",
      label: "DOSBox",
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
        icon: "px-dosbox",
        adding: [
          {
            id: "add-file",
            label: "Add Game…",
            icon: "px-plus-box",
            async run(parent) {
              const file = await openFileDialog({
                title: "Add a Game",
                fileAccept: ".zip,.7z,.rar,.lzh,.exe,.com,.bat",
                okLabel: "Add",
                parent,
              });
              return file === null ? null : addFile(file, parent);
            },
          },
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
              return folder === null ? null : addFolder(folder);
            },
          },
        ],
        defaults: DEFAULTS,
        settings(item) {
          if (item.id === PROMPT) return SETTINGS;
          const found = programs.get().get(item.id);
          if (!found) void lookInto(item);
          const now = String(item.values[PROGRAM] ?? "");
          const options = [...new Set([now, ...(found ?? [])])];
          return [
            {
              ...PROGRAM_SETTINGS,
              specs: [
                {
                  key: PROGRAM,
                  label: "Start",
                  kind: "enum",
                  options: options.map((value) => ({ value, label: value })),
                  description:
                    "The program of the game’s that is started. One of them often sets up its sound.",
                },
                ...(PROGRAM_SETTINGS.specs ?? []),
              ],
            },
            ...SETTINGS,
          ];
        },
        folder: (item) => item.place,
        removal: (item) => `Its files stay where they are, in ${item.place}.`,
      }),
    {
      onQuit(view) {
        view.dispose();
      },
    },
  );

  return {
    ...app,
    /** `dosbox:play/<id>`: what a game's own icon does. */
    async openUrl(url: string | URL) {
      const id = /^dosbox:\/*play\/([^/?#]+)$/.exec(String(url))?.[1];
      if (id && shelf.find(id)) await shelf.play(id);
      else await app.show();
    },
    async openFile(entry: { path?: string } | null | undefined) {
      if (!entry?.path) return;
      const id = await addFile(entry.path);
      if (id !== null) await shelf.play(id);
    },
    async onQuit() {
      await shelf.settled();
      shelf.dispose();
      await app.onQuit();
    },
  };
}
