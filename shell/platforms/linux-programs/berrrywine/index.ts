// Berrrywine on Linux: the catalog and the user's own Windows programs, in the
// system's Wine. This is lifecycle; whether a program may start, and with what,
// is said by apps/berrrywine/may-start.ts, and how it runs is places.ts's.
import { mkdir, open, realpath, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createCatalog, type OwnPrograms } from "../../../../apps/berrrywine/catalog-window.ts";
import type { DemoRow, ListedProgram } from "../../../../apps/berrrywine/catalog-view.ts";
import type { WineDemo } from "../../../../apps/berrrywine/catalog.ts";
import {
  allowed,
  broughtDir,
  placeOfProgram,
  type Allowed,
  type WineEntry,
} from "../../../../apps/berrrywine/may-start.ts";
import { sniffExeKind } from "../../../../apps/berrrywine/pe.ts";
import { Command } from "../../../../sdk/gui/commands.ts";
import type { Window } from "../../../../sdk/gui/toolkit.ts";
import { menuCategories } from "../../../../sdk/platform/native/linux/desktop-entry.ts";
import {
  programEntries,
  type ProgramEntry,
} from "../../../../sdk/platform/native/linux/programs/program-entries.ts";
import {
  codeFiles,
  type WindowsCode,
} from "../../../../sdk/platform/native/linux/wine/code-files.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { AsyncRetirement } from "../../../../sdk/std/async-retirement.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import { computed, effect, type ReadSignal } from "../../../../sdk/std/signal.ts";
import { getProc, isAppWindowVisible } from "../../../../sdk/system/apps.ts";
import {
  alertDialog,
  confirmDialog,
  progressDialog,
  type ProgressDialog,
} from "../../../../sdk/system/dialog.ts";
import { appDataFolder, moveToTrash } from "../../../../sdk/system/files.ts";
import {
  wantPackages,
  type OptionalPackageName,
} from "../../../../sdk/system/optional-packages.ts";
import { tellApp } from "../../../../sdk/system/scripting.ts";
import { DOSBox } from "../../../../sdk/system/scripting/clients.ts";
import { hideWindowGroup } from "../../../../sdk/system/windows.ts";
import { getAllInstanceWindows } from "../../../../sdk/system/windows/mount.ts";
import { freshFolder, isFolder, wayOut } from "../shelf/folders.ts";
import { bring } from "./brought.ts";
import { menuPrograms, placePicture } from "./menu.ts";
import {
  openPlaces,
  placeEntry,
  programEntry,
  type MenuProgram,
  type Place,
  type Places,
  type PlaceStart,
} from "./places.ts";
import { catalogSetup } from "./setup.ts";

const APP = "berrrywine";
const TITLE = "Berrrywine";
const PACKAGES: readonly OptionalPackageName[] =
  process.arch === "arm64"
    ? ["yore-wine", "yore-wine-fex", "bubblewrap"]
    : ["wine", "wine-mono", "wine-gecko", "bubblewrap"];

const CATALOG = "catalog-";
/** The place of a catalog program. */
const catalogPlace = (demo: Pick<WineDemo, "id">) => `${CATALOG}${demo.id}`;
/** The place every help file is read in: Wine's own viewer has it. */
const HELP = "help";
/** Whether a place is one of the user's programs. */
const isOwn = (place: Pick<Place, "id">) => place.id !== HELP && !place.id.startsWith(CATALOG);

/** A program of the user's, as the catalog lists it. */
interface OwnProgram extends ListedProgram {
  readonly place: string;
  /** One of the Start menu's; none: the program itself. */
  readonly program?: string;
}

const GROUP = "My Programs";

type Say = (doing: string) => void;

/** How a help file of Windows' begins; those of DOS programs are called so too. */
const HELP_MARK = [0x3f, 0x5f, 0x03, 0x00];

/** The start of a file, which says what it is. */
async function headOf(path: string): Promise<Uint8Array> {
  const BYTES = 1 << 20;
  const file = await open(path);
  try {
    const head = new Uint8Array(BYTES);
    const { bytesRead } = await file.read(head, 0, BYTES, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

const isSame = (one: readonly WindowsCode[], other: readonly WindowsCode[]) => {
  const lines = (code: readonly WindowsCode[]) =>
    code
      .map(({ path, digest }) => `${digest} ${path}`)
      .sort()
      .join("\n");
  return lines(one) === lines(other);
};

export function create() {
  const retirement = new AsyncRetirement();
  const ending = new AbortController();
  const folders = xdgFolders(process.env, homedir());
  const entries = programEntries(folders.data, APP);
  const stay = () => getProc(APP).keepAlive();
  const kept = join(appDataFolder(APP), "Windows");

  const say = (title: string, message: string, parent?: Window) =>
    alertDialog(message, { title, ...(parent ? { parent } : {}) });

  /** Where programs from other computers are kept, by where that really is. */
  const brought = async () => {
    await mkdir(broughtDir(), { recursive: true });
    return realpath(broughtDir());
  };

  let writing = Promise.resolve();
  /** The names and pictures the desktop knows the programs by. */
  const known = (places: readonly Place[]) => {
    const about = (place: Place, exe: string): Pick<ProgramEntry, "windowId" | "icon"> => ({
      icon: "px-wine",
      // In a sandbox the windows are called by the entry (openApartSocket).
      ...(place.reach === "files" ? { windowId: exe.toLowerCase() } : {}),
    });
    const wanted = places.flatMap((place): ProgramEntry[] => [
      {
        id: placeEntry(place.id),
        name: place.name,
        exec: [`yore-${APP}`, `${APP}:start?p=${place.id}`],
        menu: false,
        ...(place.icon ? { picture: place.icon } : {}),
        ...about(place, basename(place.path)),
      },
      ...place.programs.map((program) => ({
        id: programEntry(place.id, program.id),
        name: program.name,
        exec: [`yore-${APP}`, `${APP}:start?p=${place.id}&i=${program.id}`],
        menu: true,
        categories: menuCategories("legacy"),
        ...(program.icon ? { picture: program.icon } : {}),
        ...about(place, program.windowId),
      })),
    ]);
    writing = writing.catch(() => {}).then(() => entries.put(wanted));
    return writing;
  };

  let opened: Places | null = null;
  const opening = openPlaces({
    folder: kept,
    folders,
    known,
    installed: menuPrograms,
    picture: placePicture,
    failed: (name, why) => {
      retirement.own(say(`${name} did not start`, why));
    },
    exceeded: (name, limit) => {
      const what = limit === "memory" ? "used too much memory" : "started too many programs";
      retirement.own(say("Program Closed", `“${name}” was closed because it ${what}.`));
    },
    stay,
  }).then((places) => {
    opened = places;
    return places;
  });
  retirement.own(
    opening.catch((error: unknown) => {
      console.error(`[${APP}] the programs cannot be read:`, error);
    }),
  );

  /** Has what the programs run in, or says why not. */
  const ready = (parent?: Window) =>
    wantPackages(PACKAGES, {
      purpose: "Windows programs run in it.",
      signal: ending.signal,
      ...(parent ? { parent } : {}),
    });

  /** Tells how far a start is where no window does. */
  function shown(title: string): { readonly say: Say; close(): void } {
    let dialog: ProgressDialog | null = null;
    return {
      say(doing) {
        // Only what takes long is worth a window.
        if (dialog) dialog.setMessage(doing);
        else if (doing.startsWith("Preparing"))
          dialog = progressDialog({
            title,
            message: doing,
            cancelLabel: "Hide",
            signal: ending.signal,
          });
      },
      close() {
        dialog?.close();
      },
    };
  }

  /** What is started now, by file: a second double-click is none. */
  const starting = new Map<string, Promise<boolean>>();
  function once(key: string, start: () => Promise<boolean>): Promise<boolean> {
    const now = starting.get(key);
    if (now) return now;
    const release = stay();
    const work = start().finally(() => {
      starting.delete(key);
      release();
    });
    starting.set(key, work);
    return work;
  }

  /** Whether a program may start, and what the user was asked about. */
  async function ask(
    path: string,
    name: string,
  ): Promise<(Allowed & Pick<PlaceStart, "unchanged">) | null> {
    const place = await placeOfProgram(path);
    const deep = place.folder !== null;
    const all = await codeFiles(path, deep);
    const digest = all.find((it) => it.path === "")?.digest ?? "";
    const beside = all.filter((it) => it.path !== "");
    const start = await allowed(path, name, digest, beside, place, { native: true });
    if (!start) return null;
    const asked = [{ path: "", digest }, ...start.code];
    return {
      ...start,
      unchanged: async () => {
        const now = await codeFiles(path, deep);
        // Other programs that lie beside it were not asked about.
        const names = new Set(asked.map((it) => it.path));
        return isSame(start.folder ? now : now.filter((it) => names.has(it.path)), asked);
      },
    };
  }

  /** Whether the file is one that is started here; else what does run it has
   *  it now, or it was said that nothing does. */
  async function runsHere(path: string, name: string, demo?: WineDemo): Promise<boolean> {
    if (/\.msi$/i.test(path)) return true;
    const head = await headOf(path);
    if (/\.hlp$/i.test(path)) {
      if (HELP_MARK.every((byte, index) => head[index] === byte)) return true;
      await say(TITLE, `“${name}” is not a Windows help file.`);
      return false;
    }
    const kind = sniffExeKind(head);
    if (kind === "pe" || (kind === "ne" && process.arch !== "arm64")) return true;
    if (kind === "dos") await DOSBox.openProgram({ path });
    // An ARM processor has nothing that Wine could run 16-bit code with.
    else if (kind === "ne")
      await tellApp("berrrywine-classic", "openProgram", { path, ...(demo && { demo: demo.id }) });
    else await say(TITLE, `“${name}” is not a Windows program.`);
    return false;
  }

  /** Opens a file of the user's. */
  async function openPath(given: string): Promise<boolean> {
    // The program is where the file is, not where a link to it lies.
    const there = await realpath(given);
    return once(there, async () => {
      const name = basename(there);
      if (!(await runsHere(there, name)) || !(await ready())) return false;
      const places = await opening;
      const progress = shown(name);
      try {
        const place = await placeOfProgram(there);
        if (place.isShared) progress.say("Preparing a copy…");
        const path = place.isShared ? await bring(there, place, await brought()) : there;
        if (/\.hlp$/i.test(path)) {
          // It can hold macros, so it is read like a program nobody trusts.
          await places.start(
            {
              id: HELP,
              name: "Help Viewer",
              path,
              folder: null,
              reach: "own",
              code: [],
              unchanged: () => Promise.resolve(true),
            },
            progress.say,
          );
          return true;
        }
        const start = await ask(path, name);
        if (!start) return false;
        const { access: reach, folder, code, digest, unchanged } = start;
        await places.start(
          {
            name: name.replace(/\.[^.]*$/, ""),
            path,
            folder,
            reach,
            code,
            unchanged,
            // None: one of the catalog's, opened as a file.
            ...(digest === undefined
              ? { id: `${CATALOG}file-${basename(dirname(path)).replace(/[^\w-]+/g, "_")}` }
              : { digest }),
          },
          progress.say,
        );
        return true;
      } finally {
        progress.close();
      }
    });
  }

  /** The same, with what goes wrong said in a dialog. */
  const tried = (work: () => Promise<unknown>, title = TITLE, parent?: Window) =>
    work().catch((error: unknown) => say(title, errorText(error), parent));

  async function startDemo(demo: WineDemo, entry: WineEntry, tell: Say): Promise<boolean> {
    const path = await realpath(entry.path);
    return once(path, async () => {
      if (!(await runsHere(path, demo.label, demo)) || !(await ready())) return false;
      const start = await ask(path, demo.label);
      if (!start) return false;
      const { access: reach, folder, code, digest, unchanged } = start;
      const places = await opening;
      await places.start(
        {
          name: demo.label,
          path,
          folder,
          reach,
          code,
          unchanged,
          // One that is not as it came is a program like any other.
          ...(digest === undefined ? { id: catalogPlace(demo) } : { digest }),
          ...(demo.args ? { args: demo.args } : {}),
          ...(demo.environment ? { environment: demo.environment } : {}),
          setup: catalogSetup(demo),
          onDrive: `C:\\${basename(path)}`,
        },
        tell,
      );
      return true;
    });
  }

  /** Starts something that a place has already. */
  async function openIn(place: Place, program: MenuProgram | undefined, parent?: Window) {
    if (!program) return openPath(place.path);
    return once(`${place.id} ${program.id}`, async () => {
      if (!(await ready(parent))) return false;
      const progress = shown(program.name);
      try {
        await (await opening).open(place.id, { program: program.id }, progress.say);
        return true;
      } finally {
        progress.close();
      }
    });
  }

  const placeOf = (id: string) => opened?.find(id);
  const programOf = (own: OwnProgram) =>
    placeOf(own.place)?.programs.find((program) => program.id === own.program);

  /** Throws a place away, once the user agreed. */
  async function removePlace(place: Place, parent: Window): Promise<void> {
    const names = place.programs.map((program) => program.name);
    const agreed = await confirmDialog(
      names.length > 1
        ? `${names.join(", ")} and everything saved in them go to the Trash.`
        : "Everything saved in it goes to the Trash.",
      { title: `Remove ${place.name}?`, okLabel: "Remove", parent },
    );
    if (agreed) await discard(place.id, place.name);
  }
  async function discard(id: string, name: string): Promise<void> {
    const at = await (await opening).release(id);
    if (at === null) return;
    // In the Trash it has the name the user knows.
    const named = await freshFolder(kept, `${name} (Windows)`);
    await rename(at, named);
    await moveToTrash(named);
  }

  const own: OwnPrograms<OwnProgram> = {
    group: GROUP,
    rows: () =>
      (opened?.places.get() ?? []).filter(isOwn).flatMap((place): DemoRow<OwnProgram>[] => {
        const status = opened?.running.get().has(place.id) ? "Running" : "Installed";
        const about = { group: GROUP, place: place.id };
        // What an installer installed stands for it.
        if (place.programs.length)
          return place.programs.map((program) => ({
            demo: {
              ...about,
              id: `${place.id} ${program.id}`,
              label: program.name,
              program: program.id,
            },
            installed: true,
            status,
            picture: program.icon,
          }));
        return [
          {
            demo: { ...about, id: place.id, label: place.name },
            installed: true,
            status,
            picture: place.icon,
          },
        ];
      }),
    async run(program, parent) {
      const place = placeOf(program.place);
      if (place) await openIn(place, programOf(program), parent);
    },
    async remove(program, parent) {
      const place = placeOf(program.place);
      if (place) await removePlace(place, parent);
    },
  };

  function actions(
    selected: ReadSignal<DemoRow<WineDemo | OwnProgram> | null>,
    win: Window,
  ): readonly Command[] {
    const place = computed(() => {
      const row = selected.get();
      opened?.places.get();
      if (!row) return null;
      return placeOf("place" in row.demo ? row.demo.place : catalogPlace(row.demo)) ?? null;
    });
    const command = (id: string, label: string, icon: string) =>
      new Command(`${APP}.${id}`, label).icon(icon).group("Program");
    /** Does something with the place that is picked. */
    const onPlace = (work: (now: Place) => Promise<unknown>) => () => {
      const now = place.get();
      if (now) retirement.own(tried(() => work(now), now.name, win));
    };
    /** One of Wine's own programs, for the place. */
    const wine = (what: "winecfg" | "uninstaller") =>
      onPlace(async (now) => {
        if (!(await ready(win))) return;
        const progress = shown(now.name);
        try {
          await (await opening).open(now.id, { wine: what }, progress.say);
        } finally {
          progress.close();
        }
      });
    return [
      command("uninstall", "Uninstall Programs…", "delete")
        .bindVisible(computed(() => (place.get()?.programs.length ?? 0) > 0))
        .onRun(wine("uninstaller")),
      command("settings", "Wine Settings…", "sliders")
        .bindVisible(computed(() => place.get() !== null))
        .onRun(wine("winecfg")),
      command("x11", "X11 Windows", "windows")
        .bindVisible(computed(() => place.get()?.reach === "files"))
        .bindChecked(computed(() => place.get()?.x11 ?? false))
        .onRun(onPlace(async (now) => (await opening).setX11(now.id, !now.x11))),
      command("stop", "Stop", "stop")
        .bindVisible(computed(() => opened?.running.get().has(place.get()?.id ?? "") ?? false))
        .onRun(
          onPlace(async (now) => {
            const agreed = await confirmDialog("Unsaved changes will be lost.", {
              title: `Stop ${now.name}?`,
              okLabel: "Stop",
              defaultButton: "cancel",
              parent: win,
            });
            if (agreed) await (await opening).stop(now.id);
          }),
        ),
    ];
  }

  const catalog = createCatalog<OwnProgram>({
    open: async (entry) => {
      await tried(() => openPath(entry.path));
    },
    start: startDemo,
    async mayFill(folder) {
      const out = (await isFolder(folder)) ? await wayOut(folder) : null;
      if (out !== null)
        throw new Error(
          `“${out}” in ${folder} is a link to another folder. Remove it, then install again.`,
        );
    },
    removed: (demo) => discard(catalogPlace(demo), demo.label),
    alsoOpens: [".msi", ".hlp"],
    own: (work) => {
      retirement.own(work);
    },
    programs: own,
    status: (demo) => (opened?.running.get().has(catalogPlace(demo)) ? "Running" : undefined),
    actions,
  });

  let stopListing = () => {};
  void opening.then(
    (places) => {
      if (ending.signal.aborted) return;
      stopListing = effect(() => {
        places.places.get();
        places.running.get();
        catalog.refresh();
      });
    },
    () => {},
  );

  return {
    show: async () => {
      await opening.catch((error: unknown) => say(TITLE, errorText(error)));
      await catalog.show();
    },
    hide(): void {
      for (const win of getAllInstanceWindows(APP)) hideWindowGroup(win);
    },
    isVisible: () => isAppWindowVisible(APP),
    openFile: async (entry: { path?: string } | null | undefined): Promise<void> => {
      const path = entry?.path;
      if (path) await tried(() => openPath(path), basename(path));
    },
    /** `berrrywine:start?p=<place>&i=<program>`: what the icon of an installed
     *  program does. */
    async openUrl(url: string | URL): Promise<void> {
      const query = new URLSearchParams(String(url).split("?")[1] ?? "");
      await opening;
      const place = placeOf(query.get("p") ?? "");
      const wanted = query.get("i");
      const program = place?.programs.find((it) => it.id === wanted);
      if (!place || !isOwn(place) || (wanted && !program)) return catalog.show();
      await tried(() => openIn(place, program), program?.name ?? place.name);
    },
    async onQuit(): Promise<void> {
      ending.abort();
      stopListing();
      catalog.dispose();
      opened?.dispose();
      await writing.catch(() => {});
      await retirement.settled();
    },
  };
}
