// Champagne on Linux: a few programs of Mac OS X 10.6, each started by itself,
// with a Mac disk of its own. The system they run on is downloaded the first
// time one is started.
import { mkdirSync, realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { GUEST_APPS, programFor } from "../../../../apps/champagne/apps.ts";
import { privatePlaces } from "../../../../sdk/platform/native/linux/programs/wide-folder.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import { byteSize } from "../../../../sdk/std/number-format.ts";
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import {
  alertDialog,
  confirmDialog,
  progressDialog,
  type DialogParent,
} from "../../../../sdk/system/dialog.ts";
import { appDataFolder } from "../../../../sdk/system/files.ts";
import { listedShares } from "../../../../sdk/system/neighbors/internal/shared-list.ts";
import {
  ChampagneRootUnavailableError,
  resolveChampagneRoot,
} from "../../../../sdk/system/packages/internal/champagne-root-channel.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import { linuxUserPlaces } from "../../linux-app/folders.ts";
import { documentFolders, withShared } from "../shelf/home.ts";
import { openShelf } from "../shelf/shelf.ts";
import { buildShelfView, type ShelfView } from "../shelf/view.ts";
import { macFolder, macStart } from "./mac.ts";
import { fetchSystem, installedSystem, systemSize } from "./system.ts";

const APP = "champagne";
const TITLE = "Champagne";

export function create(context: AppFactoryContext) {
  mkdirSync(appDataFolder(APP), { recursive: true });
  const data = realpathSync(appDataFolder(APP));
  const home = realpathSync(homedir());
  const folders = xdgFolders(process.env, homedir());
  const { runtime, user } = folders;
  const systemFolder = join(data, "System");
  const icons = join(dirname(process.execPath), "assets/apps/champagne/icons");
  const ended = new AbortController();

  /** Asks to download Mac OS X, and does. */
  async function download(parent?: DialogParent): Promise<boolean> {
    const root = await resolveChampagneRoot().catch((error: unknown) => {
      if (!(error instanceof ChampagneRootUnavailableError)) throw error;
      throw new Error(
        error.reason === "unpublished"
          ? "Mac OS X can’t be downloaded yet."
          : "The server does not answer. Check your connection and try again.",
        { cause: error },
      );
    });
    const size = await systemSize(root, ended.signal);
    const agreed = await confirmDialog(
      `${byteSize(root.bytes)} to download, ${byteSize(size)} on the disk.`,
      {
        title: "Download Mac OS X?",
        okLabel: "Download",
        cancelLabel: "Not Now",
        signal: ended.signal,
        ...(parent ? { parent } : {}),
      },
    );
    if (!agreed) return false;
    const stop = new AbortController();
    const shown = progressDialog(
      { title: "Mac OS X", message: "Downloading…", signal: ended.signal },
      () => {
        stop.abort();
      },
    );
    try {
      await fetchSystem(root, systemFolder, {
        signal: AbortSignal.any([stop.signal, ended.signal]),
        progress(part) {
          shown.setProgress(part);
        },
      });
      return true;
    } catch (error) {
      if (stop.signal.aborted || ended.signal.aborted) return false;
      throw new Error(`Mac OS X was not downloaded. ${errorText(error)}`, { cause: error });
    } finally {
      shown.close();
    }
  }
  let coming: Promise<boolean> | null = null;

  const shelf = openShelf({
    app: APP,
    icon: "px-wine-glass",
    category: "legacy",
    packages: ["yore-champagne", "bubblewrap"],
    purpose: "Programs of Mac OS X run in it.",
    fixed: GUEST_APPS.map(({ id, name, path }) => ({
      id,
      name,
      place: path,
      picture: join(icons, `${name}.png`),
      menu: false,
      values: {},
    })),
    async prepare(parent) {
      if (await installedSystem(systemFolder)) return true;
      // Two programs may be started at once.
      coming ??= download(parent).finally(() => {
        coming = null;
      });
      return coming;
    },
    async start(item, names, file) {
      const system = await installedSystem(systemFolder);
      if (!system)
        throw new Error(
          "Mac OS X is not on this computer. Start the program again to download it.",
        );
      if (!runtime) throw new Error("There is no session to show its windows in.");
      const hidden = await withShared(
        home,
        user.shared,
        await listedShares(),
        privatePlaces(linuxUserPlaces(folders)),
      );
      return macStart({
        item,
        names,
        data,
        system,
        home,
        documents: await documentFolders(home, Object.values(user), hidden),
        opens: file === undefined ? null : await realpath(file),
      });
    },
  });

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
        icon: "px-wine-glass",
        programs: true,
        adding: [],
        defaults: {},
        settings: () => [],
        folder: ({ id }) => macFolder(data, id),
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
    /** `champagne:play/<id>`: what a program's own icon does. */
    async openUrl(url: string | URL) {
      const id = /^champagne:\/*play\/([^/?#]+)$/.exec(String(url))?.[1];
      if (id && shelf.find(id)) await shelf.play(id);
      else await app.show();
    },
    async openFile(entry: { path?: string } | null | undefined) {
      if (!entry?.path) return;
      const program = programFor(entry.path);
      if (!program)
        await alertDialog(`No program here can open “${basename(entry.path)}”.`, { title: TITLE });
      else if (shelf.running.get().has(program.id))
        await alertDialog(`Quit ${program.name}, then open “${basename(entry.path)}” again.`, {
          title: `${program.name} is running`,
        });
      else await shelf.play(program.id, undefined, entry.path);
    },
    async onQuit() {
      ended.abort();
      await shelf.settled();
      shelf.dispose();
      await app.onQuit();
    },
  };
}
