// Pumpkin on Linux: one Palm, shown as a desktop or as a handheld, each with an
// icon of its own. Its programs are kept by the Palm itself; the app installs
// them and starts it.
import { mkdirSync, realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Window } from "../../../../sdk/gui/toolkit.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { alertDialog, confirmDialog, openFileDialog } from "../../../../sdk/system/dialog.ts";
import { appDataFolder } from "../../../../sdk/system/files.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import { readHeld } from "../shelf/held.ts";
import { openShelf } from "../shelf/shelf.ts";
import { buildShelfView, type ShelfView } from "../shelf/view.ts";
import {
  DEFAULTS,
  DESKTOP,
  HANDHELD,
  install,
  openPalmFolder,
  palmFolder,
  palmStart,
  settingsOf,
} from "./palm.ts";

const APP = "pumpkin";
const TITLE = "Pumpkin";

export function create(context: AppFactoryContext) {
  mkdirSync(appDataFolder(APP), { recursive: true });
  const data = realpathSync(appDataFolder(APP));
  const starters = join(dirname(process.execPath), "assets/vendor/pumpkin/prcs/apps");
  const palm = { place: palmFolder(data), menu: false, values: {} };

  const shelf = openShelf({
    app: APP,
    icon: "px-pumpkin",
    category: "legacy",
    packages: ["yore-pumpkin", "bubblewrap"],
    purpose: "Palm programs run in it.",
    fixed: [
      { ...palm, id: DESKTOP, name: "Palm Desktop" },
      { ...palm, id: HANDHELD, name: "Palm Handheld" },
    ],
    start(item, names) {
      const other = shelf.items.get().find(({ id }) => id !== item.id && isRunning(id));
      // They are two looks at one Palm.
      if (other) throw new Error(`“${other.name}” is running. Close it first: they are one Palm.`);
      return palmStart({ item, names, data, starters });
    },
  });
  const isRunning = (id: string) => shelf.running.get().has(id);

  /** Installs a program or its data; which Palm to show it on, or null. */
  const add = async (path: string, win?: Window): Promise<string | null> => {
    const parent = win ? { parent: win } : {};
    const running = shelf.items.get().find(({ id }) => isRunning(id));
    if (running) {
      const agreed = await confirmDialog(
        `The Palm installs programs when it starts. “${running.name}” is closed and started again.`,
        { title: `Install ${basename(path)}?`, okLabel: "Install", ...parent },
      );
      if (!agreed) return null;
    }
    // Before anything is closed for it.
    await install(data, [await realpath(path)], readHeld);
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
    (win) =>
      buildShelfView(win, {
        shelf,
        app: APP,
        icon: "px-pumpkin",
        programs: true,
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
        folder: ({ place }) => place,
        removal: () => "",
      }),
    {
      onShow() {
        void openPalmFolder(data).catch((error: unknown) => {
          console.warn("[pumpkin] its folder cannot be made:", String(error));
        });
      },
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
