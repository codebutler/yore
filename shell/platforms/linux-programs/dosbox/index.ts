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
import { folderKind, isSharedPlace } from "../../../../sdk/system/files/internal/files-binding.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import type { Window } from "../../../../sdk/gui/toolkit.ts";
import { startApart } from "../shelf/apart.ts";
import { copyFolder } from "../shelf/copy.ts";
import { isFolder, unpack } from "../shelf/folders.ts";
import { holdFolder } from "../shelf/held.ts";
import { openShelf, type ShelfItem } from "../shelf/shelf.ts";
import { buildShelfView, type ShelfView } from "../shelf/view.ts";
import { configuration, DEFAULTS, DISK, PROGRAM_SETTINGS, SETTINGS } from "./configuration.ts";
import {
  diskOf,
  dosPath,
  isAsItWas,
  isDosProgram,
  programsIn,
  type FoundProgram,
} from "./games.ts";

const APP = "dosbox";
const PROMPT = "prompt";
const PROGRAM = "program";
/** Where it was copied from. */
const FROM = "from";
/** What was in it there (`FoundProgram.was`). */
const WAS = "was";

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
      else if (!(await isFolder(item.place))) throw new Error(`Its folder is gone: ${item.place}`);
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
          folders: [{ from: () => holdFolder(place, data), to: DISK, writable: true }],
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

  const add = (name: string, { folder, program, from, was }: FoundProgram): string => {
    // The same program again is the game that is there.
    const same = shelf.items
      .get()
      .find((item) => item.place === folder && item.values[PROGRAM] === program);
    if (same) return same.id;
    return shelf.add({
      name,
      place: folder,
      menu: true,
      values: {
        [PROGRAM]: program,
        ...(from === undefined ? {} : { [FROM]: from }),
        ...(was === undefined ? {} : { [WAS]: was }),
      },
    });
  };

  /** The game that was copied from there: it has what was saved in it. A folder’s
   *  stays as it is when that is another by now; a program alone that is another
   *  is another game. Removed, it is copied anew. */
  const copyOf = async (from: string): Promise<string | undefined> => {
    for (const item of shelf.items.get())
      if (item.values[FROM] === from && (await isAsItWas(from, item.values[WAS]))) return item.id;
    return undefined;
  };

  /** Adds the game in `folder`; throws when there is none. */
  const addFolder = async (given: string): Promise<string> => {
    const folder = await realpath(given);
    // A game writes to its disk, and there is one game to a disk.
    if (folderKind(folder) === "wide")
      throw new Error(`${folder} holds other things too. Choose one game’s folder.`);
    const known = await copyOf(folder);
    if (known) return known;
    const [program] = await programsIn(folder);
    if (!program) throw new Error(`No DOS program found in ${folder}.`);
    // Others write to one that is on another computer.
    if (!isSharedPlace(folder)) return add(basename(given), { folder, program });
    return add(basename(given), {
      folder: await copyFolder(folder, games()),
      program,
      from: folder,
    });
  };

  /** Adds the archive or the program `file`, once the user agreed to what the
   *  program gets. */
  const addFile = async (given: string, win?: Window): Promise<string | null> => {
    // What the user is asked about is what the program gets, links or not.
    const file = await realpath(given);
    if (!isDosProgram(file)) return addFolder(await unpack(file, games()));
    const name = basename(file);
    const known = shelf.items
      .get()
      .find((item) => join(item.place, String(item.values[PROGRAM] ?? "")) === file);
    if (known) return known.id;
    const copied = await copyOf(file);
    if (copied !== undefined) return copied;
    const found = await diskOf(file, games(), (folder) =>
      confirmPermission(`It can change the files in “${basename(folder)}”.`, {
        title: `Run ${name}?`,
        okLabel: "Run",
        ...(win ? { parent: win } : {}),
      }),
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
                },
                ...(PROGRAM_SETTINGS.specs ?? []),
              ],
            },
            ...SETTINGS,
          ];
        },
        folder: (item) => item.place,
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
