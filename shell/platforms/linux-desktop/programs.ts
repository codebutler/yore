// The programs a Linux system has, as the desktop's apps: every `.desktop`
// file in the applications folders is an app of the runtime's catalog, whose
// module does one thing: start the program, in a process and a systemd scope
// of its own. Nothing of a program ever runs in the desktop's process.
//
// Yore's own programs keep the ids they have on every platform (`calc`,
// `filer`), so what the shell opens by id opens them; any other goes by its
// desktop file's.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  watch,
  type FSWatcher,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  desktopEntryText,
  launchCommands,
  parseDesktopEntry,
  parseDesktopLink,
  shownIn,
  type DesktopEntry,
  type LaunchTarget,
} from "../../../sdk/platform/native/linux/desktop-entry.ts";
import {
  openersOf,
  readMimeApps,
  readMimeDatabase,
  setDefaultApp,
  typeLabel,
} from "../../../sdk/platform/native/linux/mime.ts";
import type {
  AppContextItem,
  AppManifest,
} from "../../../sdk/system/apps/internal/app-registry-types.ts";
import type { FileKind } from "../../../sdk/platform/file-openers.ts";
import { programName } from "../../../sdk/platform/native/linux/made-apps.ts";
import { isNear } from "../../../sdk/platform/native/linux/near-files.ts";
import { askFileAction } from "../../../sdk/system/scripting/internal/app-requests.ts";
import type { ClientIdentity } from "./clients.ts";
import { declaredBy } from "./declared.ts";
import type { ProgramWatch } from "./program-watch.ts";

const YORE = "computer.yore.";
/** What the session calls itself (`$XDG_CURRENT_DESKTOP`). */
export const DESKTOP_NAMES: readonly string[] = ["Yore"];
/** That name in the names of its files (`yore-mimeapps.list`). */
const SESSION = "yore";
const RESCAN_MS = 300;
/** How long after its file a program's icon may come (Flatpak links one after
 *  the other). */
const ICONS_MS = 4000;

/** The desktop's id for the program of desktop file `id`. */
export function programId(id: string): string {
  return id.startsWith(YORE) ? id.slice(YORE.length) : id;
}

/** The Start menu's folders, by the menu specification's categories; the
 *  first a program names decides. */
const CATEGORY_OF: Readonly<Record<string, string>> = {
  Game: "game",
  Settings: "setting",
  Development: "development",
  Graphics: "studio",
  AudioVideo: "media",
  Audio: "media",
  Video: "media",
  Network: "internet",
  Office: "desk",
  Education: "reference",
  Science: "reference",
  Utility: "accessories",
  System: "system",
};

export function programCategory(entry: Pick<DesktopEntry, "categories" | "extra">): string {
  const own = entry.extra["X-Yore-Category"];
  if (own) return own === "game-beta" ? "game" : own;
  for (const [name, category] of Object.entries(CATEGORY_OF))
    if (entry.categories.includes(name)) return category;
  return "accessories";
}

/** The `.desktop` files under each applications folder, the first of an id
 *  hiding the later ones (a file marked Hidden hides them all). */
export function readDesktopEntries(roots: readonly string[], locale = ""): DesktopEntry[] {
  const seen = new Set<string>();
  const entries: DesktopEntry[] = [];
  const scan = (folder: string, prefix: string) => {
    let names;
    try {
      names = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of names) {
      const path = join(folder, item.name);
      if (item.isDirectory()) {
        scan(path, `${prefix}${item.name}-`);
        continue;
      }
      if (!item.name.endsWith(".desktop")) continue;
      const id = prefix + item.name.slice(0, -".desktop".length);
      if (seen.has(id)) continue;
      seen.add(id);
      try {
        const entry = parseDesktopEntry(id, readFileSync(path, "utf8"), locale);
        if (entry) entries.push({ ...entry, file: path });
      } catch (error) {
        console.warn(`[linux-desktop] ${path} could not be read:`, error);
      }
    }
  };
  for (const root of roots) scan(root, "");
  return entries;
}

/** What a `.desktop` file on the desktop or in a folder opens: a web address, or
 *  a program (a link to an installed one, or a copy of it). One that names no
 *  installed program is a file like any other: a file that came from anywhere
 *  may run anything. For the same reason an address is one of the web's, unless
 *  the file is in `ownFolder`, Yore's own, where shortcuts to its apps are. */
export function launcherAt(
  path: string,
  dataFolders: readonly string[],
  locale = "",
  ownFolder?: string,
) {
  if (!path.endsWith(".desktop")) return null;
  try {
    if (!isNear(path)) return null;
    const real = realpathSync(path);
    const installed = dataFolders
      .map((folder) => join(folder, "applications"))
      .filter((folder) => existsSync(folder))
      .map((folder) => `${realpathSync(folder)}/`)
      .find((folder) => real.startsWith(folder));
    let id = installed ? real.slice(installed.length, -".desktop".length).replaceAll("/", "-") : "";
    const text = readFileSync(real, "utf8");
    const link = parseDesktopLink(text, locale);
    if (link) {
      const own = ownFolder !== undefined && real.startsWith(`${realpathSync(ownFolder)}/`);
      // An address may hold one of Yore's own behind `#link=`.
      if (!own && (!/^(https?|mailto):/i.test(link.url) || /#link=/i.test(link.url))) return null;
      const { name, ...rest } = link;
      return { label: name, ...rest };
    }
    if (!installed) {
      const name = basename(real);
      const same = dataFolders
        .map((folder) => join(folder, "applications", name))
        .find((each) => existsSync(each) && readFileSync(each, "utf8") === text);
      if (!same) return null;
      id = name.slice(0, -".desktop".length);
    }
    const entry = parseDesktopEntry(id, text, locale);
    if (!entry) return null;
    const icon = entry.extra["X-Yore-Icon"];
    return { appId: programId(id), label: entry.name, ...(icon ? { icon } : {}) };
  } catch {
    return null;
  }
}

/** A program's window says who it is with its `app_id`: the desktop file's
 *  id, the name the file says its windows have, or (as many do) either in
 *  other letters, or only the last part. */
export function entryOfWindow(
  entries: readonly DesktopEntry[],
  appId: string,
): DesktopEntry | null {
  if (!appId) return null;
  const lower = appId.toLowerCase();
  const last = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const by = [
    (entry: DesktopEntry) => entry.id === appId,
    (entry: DesktopEntry) => entry.startupWmClass === appId,
    (entry: DesktopEntry) => entry.id.toLowerCase() === lower,
    (entry: DesktopEntry) => entry.startupWmClass?.toLowerCase() === lower,
    (entry: DesktopEntry) => last(entry.id) === last(appId),
  ];
  for (const matches of by) {
    const found = entries.find(matches);
    if (found) return found;
  }
  return null;
}

/** The scope unit a program runs in (systemd's desktop environment names:
 *  `app-<launcher>-<id>-<random>.scope`). */
export function scopeName(id: string, random: string): string {
  const escaped = id.replace(
    /[^A-Za-z0-9:_.]/g,
    (char) => `\\x${(char.codePointAt(0) ?? 0).toString(16).padStart(2, "0")}`,
  );
  return `app-yore-${escaped}-${random}.scope`;
}

/** The arguments of a `systemd-run` of release `systemd` that starts `command`
 *  in a scope of its own, called `unit`. */
export function scopeArguments(
  unit: string,
  description: string,
  command: readonly string[],
  systemd: number,
): string[] {
  return [
    "--user",
    "--scope",
    "--collect",
    "--quiet",
    // A `$` in a file's name is no variable. Releases that would read it as
    // one have the option; older ones do not know it, and never did.
    ...(systemd >= 254 ? ["--expand-environment=no"] : []),
    "--slice=app.slice",
    `--unit=${unit}`,
    `--description=${description}`,
    "--",
    ...command,
  ];
}

const releases = new Map<string, Promise<number>>();
/** The release of the `systemd-run` at `program`; 0 when it does not say. */
function systemdRelease(program: string): Promise<number> {
  let asked = releases.get(program);
  if (!asked) {
    asked = new Promise((resolve) => {
      execFile(program, ["--version"], { timeout: 5000 }, (_error, out) => {
        resolve(Number(/^systemd (\d+)/.exec(out)?.[1] ?? 0));
      });
    });
    releases.set(program, asked);
  }
  return asked;
}

export function findExecutable(name: string, path: string): string | null {
  // Whether one that is far is there shows when it starts.
  if (name.includes("/")) return !isNear(name) || existsSync(name) ? name : null;
  for (const folder of path.split(":")) {
    const candidate = join(folder || ".", name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** How long programs have to end when they are told to. */
const STOP_MS = 3000;

/** Whether process `pid` still runs. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** What a terminal program is started in, by what is installed. */
const TERMINALS: readonly (readonly string[])[] = [
  ["yore-terminal", "-e"],
  ["xdg-terminal-exec"],
  ["foot"],
];

export interface LinuxProgramsOptions {
  /** The folders holding `applications/`, most important first. */
  readonly dataFolders: readonly string[];
  /** The folders holding `mimeapps.list`, most important first. */
  readonly configFolders?: readonly string[];
  /** Where the neighbors' shared folders are mounted. */
  readonly neighbors?: string | null;
  readonly locale?: string;
  /** The environment programs start with, read at each start. */
  environment(): Record<string, string>;
  /** Lets the program started next bring its window forward. */
  activationToken(): string | Promise<string>;
  /** What a program's own menu offers besides. */
  rows?(entry: DesktopEntry): readonly AppContextItem[];
  register(id: string, manifest: AppManifest): void;
  unregister(id: string): void;
  /** The programs changed. */
  changed?(): void;
  /** Hears of each program a user starts, from its start to its end. */
  readonly watch?: Pick<ProgramWatch, "starting" | "ended">;
  /** Runs a wallpaper or a screen saver: a program of the desktop's own
   *  picture, not of a window. `launch` starts it with a pipe to tell it
   *  things by. None: this process shows no desktop. */
  visual?(kind: "wallpaper" | "saver", launch: () => Promise<ChildProcess>): DesktopVisualProgram;
}

/** A wallpaper or a screen saver, as the app runtime starts and stops it. */
export interface DesktopVisualProgram {
  start(): Promise<void>;
  stop(): void;
  isActive(): boolean;
}

/** The file of an app made in Wrench, by which Wrench finds the project it was
 *  made from; null for any other program. */
function madeProgram(entry: DesktopEntry): string | null {
  if (!entry.id.startsWith(YORE) || !entry.extra["X-Yore-Source"]) return null;
  const [command] = launchCommands(entry);
  return command?.[0] === "yore-wap" ? (command[1] ?? null) : null;
}

/** A Wren script as a program: `yore-wap` runs it, under the name it gives
 *  its windows (yore-launch.c). */
export function scriptEntry(path: string): DesktopEntry {
  const file = basename(path);
  const id = `${YORE}wap.${programName(file)}`;
  const text = desktopEntryText({
    name: file.replace(/\.wren$/i, ""),
    exec: ["yore-wap", path, "%F"],
    startupWmClass: id,
    extra: { "X-Yore-Icon": "px-script" },
  });
  const entry = parseDesktopEntry(id, text);
  if (!entry) throw new Error(`${path} is no script to run.`);
  return entry;
}

/** What a `.desktop` file of Yore's says its program is, beside an app. */
function visualKind(entry: DesktopEntry): "wallpaper" | "saver" | null {
  const kind = entry.id.startsWith(YORE) ? entry.extra["X-Yore-Kind"] : undefined;
  return kind === "wallpaper" || kind === "saver" ? kind : null;
}

export interface RunHow {
  /** A script asks it something: it shows no window. */
  readonly told?: boolean;
  /** Nobody is waiting for its window. */
  readonly quiet?: boolean;
}

export interface LinuxPrograms {
  /** The programs of the menus, by folder. */
  menu(): ReadonlyMap<string, readonly { readonly id: string; readonly entry: DesktopEntry }[]>;
  entry(id: string): DesktopEntry | null;
  /** Every program, the ones no menu shows included. */
  all(): ReadonlyMap<string, DesktopEntry>;
  /** `told`: for a script to ask one of Yore's apps something, which opens no
   *  window by itself. */
  start(id: string, target?: LaunchTarget, told?: boolean): Promise<void>;
  /** Starts what `entry`, of any folder, says. */
  run(entry: DesktopEntry, target?: LaunchTarget, how?: RunHow): Promise<void>;
  /** Opens an address in the program that opens its scheme, the user's default
   *  first. */
  openAddress(url: string): Promise<void>;
  /** Those that open a file of this name, the user's default first. */
  openers(file: { readonly name: string; readonly mime?: string }): readonly string[];
  /** What the system calls such a file, and how to choose its program for good;
   *  null for one it does not know. */
  kindOf(file: { readonly name: string; readonly mime?: string }): FileKind | null;
  /** Runs the Wren script at `path` as a program of its own (`yore-wap`). */
  runScript(path: string, files: readonly string[]): Promise<void>;
  identify(appId: string, pid: number): ClientIdentity;
  /** Tells the programs to end and waits a moment for it: those started here,
   *  and with `whole`, for a session of its own, those Yore's apps started. */
  stopAll(whole: boolean): Promise<void>;
  dispose(): void;
}

export function startLinuxPrograms(options: LinuxProgramsOptions): LinuxPrograms {
  const roots = options.dataFolders.map((folder) => join(folder, "applications"));
  let entries = new Map<string, DesktopEntry>();
  /** What each registered program was registered from. */
  const registered = new Map<string, string>();
  /** The programs started from here, by process. */
  const started = new Map<number, ClientIdentity>();
  const watches = new Map<string, FSWatcher>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  async function spawnCommand(
    entry: DesktopEntry,
    command: readonly string[],
    { told = false, piped = false }: { readonly told?: boolean; readonly piped?: boolean } = {},
    again?: () => void,
  ): Promise<ChildProcess> {
    const environment = options.environment();
    if (told) environment["YORE_TOLD"] = "1";
    if (piped) environment["YORE_WALLPAPER"] = "1";
    const path = environment["PATH"] ?? "/usr/local/bin:/usr/bin";
    let [program = "", ...args] = command;
    const found = findExecutable(program, path);
    if (!found) throw new Error(`“${entry.name}” is not installed: there is no ${program}.`);
    program = found;
    if (entry.terminal) {
      const terminal = TERMINALS.find(([name]) => name && findExecutable(name, path));
      if (!terminal) throw new Error(`“${entry.name}” runs in a terminal, and none is installed.`);
      args = [...terminal.slice(1), program, ...args];
      program = terminal[0] ?? "";
    }
    const token = told || piped ? "" : await options.activationToken();
    const runtime = environment["XDG_RUNTIME_DIR"];
    const systemdRun =
      runtime && existsSync(join(runtime, "systemd/private"))
        ? findExecutable("systemd-run", path)
        : null;
    // The user's service manager gives the program a scope of its own, so a
    // program that runs away takes nothing else with it.
    if (systemdRun) {
      args = scopeArguments(
        scopeName(entry.id, randomBytes(4).toString("hex")),
        entry.name,
        [program, ...args],
        await systemdRelease(systemdRun),
      );
      program = systemdRun;
    }
    // The desktop waits until the new process has gone to its folder and
    // become the program: where that may take for ever, both are a shell's to do.
    let folder = homedir();
    const isFolderNear = !entry.path || isNear(entry.path);
    if (entry.path && isFolderNear && existsSync(entry.path)) folder = entry.path;
    if (!isFolderNear || !isNear(program)) {
      args = ["-c", 'cd "$0"; exec "$@"', isFolderNear ? folder : entry.path, program, ...args];
      program = "/bin/sh";
    }
    return new Promise((resolve, reject) => {
      const child = spawn(program, args, {
        cwd: folder,
        detached: true,
        // What it prints goes where the session's own does (the journal).
        stdio: [piped ? "pipe" : "ignore", "inherit", "inherit"],
        env: token
          ? { ...environment, XDG_ACTIVATION_TOKEN: token, DESKTOP_STARTUP_ID: token }
          : environment,
      });
      child.once("error", reject);
      child.once("spawn", () => {
        const { pid } = child;
        // The terminal a program is in is a program of its own, and may hold others.
        if (pid !== undefined && !entry.terminal) {
          const id = programId(entry.id);
          const icon = entry.extra["X-Yore-Icon"];
          started.set(pid, { app: id, label: entry.name, ...(icon ? { icon } : {}) });
          child.once("exit", (code, signal) => {
            started.delete(pid);
            if (again)
              options.watch?.ended(
                entry,
                id,
                { code, signal },
                { own: entry.id.startsWith(YORE), again },
              );
          });
        }
        child.unref();
        resolve(child);
      });
    });
  }

  async function start(id: string, target: LaunchTarget = {}, told = false): Promise<void> {
    const entry = entries.get(id);
    if (!entry) throw new Error(`There is no program ${id}.`);
    await run(entry, target, { told });
  }

  async function run(
    entry: DesktopEntry,
    target: LaunchTarget = {},
    { told = false, quiet = false }: RunHow = {},
  ): Promise<void> {
    const commands = launchCommands(entry, target);
    if (!commands.length) throw new Error(`“${entry.name}” does not say how it is started.`);
    // One a script asks something shows no window, and a terminal's program
    // shows the terminal's.
    const seen = !told && !quiet && !entry.terminal;
    for (const command of commands) {
      const failed = seen
        ? options.watch?.starting({ id: programId(entry.id), label: entry.name })
        : undefined;
      try {
        await spawnCommand(entry, command, { told }, () => {
          run(entry, target).catch((error: unknown) => {
            console.warn(`[linux-desktop] ${entry.id} did not start again:`, String(error));
          });
        });
      } catch (error) {
        failed?.();
        throw error;
      }
    }
  }

  /** A made app's own right-click row. */
  const openInWrench = (program: string) => ({
    label: "Open in Wrench",
    action: () => start("wrench", { files: [program] }),
  });

  function manifest(id: string, entry: DesktopEntry): AppManifest {
    const schemes = entry.mimeTypes
      .filter((type) => type.startsWith("x-scheme-handler/"))
      .map((type) => type.slice("x-scheme-handler/".length));
    const types = entry.mimeTypes.filter((type) => !type.startsWith("x-scheme-handler/"));
    const pathOf = (file: unknown) => {
      const path = (file as { path?: unknown } | null)?.path;
      if (typeof path !== "string") throw new TypeError("A file to open has no path");
      return path;
    };
    const visual = visualKind(entry);
    if (visual)
      return {
        label: entry.name,
        kind: visual,
        icon: entry.extra["X-Yore-Icon"] ?? "px-image",
        startMenu: false,
        module: () =>
          Promise.resolve({
            create() {
              if (!options.visual) throw new Error("Only the desktop shows a wallpaper.");
              return options.visual(visual, () => {
                const [command] = launchCommands(entry);
                if (!command) throw new Error(`“${entry.name}” does not say how it is started.`);
                return spawnCommand(entry, command, { piped: true });
              });
            },
          }),
      };
    const made = madeProgram(entry);
    const rows = [...(made ? [openInWrench(made)] : []), ...(options.rows?.(entry) ?? [])];
    return {
      label: entry.name,
      kind: "app",
      category: programCategory(entry),
      ...(entry.file ? { installedPath: entry.file } : {}),
      icon: entry.extra["X-Yore-Icon"] ?? "px-app",
      ...(entry.comment ? { description: entry.comment } : {}),
      keywords: [...entry.keywords],
      ...(entry.extra["X-Yore-Help"] ? { help: entry.extra["X-Yore-Help"] } : {}),
      ...(entry.extra["X-Yore-Packages"]
        ? { packages: entry.extra["X-Yore-Packages"].split(",") }
        : {}),
      startMenu: shownIn(entry, DESKTOP_NAMES),
      ...declaredBy(entry, id, options.neighbors),
      ...(rows.length ? { contextItems: () => rows } : {}),
      ...(types.includes("inode/directory")
        ? { opens: ["folder"], fileIcon: "px-folder" }
        : { opens: [] }),
      openMimes: types,
      schemes,
      module: () =>
        Promise.resolve({
          create: () => ({
            show: () => start(id),
            openFile: (file: unknown) => start(id, { files: [pathOf(file)] }),
            // Another that claims the scheme too may be the user's default.
            openUrl: (url: string | URL) => openAddress(String(url), id),
            runFileAction: (action: string, { entry: file }: { entry: unknown }) =>
              askFileAction(id, action, file),
          }),
        }),
    };
  }

  let types: ReturnType<typeof readMimeDatabase> | null = null;
  /** The ids that open one of `kinds`; Yore's own before another program,
   *  unless the user said otherwise, and last the apps that can when asked to
   *  (`alsoOpenedTypes`). */
  function openersFor(kinds: readonly string[]): string[] {
    const claims = [...entries.values()]
      .sort((a, b) => Number(b.id.startsWith(YORE)) - Number(a.id.startsWith(YORE)))
      .map(({ id, mimeTypes }) => ({ id, types: mimeTypes }));
    for (const { id, extra } of entries.values())
      if (extra["X-Yore-MimeType"]) claims.push({ id, types: extra["X-Yore-MimeType"].split(",") });
    return openersOf(
      kinds,
      readMimeApps({
        desktop: SESSION,
        configFolders: options.configFolders ?? [],
        dataFolders: options.dataFolders,
      }),
      claims,
    ).map(programId);
  }

  async function openAddress(url: string, otherwise?: string): Promise<void> {
    const scheme = url.slice(0, url.indexOf(":")).toLowerCase();
    const id = openersFor([`x-scheme-handler/${scheme}`])[0] ?? otherwise;
    if (!id) throw new Error(`No program opens “${scheme}:” addresses.`);
    await start(id, { urls: [url] });
  }

  function scan() {
    // A program that came may have brought types with it.
    types = null;
    const next = new Map(
      readDesktopEntries(roots, options.locale).map((entry) => [programId(entry.id), entry]),
    );
    for (const id of registered.keys())
      if (!next.has(id)) {
        options.unregister(id);
        registered.delete(id);
      }
    entries = next;
    for (const [id, entry] of next) {
      const said = JSON.stringify(entry);
      if (registered.get(id) === said) continue;
      if (registered.has(id)) options.unregister(id);
      options.register(id, manifest(id, entry));
      registered.set(id, said);
    }
    options.changed?.();
  }

  // The user's own folder may not be there yet, and is where programs come.
  try {
    if (roots[0]) mkdirSync(roots[0], { recursive: true });
  } catch {
    // A home that cannot be written: nothing will come there.
  }
  scan();
  const rescan = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (disposed) return;
      scan();
      timer = setTimeout(() => {
        if (!disposed) options.changed?.();
      }, ICONS_MS);
    }, RESCAN_MS);
  };
  /** The nearest folder there is to `root`: itself, or one it would be in. */
  const nearest = (root: string) => {
    let at = root;
    while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
    return at;
  };
  /** Hears of what comes to `root`, or while there is no such folder (Flatpak
   *  makes its own with the first program) of what comes where it would be. */
  const follow = (root: string) => {
    const at = nearest(root);
    const closer = () => {
      if (at === root || nearest(root) === at) return;
      watches.get(root)?.close();
      follow(root);
      if (nearest(root) === root) rescan();
    };
    try {
      watches.set(root, watch(at, at === root ? rescan : closer));
    } catch {
      // A folder that may not be read: nothing to hear from.
      return;
    }
    // It may have come while it was looked for.
    closer();
  };
  for (const root of roots) follow(root);

  return {
    menu() {
      const folders = new Map<string, { id: string; entry: DesktopEntry }[]>();
      for (const [id, entry] of entries) {
        if (!shownIn(entry, DESKTOP_NAMES)) continue;
        const category = programCategory(entry);
        const list = folders.get(category) ?? [];
        list.push({ id, entry });
        folders.set(category, list);
      }
      for (const list of folders.values())
        list.sort((a, b) => a.entry.name.localeCompare(b.entry.name));
      return folders;
    },
    entry: (id) => entries.get(id) ?? null,
    all: () => entries,
    start,
    run,
    openAddress,
    openers({ name, mime }) {
      types ??= readMimeDatabase(options.dataFolders);
      const type = types.typeOf(name) ?? mime;
      return type ? openersFor(types.lineage(type)) : [];
    },
    kindOf({ name, mime }) {
      types ??= readMimeDatabase(options.dataFolders);
      const [type] = types.lineage(types.typeOf(name) ?? mime ?? "");
      const [config] = options.configFolders ?? [];
      // Bytes nobody knows are no kind of file.
      if (!type || type === "application/octet-stream" || config === undefined) return null;
      return {
        label: typeLabel(type, options.dataFolders),
        openWith(id) {
          const entry = entries.get(id);
          if (!entry) throw new Error(`There is no program ${id}.`);
          setDefaultApp({ desktop: SESSION, config, type, id: entry.id });
        },
      };
    },
    async runScript(path, files) {
      await run(scriptEntry(path), { files });
    },
    identify(appId, pid) {
      const entry = entryOfWindow([...entries.values()], appId);
      if (entry) return { app: programId(entry.id), label: entry.name };
      const own = started.get(pid);
      if (own) return own;
      return { app: appId || "program", label: appId || "Program", unknown: true };
    },
    async stopAll(whole) {
      const { XDG_RUNTIME_DIR: runtime, PATH: path = "/usr/bin" } = options.environment();
      const systemctl =
        whole && runtime && existsSync(join(runtime, "systemd/private"))
          ? findExecutable("systemctl", path)
          : null;
      // It returns once they ended. One that takes longer is not waited for.
      const stopped =
        systemctl !== null &&
        (await new Promise<boolean>((resolve) => {
          execFile(
            systemctl,
            ["--user", "stop", "app-yore-*.scope"],
            { timeout: STOP_MS, env: options.environment() },
            (error) => {
              resolve(!error || error.killed === true);
            },
          );
        }));
      if (stopped) return;
      const pids = [...started.keys()];
      for (const pid of pids)
        try {
          // Each leads a group of its own.
          process.kill(-pid, "SIGTERM");
        } catch {
          // It just ended.
        }
      const late = performance.now() + STOP_MS;
      while (pids.some(isRunning) && performance.now() < late)
        await new Promise((resolve) => setTimeout(resolve, 20));
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      for (const each of watches.values()) each.close();
      for (const id of registered.keys()) options.unregister(id);
      registered.clear();
    },
  };
}
