// Pumpkin on Linux: one Palm, shown as a desktop or as a handheld, each with an
// icon of its own. Its programs are kept by the Palm itself; the app installs
// them and starts it.
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Window } from "../../../../sdk/gui/toolkit.ts";
import { entryId } from "../../../../sdk/platform/native/linux/programs/program-entries.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { alertDialog, confirmDialog, openFileDialog } from "../../../../sdk/system/dialog.ts";
import { appDataFolder } from "../../../../sdk/system/files.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import { openShelf } from "../shelf/shelf.ts";
import { buildShelfView, type ShelfView } from "../shelf/view.ts";
import { DEFAULTS, DESKTOP, HANDHELD, install, palmStart, settingsOf } from "./palm.ts";

const APP = "pumpkin";
const TITLE = "Pumpkin";

export function create(context: AppFactoryContext) {
  const data = appDataFolder(APP);
  const starters = join(dirname(process.execPath), "assets/vendor/pumpkin/prcs/apps");
  const palm = { place: data, menu: false, values: {} };

  const shelf = openShelf({
    app: APP,
    icon: "px-pumpkin",
    packages: ["yore-pumpkin"],
    purpose: "Palm programs run in it.",
    fixed: [
      { ...palm, id: DESKTOP, name: "Palm Desktop" },
      { ...palm, id: HANDHELD, name: "Palm Handheld" },
    ],
    async start(item, names) {
      const other = shelf.items.get().find(({ id }) => id !== item.id && isRunning(id));
      // They are two looks at one Palm.
      if (other) throw new Error(`“${other.name}” is running. Close it first: they are one Palm.`);
      const { runtime } = xdgFolders(process.env, homedir());
      if (!runtime) throw new Error("There is no session to run it in.");
      const mark = randomBytes(4).toString("hex");
      const window = entryId(APP, item.id);
      return palmStart({ item, names, window, data, starters, runtime, mark });
    },
  });
  const isRunning = (id: string) => shelf.running.get().has(id);

  /** Installs a program or its data; which Palm to show it on, or null. */
  const add = async (path: string, window?: Window): Promise<string | null> => {
    const parent = window ? { parent: window } : {};
    const running = shelf.items.get().find(({ id }) => isRunning(id));
    if (running) {
      const agreed = await confirmDialog(
        `The Palm installs programs when it starts. “${running.name}” is closed and started again.`,
        { title: `Install ${basename(path)}?`, okLabel: "Install", ...parent },
      );
      if (!agreed) return null;
    }
    // Before anything is closed for it.
    await install(data, path);
    if (running) await shelf.stop(running.id);
    return running?.id ?? DESKTOP;
  };

  const app = toolkitApp<ShelfView>(
    context,
    {
      app: APP,
      title: TITLE,
      label: TITLE,
      singleton: true,
      width: 600,
      height: 360,
      minWidth: 420,
      minHeight: 300,
    },
    (window) =>
      buildShelfView(window, {
        shelf,
        app: APP,
        icon: "px-pumpkin",
        adding: [
          {
            id: "install",
            label: "Install…",
            icon: "px-download",
            async run(parent) {
              const file = await openFileDialog({
                title: "Install a Palm Program",
                fileAccept: ".prc,.pdb",
                okLabel: "Install",
                parent,
              });
              const id = file === null ? null : await add(file, parent);
              if (id !== null) await shelf.play(id, parent);
              return id;
            },
          },
        ],
        defaults: DEFAULTS,
        settings: ({ id }) => settingsOf(id),
        folder: () => data,
        removal: () => "",
      }),
    {
      onQuit(view) {
        view.dispose();
      },
    },
  );

  return {
    ...app,
    /** `pumpkin:play/<id>`: what a Palm's own icon does. */
    async openUrl(url: string | URL) {
      const id = /^pumpkin:\/*play\/([^/?#]+)$/.exec(String(url))?.[1];
      if (id && shelf.find(id)) await shelf.play(id);
      else await app.show();
    },
    async openFile(entry: { path?: string } | null | undefined) {
      if (!entry?.path) return;
      try {
        const id = await add(entry.path);
        if (id !== null) await shelf.play(id);
      } catch (error) {
        await alertDialog(errorText(error), { title: TITLE });
      }
    },
    async onQuit() {
      await shelf.settled();
      shelf.dispose();
      await app.onQuit();
    },
  };
}
