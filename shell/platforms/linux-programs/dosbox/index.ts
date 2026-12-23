// DOSBox on Linux: the games it keeps, each started in the system's DOSBox
// with a disk of its own. This is lifecycle; what a game is on the disk is
// games.ts's to know, and what DOSBox is told configuration.ts's.
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { signal } from "../../../../sdk/std/signal.ts";
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { confirmDialog, openFileDialog, openFolderDialog } from "../../../../sdk/system/dialog.ts";
import { appDataFolder, folder as userFolder } from "../../../../sdk/system/files.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import type { Window } from "../../../../sdk/gui/toolkit.ts";
import { isFolder, unpack, wayOut } from "../shelf/folders.ts";
import { openShelf, type ShelfItem } from "../shelf/shelf.ts";
import { buildShelfView, type ShelfView } from "../shelf/view.ts";
import { configuration, DEFAULTS, PROGRAM_SETTINGS, SETTINGS } from "./configuration.ts";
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
    packages: ["dosbox"],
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
    async start(item) {
      if (item.id === PROMPT) await mkdir(item.place, { recursive: true });
      else if (!(await isFolder(item.place)))
        throw new Error(`Its folder ${item.place} is not there any more.`);
      // DOSBox follows links, and the program is to have this folder alone.
      const out = await wayOut(item.place);
      if (out !== null)
        throw new Error(
          `“${out}” in ${item.place} is a link that leads out of the folder, and a DOS program could change what is there. Take the link away to play.`,
        );
      const program = item.values[PROGRAM];
      const runtime = xdgFolders(process.env, homedir()).runtime;
      if (!runtime) throw new Error("There is no session to run it in.");
      const settings = join(runtime, "yore", APP, `${item.id}.conf`);
      await mkdir(dirname(settings), { recursive: true, mode: 0o700 });
      await writeFile(
        settings,
        configuration({
          disk: item.place,
          values: item.values,
          ...(typeof program === "string" && program
            ? { program: await dosPath(item.place, program) }
            : {}),
        }),
      );
      return { command: ["dosbox", "-noconsole", "-conf", settings], folder: item.place };
    },
  });

  /** Reads what programs a game has, for its settings to offer. */
  const lookInto = async (item: ShelfItem) => {
    const found = await programsIn(item.place).catch(() => []);
    programs.set(new Map([...programs.get(), [item.id, found]]));
  };

  const add = (name: string, { folder, program }: FoundProgram): string => {
    // The same program again is the game that is there.
    const same = shelf.items
      .get()
      .find((item) => item.place === folder && item.values[PROGRAM] === program);
    if (same) return same.id;
    return shelf.add({ name, place: folder, menu: true, values: { [PROGRAM]: program } });
  };

  /** Adds the game in `folder`; throws when there is none. */
  const addFolder = async (folder: string): Promise<string> => {
    const [program] = await programsIn(folder);
    if (!program) throw new Error(`There is no DOS program in ${folder}.`);
    return add(basename(folder), { folder, program });
  };

  /** Adds the archive or the program `file`, once the user agreed to what the
   *  program gets. */
  const addFile = async (file: string, window?: Window): Promise<string | null> => {
    if (!isDosProgram(file)) return addFolder(await unpack(file, games()));
    const name = basename(file);
    const known = shelf.items
      .get()
      .find((item) => join(item.place, String(item.values[PROGRAM] ?? "")) === file);
    if (known) return known.id;
    const found = await diskOf(file, games(), (folder) =>
      confirmDialog(
        `It can read and change what is in the folder it is in, ${folder}, and nothing else.`,
        { title: `Run ${name}?`, okLabel: "Run", ...(window ? { parent: window } : {}) },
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
    (window) =>
      buildShelfView(window, {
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
