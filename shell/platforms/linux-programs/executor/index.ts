// Executor on Linux: programs of the classic Mac OS, each in an engine of its
// own whose windows are windows of the desktop. This is lifecycle; whether a
// program may start, and with what, is said by apps/executor/may-start.ts, and
// how it runs is mac.ts's.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, openAsBlob, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { BUNDLED_APPS, type BundledApp } from "../../../../apps/executor/bundled.ts";
import { loadCompatDb } from "../../../../apps/executor/compat-store.ts";
import { buildExecutorHubView, type HubApp } from "../../../../apps/executor/hub-view.ts";
import {
  isMacCode,
  isMacLibrary,
  pictureParts,
  readMacFile,
} from "../../../../apps/executor/mac-code.ts";
import { createMacGate, type MacStart } from "../../../../apps/executor/may-start.ts";
import {
  executorBootArgs,
  executorDataDir,
  executorDecorations,
  executorPrefs,
  macDir,
  setExecutorDecorations,
  setExecutorPrefs,
} from "../../../../apps/executor/settings.ts";
import { Command } from "../../../../sdk/gui/commands.ts";
import type { Window } from "../../../../sdk/gui/toolkit.ts";
import {
  connectDBus,
  sessionBusAddress,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { requestActivationToken } from "../../../../sdk/platform/native/linux/desktop-bus.ts";
import { menuCategories } from "../../../../sdk/platform/native/linux/desktop-entry.ts";
import {
  guestPrefix,
  guestUnit,
  runningGuests,
  startGuest,
  stopGuest,
  watchGuest,
} from "../../../../sdk/platform/native/linux/programs/guest-program.ts";
import {
  entryId,
  programEntries,
} from "../../../../sdk/platform/native/linux/programs/program-entries.ts";
import { privatePlaces } from "../../../../sdk/platform/native/linux/programs/wide-folder.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { compressedPngBytesFromRgba } from "../../../../sdk/platform/pixels-png.ts";
import { AsyncRetirement } from "../../../../sdk/std/async-retirement.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import { computed, signal } from "../../../../sdk/std/signal.ts";
import { getProc, isAppWindowVisible } from "../../../../sdk/system/apps.ts";
import {
  alertDialog,
  confirmDialog,
  openFileDialog,
  type DialogParent,
} from "../../../../sdk/system/dialog.ts";
import * as files from "../../../../sdk/system/files.ts";
import { appleDouble } from "../../../../sdk/system/files/classic-mac.ts";
import { openEntry } from "../../../../sdk/system/files/internal/file-opener.ts";
import { resolveMacIcon } from "../../../../sdk/system/files/internal/plugins/classic-mac/mac-icons.ts";
import {
  wantPackages,
  type OptionalPackageName,
} from "../../../../sdk/system/optional-packages.ts";
import { readLocalStorage, writeLocalStorage } from "../../../../sdk/system/prefs/storage.ts";
import { hideWindowGroup, showWindowGroup } from "../../../../sdk/system/windows.ts";
import { getAllInstanceWindows } from "../../../../sdk/system/windows/mount.ts";
import { mountToolkitWindow } from "../../../../sdk/system/windows/toolkit-app.ts";
import { linuxUserPlaces } from "../../linux-app/folders.ts";
import { isIn } from "../shelf/folders.ts";
import { documentFolders } from "../shelf/home.ts";
import { freeId } from "../shelf/items.ts";
import { heldFiles, makeFolder } from "./held-files.ts";
import { eachStart, followKept, noteKept, notedKept, type KeptFiles } from "./kept.ts";
import { macCommand } from "./mac.ts";
import {
  copyImage,
  copyMacFile,
  type MacDisk,
  macFileIn,
  readPacked,
  unpackMacArchive,
  writeMacFile,
} from "./mac-files.ts";

const APP = "executor";
const TITLE = "Executor";
const BROWSER = "browser";
const PACKAGES: readonly OptionalPackageName[] = ["yore-executor", "bubblewrap"];
/** What the user adds is looked for this deep on the Mac disk. */
const DEEPEST = 5;
/** Programs that were started from elsewhere, and are still known by name. */
const MOST_KNOWN = 60;
/** A program that ends sooner than this, and not well, never started. */
const STARTED_MS = 5000;

/** What the desktop knows a program by. */
interface KnownProgram {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly picture?: string;
}

const isKnown = (it: unknown): it is KnownProgram =>
  typeof it === "object" &&
  it !== null &&
  ["id", "name", "path"].every((key) => typeof (it as Record<string, unknown>)[key] === "string");

function readKnown(text: string | null): KnownProgram[] {
  try {
    const list: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(list) ? list.filter(isKnown) : [];
  } catch {
    return [];
  }
}

export function create() {
  const retirement = new AsyncRetirement();
  const ending = new AbortController();
  const folders = xdgFolders(process.env, homedir());
  const entries = programEntries(folders.data, APP);
  const assets = join(dirname(process.execPath), "assets");
  const KNOWN = "yore.executor.programs";

  // Where the Mac's things are, by names no part of which is a link.
  mkdirSync(macDir(), { recursive: true });
  const data = realpathSync(executorDataDir());
  const mac = realpathSync(macDir());
  const macDisk: MacDisk = { disk: mac, coming: `${mac}.coming` };
  const disk = heldFiles(
    // Files are read as they are needed: a folder may hold large ones.
    { ...files, readBlob: (path: string) => openAsBlob(path) },
    join(data, "Coming"),
  );

  const say = (title: string, message: string, parent?: DialogParent) =>
    alertDialog(message, { title, ...(parent ? { parent } : {}) });
  /** Does something, and says in a dialog what goes wrong. */
  const tried = (work: () => Promise<unknown>, title = TITLE, parent?: DialogParent) => {
    const release = getProc(APP).keepAlive();
    return work()
      .catch((error: unknown) => say(title, errorText(error), parent))
      .finally(release);
  };
  const ready = (
    packages: readonly OptionalPackageName[],
    purpose: string,
    parent?: DialogParent,
  ) => wantPackages(packages, { purpose, signal: ending.signal, ...(parent ? { parent } : {}) });

  // ── What came with Yore ──
  const packed = async (app: BundledApp) => {
    const bytes = new Uint8Array(await readFile(join(assets, "vendor/executor/apps", app.bin)));
    const file = macFileIn(app.bin, bytes);
    if (file.kind !== "file") throw new Error(`${app.bin} holds no program`);
    return { name: app.name, data: file.data, fork: file.fork };
  };
  const gate = createMacGate(
    disk,
    { disk: () => mac, data: () => data, home: () => files.folder("home") },
    () =>
      Promise.all(
        BUNDLED_APPS.map(async (app) => {
          const { data, fork } = await packed(app);
          return [data, appleDouble(fork), "AppleDouble"];
        }),
      ),
    { native: true },
  );
  const bundled = (path: string) => BUNDLED_APPS.find((app) => join(mac, app.name) === path);
  /** Each is put on the Mac disk once: one that was thrown away stays away. */
  const seeding = (async () => {
    await makeFolder(join(mac, "Disks"));
    for (const app of BUNDLED_APPS) {
      if (readLocalStorage(app.seedKey) === "1") continue;
      if (!(await files.stat(join(mac, app.name)))) await writeMacFile(macDisk, await packed(app));
      writeLocalStorage(app.seedKey, "1");
    }
  })();
  retirement.own(
    seeding.catch((error: unknown) => {
      console.warn("[executor] what comes with it is not on the disk:", error);
    }),
  );

  // ── The names and pictures the desktop knows them by ──
  const pictures = join(data, "Pictures");
  const browser: KnownProgram = {
    id: BROWSER,
    name: "Browser",
    path: "",
    picture: join(assets, "apps/executor/icons/Browser.png"),
  };
  let known: readonly KnownProgram[] = readKnown(readLocalStorage(KNOWN));
  let writing = Promise.resolve();
  const tell = () => {
    const wanted = [browser, ...known].map((program) => ({
      id: entryId(APP, program.id),
      name: program.name,
      exec: [`yore-${APP}`, `${APP}:start/${program.id}`],
      icon: "px-apple-finder",
      ...(program.picture ? { picture: program.picture } : {}),
      menu: false,
      categories: menuCategories("legacy"),
    }));
    writing = writing
      .then(() => entries.put(wanted))
      .catch((error: unknown) => {
        console.warn("[executor] the desktop does not know the programs:", String(error));
      });
    return writing;
  };
  void tell();

  async function pictureOf(path: string): Promise<string | null> {
    const file = await readMacFile(disk, path);
    const parts = await pictureParts(file);
    const icon =
      parts &&
      resolveMacIcon(parts.rsrc, {
        hasCustomIcon: (parts.flags & 0x0400) !== 0,
        hasBundle: (parts.flags & 0x2000) !== 0,
        isApp: true,
        macType: file.macType ?? "APPL",
      });
    if (!icon) return null;
    const bytes = await compressedPngBytesFromRgba(icon.size, icon.size, icon.rgba);
    // Named by what is in it: the desktop keeps a picture it has read.
    const mark = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const kept = join(pictures, `${mark}.png`);
    await mkdir(pictures, { recursive: true });
    await writeFile(kept, bytes);
    return kept;
  }

  /** The names of programs, which begin to be known. */
  async function learn(paths: readonly string[]): Promise<readonly KnownProgram[]> {
    const all = [...known];
    const learned: KnownProgram[] = [];
    for (const path of paths) {
      let program = all.find((it) => it.path === path);
      if (!program) {
        const picture = await pictureOf(path).catch(() => null);
        program = {
          id: freeId(basename(path), [BROWSER, ...all.map(({ id }) => id)]),
          name: basename(path),
          path,
          ...(picture ? { picture } : {}),
        };
        all.push(program);
      }
      learned.push(program);
    }
    if (all.length !== known.length) {
      const there = await Promise.all(
        all.map(
          async (it) => learned.includes(it) || isRunning(it.id) || stat(it.path).catch(() => null),
        ),
      );
      known = all.filter((_, index) => there[index]).slice(-MOST_KNOWN);
      writeLocalStorage(KNOWN, JSON.stringify(known));
      await tell();
    }
    return learned;
  }

  // ── What runs ──
  const running = signal<ReadonlySet<string>>(new Set());
  const starting = new Set<string>();
  const inUse = new Map<string, { readonly folder: string; readonly access: MacStart["access"] }>();
  const isRunning = (id: string) => runningGuests(guestPrefix(entryId(APP, id))).length > 0;
  /** Follows one that runs until it has ended. The app has no window when one
   *  is started from a file. */
  function follow(id: string, over: Promise<unknown>) {
    running.set(new Set([...running.get(), id]));
    const release = getProc(APP).keepAlive();
    void over
      .catch((error: unknown) => {
        console.warn("[executor]", error);
      })
      .finally(() => {
        const left = new Set(running.get());
        left.delete(id);
        running.set(left);
        inUse.delete(id);
        release();
      });
  }
  // What they delete and write over.
  const systems = join(data, "Systems");
  const keeping = new Set<KeptFiles>();
  const keep = async (at: string, mark: string): Promise<KeptFiles> => {
    const kept = await followKept(at, mark, ({ path, folder }) => {
      void say(TITLE, `“${basename(path)}” couldn’t go to the Trash. It’s still in ${folder}.`);
    });
    keeping.add(kept);
    return {
      stop: () => kept.stop(),
      over: () => kept.over().finally(() => keeping.delete(kept)),
    };
  };
  // Those an earlier run of the app started, and what is left of others.
  const noted = notedKept(systems);
  const still = new Set<string>();
  for (const { id } of [browser, ...known]) {
    const [unit] = runningGuests(guestPrefix(entryId(APP, id)));
    if (!unit) continue;
    still.add(id);
    const untilItEnds = async () => {
      const kept: KeptFiles[] = [];
      const own = (await noted).filter((run) => run.id === id);
      await eachStart(own, async ({ at, mark }) => void kept.push(await keep(at, mark)));
      await watchGuest(unit, ending.signal);
      if (!ending.signal.aborted) for (const it of kept) await it.over();
    };
    follow(id, untilItEnds());
  }
  const catchingUp = noted.then((all) =>
    eachStart(
      all.filter(({ id }) => !still.has(id)),
      async ({ at, mark }) => {
        if (!ending.signal.aborted) await (await keep(at, mark)).over();
      },
    ),
  );
  retirement.own(
    catchingUp.catch((error: unknown) => {
      console.warn("[executor] what a Mac deleted is still set aside:", error);
    }),
  );

  /** A program that runs apart can write to its folder. While it does, no
   *  other that may do more is started from there, or the other way round. */
  function claim(id: string, start: MacStart): void {
    const folder = start.folder ?? mac;
    for (const { folder: used, access } of inUse.values())
      if (access !== start.access && (isIn(used, folder) || isIn(folder, used)))
        throw new Error("Quit the other program from this folder first.");
    inUse.set(id, { folder, access: start.access });
  }

  async function run(program: KnownProgram, start: MacStart, parent?: DialogParent) {
    const { runtime } = folders;
    if (!runtime) throw new Error("There is no session to show its windows in.");
    const { id, name } = program;
    claim(id, start);
    let isFollowed = false;
    try {
      const prefs = executorPrefs();
      const isOneWindow = executorDecorations() === "framed";
      const own = bundled(program.path)?.bpp ?? "32";
      const args = executorBootArgs({ ...prefs, sound: true });
      if (isOneWindow) args.push("--one-window", "--size", "640x480");
      else args.push("--bpp", prefs.bpp === "auto" ? own : prefs.bpp);
      const bus = await connectDBus(sessionBusAddress()).catch(() => null);
      const token = bus ? await requestActivationToken(bus) : "";
      bus?.close();
      const home = await realpath(files.folder("home"));
      const hidden = privatePlaces(linuxUserPlaces(folders));
      const at = join(systems, start.profile ?? BROWSER);
      const mark = randomBytes(4).toString("hex");
      const command = await macCommand({
        start,
        id: entryId(APP, id),
        name,
        args,
        sound: prefs.sound,
        at,
        disk: mac,
        home,
        hidden,
        data,
        documents: await documentFolders(home, Object.values(folders.user), hidden),
        looks: join(assets, "vendor/executor/appearance"),
        internet: join(dirname(process.execPath), "yore-internet"),
        runtime,
        mark,
        token,
      });
      // The desktop has its name before its window comes.
      await writing;
      const began = performance.now();
      let kept: KeptFiles | null = null;
      try {
        await noteKept(at, mark, { id, places: command.places });
        kept = await keep(at, mark);
        const files = kept;
        if (!(await start.unchanged()))
          throw new Error("Its folder has just changed. Start it again.");
        const guest = await startGuest({
          unit: guestUnit(entryId(APP, id)),
          description: name,
          command: command.command,
          folder: "/",
          environment: command.environment,
          files: command.files,
        });
        isFollowed = true;
        follow(
          id,
          guest.ended.then(async ({ code, said }) => {
            await command.over();
            await files.over();
            await start.ended();
            if (!code || performance.now() - began > STARTED_MS || ending.signal.aborted) return;
            const why = said.split("\n").at(-1) || `It ended at once (${String(code)}).`;
            await say(`${name} did not start`, why, parent);
          }),
        );
      } catch (error) {
        await command.over();
        await kept?.over();
        throw error;
      } finally {
        command.close();
      }
    } finally {
      if (!isFollowed) inUse.delete(id);
    }
  }

  /** Starts a program, or the Browser (null), once it may. */
  async function launch(path: string | null, parent?: DialogParent): Promise<void> {
    const key = path ?? BROWSER;
    if (starting.has(key)) return;
    starting.add(key);
    try {
      await seeding.catch(() => {});
      await catchingUp.catch(() => {});
      if (!(await ready(PACKAGES, "Mac programs run in it.", parent))) return;
      const program = path === null ? browser : (await learn([path]))[0];
      if (!program) return;
      if (isRunning(program.id)) {
        await say(program.name, `“${program.name}” is running already.`, parent);
        return;
      }
      const start = path === null ? gate.browser() : await gate.mayStart(path);
      if (start) await run(program, start, parent);
    } finally {
      starting.delete(key);
    }
  }

  // ── Files ──
  /** The programs on the Mac disk. */
  async function programsIn(folder: string, deep = 0): Promise<string[]> {
    const found: string[] = [];
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (deep < DEEPEST && !(deep === 0 && ["System Folder", "Disks"].includes(entry.name)))
          found.push(...(await programsIn(path, deep + 1)));
      } else if (entry.isFile() && !/^(?:%|\._)/.test(entry.name)) {
        const { macType } = await readMacFile(disk, path).catch(() => ({ macType: null }));
        if (isMacCode(macType) && !isMacLibrary(macType)) found.push(path);
      }
    }
    return found;
  }

  /** Brings a file to the Mac: a program from there is started, all else is
   *  found in the Browser. */
  async function openPath(given: string, parent?: DialogParent): Promise<void> {
    const path = await realpath(given);
    const { macType } = await readMacFile(disk, path);
    if (isMacCode(macType) && !isMacLibrary(macType)) return launch(path, parent);
    const name = basename(path);
    const file = macFileIn(name, await readPacked(path));
    const isInside = path.startsWith(`${mac}/`);
    if (isInside && (file.kind === "plain" || file.kind === "image")) return launch(null, parent);
    const what = {
      file: "Unpack",
      archive: "Unpack",
      image: "Copy",
      plain: "Copy",
    }[file.kind];
    const agreed = await confirmDialog(`${what} “${name}” to the Mac disk and open it?`, {
      title: TITLE,
      okLabel: what,
      ...(parent ? { parent } : {}),
    });
    if (!agreed) return;
    await seeding.catch(() => {});
    let programs: string[] = [];
    switch (file.kind) {
      case "file": {
        const to = await writeMacFile(macDisk, file);
        if (file.fork.macType === "APPL") programs = [to];
        break;
      }
      case "archive":
        if (
          !(await ready(["unarchiver", "bubblewrap"], "Mac archives are unpacked with it.", parent))
        )
          return;
        programs = await programsIn(await unpackMacArchive(path, macDisk));
        break;
      case "image":
        await copyImage(path, macDisk);
        if (isRunning(BROWSER)) {
          await say(TITLE, "Choose Check For Disk in the Browser’s File menu to see it.", parent);
          return;
        }
        break;
      case "plain":
        await copyMacFile(path, macDisk);
    }
    await launch(programs.length === 1 ? (programs[0] ?? null) : null, parent);
  }

  // ── The window ──
  const hub = signal<HubApp[]>([]);
  async function scan(): Promise<void> {
    await seeding.catch(() => {});
    const programs = await learn(await programsIn(mac));
    const rows: HubApp[] = [
      {
        key: BROWSER,
        name: "Browser",
        icon: "px-apple-finder",
        picture: browser.picture ?? "",
        startupApp: null,
        source: "Built in",
        installed: true,
      },
    ];
    for (const app of BUNDLED_APPS) {
      const path = join(mac, app.name);
      rows.push({
        key: path,
        name: app.name,
        icon: "px-app",
        picture: join(assets, "apps/executor/icons", `${app.name}.png`),
        startupApp: path,
        source: "Bundled",
        installed: programs.some((it) => it.path === path),
      });
    }
    for (const program of programs)
      if (!bundled(program.path))
        rows.push({
          key: program.path,
          name: program.name,
          icon: "px-apple-finder",
          ...(program.picture ? { picture: program.picture } : {}),
          startupApp: program.path,
          source: "My Mac",
          installed: true,
        });
    hub.set(rows);
  }

  const idOf = (key: string) => (key === BROWSER ? key : known.find((it) => it.path === key)?.id);
  /** The keys of the rows that run. */
  const runs = computed(() => {
    const ids = running.get();
    return new Set(hub.get().flatMap(({ key }) => (ids.has(idOf(key) ?? "") ? [key] : [])));
  });

  let mounting: Promise<{ win: Window }> | null = null;
  async function mountHub(): Promise<{ win: Window }> {
    const [compatEntries] = await Promise.all([loadCompatDb(), scan()]);
    let scanning = Promise.resolve();
    const watch = files.watch(`${mac}/`, () => {
      scanning = scanning.then(scan).catch((error: unknown) => {
        console.warn("[executor] the Mac disk cannot be read:", error);
      });
    });
    const { win } = await mountToolkitWindow(
      { app: APP, title: TITLE, width: 720, height: 520, minWidth: 480, minHeight: 340 },
      (shown) =>
        buildExecutorHubView(shown, {
          apps: hub,
          onLaunch: (app) => void tried(() => launch(app.startupApp, shown), app.name, shown),
          onGet: (app) =>
            void tried(
              async () => {
                const wanted = bundled(app.key);
                if (wanted) await writeMacFile(macDisk, await packed(wanted));
                await scan();
              },
              app.name,
              shown,
            ),
          compatEntries,
          decorations: executorDecorations(),
          prefs: executorPrefs(),
          onPrefs: (patch) => {
            setExecutorPrefs(patch);
          },
          onSwitchMode: (mode) => {
            setExecutorDecorations(mode);
            return Promise.resolve(mode);
          },
          modeNote: null,
          running: runs,
          actions: (selected) => [
            new Command("executor.add", "Add…")
              .icon("plus")
              .group("Executor")
              .tooltip("Add a program, an archive or a disk image")
              .onRun(
                () =>
                  void tried(
                    async () => {
                      const path = await openFileDialog({
                        title: "Add to the Mac",
                        okLabel: "Add",
                        parent: shown,
                      });
                      if (path !== null) await openPath(path, shown);
                    },
                    TITLE,
                    shown,
                  ),
              ),
            new Command("executor.stop", "Stop")
              .icon("stop")
              .group("Executor")
              .bindVisible(computed(() => runs.get().has(selected.get()?.key ?? "")))
              .onRun(
                () =>
                  void tried(
                    async () => {
                      const app = selected.get();
                      const id = idOf(app?.key ?? "");
                      if (!app || id === undefined) return;
                      const agreed = await confirmDialog("Unsaved changes will be lost.", {
                        title: `Stop ${app.name}?`,
                        okLabel: "Stop",
                        defaultButton: "cancel",
                        parent: shown,
                      });
                      if (!agreed) return;
                      for (const unit of runningGuests(guestPrefix(entryId(APP, id))))
                        await stopGuest(unit);
                    },
                    TITLE,
                    shown,
                  ),
              ),
            new Command("executor.show-disk", "Show Mac Disk")
              .icon("server")
              .group("Executor")
              .onRun(
                () =>
                  void tried(
                    async () => {
                      const entry = await files.stat(mac);
                      if (entry) await openEntry(entry);
                    },
                    TITLE,
                    shown,
                  ),
              ),
          ],
        }),
    );
    win.onUnload(() => {
      mounting = null;
      watch.cancel();
    });
    return { win };
  }
  async function showHub(): Promise<void> {
    mounting ??= mountHub().catch((error: unknown) => {
      mounting = null;
      throw error;
    });
    showWindowGroup((await mounting).win);
  }

  return {
    show: () => tried(showHub),
    hide(): void {
      for (const shown of getAllInstanceWindows(APP)) hideWindowGroup(shown);
    },
    isVisible: () => isAppWindowVisible(APP),
    async openFile(entry: { path?: string } | null | undefined): Promise<void> {
      const path = entry?.path;
      if (path) await tried(() => openPath(path), basename(path));
    },
    /** `executor:start/<id>`: what a program's own icon does. */
    async openUrl(url: string | URL): Promise<void> {
      const id = /^executor:\/*start\/([^/?#]+)$/.exec(String(url))?.[1];
      const program = known.find((it) => it.id === id);
      if (id === BROWSER) await tried(() => launch(null));
      else if (program) await tried(() => launch(program.path), program.name);
      else await tried(showHub);
    },
    async onQuit(): Promise<void> {
      ending.abort();
      for (const kept of keeping) await kept.stop();
      await writing;
      await retirement.settled();
    },
  };
}
