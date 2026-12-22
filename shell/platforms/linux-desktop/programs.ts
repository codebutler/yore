// The programs a Linux system has, as the desktop's apps: every `.desktop`
// file in the applications folders is an app of the runtime's catalog, whose
// module does one thing: start the program, in a process and a systemd scope
// of its own. Nothing of a program ever runs in the desktop's process.
//
// Yore's own programs keep the ids they have on every platform (`calc`,
// `filer`), so what the shell opens by id opens them; any other goes by its
// desktop file's.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  launchCommands,
  parseDesktopEntry,
  shownIn,
  type DesktopEntry,
  type LaunchTarget,
} from "../../../sdk/platform/native/linux/desktop-entry.ts";
import type { AppManifest } from "../../../sdk/system/apps/internal/app-registry-types.ts";
import type { ClientIdentity } from "./clients.ts";

const YORE = "computer.yore.";
/** What the session calls itself (`$XDG_CURRENT_DESKTOP`). */
export const DESKTOP_NAMES: readonly string[] = ["Yore"];
const RESCAN_MS = 300;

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
        if (entry) entries.push(entry);
      } catch (error) {
        console.warn(`[linux-desktop] ${path} could not be read:`, error);
      }
    }
  };
  for (const root of roots) scan(root, "");
  return entries;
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

function findExecutable(name: string, path: string): string | null {
  if (name.includes("/")) return existsSync(name) ? name : null;
  for (const folder of path.split(":")) {
    const candidate = join(folder || ".", name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** What a terminal program is started in, by what is installed. */
const TERMINALS: readonly (readonly string[])[] = [["xdg-terminal-exec"], ["foot"]];

export interface LinuxProgramsOptions {
  /** The folders holding `applications/`, most important first. */
  readonly dataFolders: readonly string[];
  readonly locale?: string;
  /** The environment programs start with, read at each start. */
  environment(): Record<string, string>;
  /** Lets the program started next bring its window forward. */
  activationToken(): string;
  register(id: string, manifest: AppManifest): void;
  unregister(id: string): void;
  /** The programs changed. */
  changed?(): void;
}

export interface LinuxPrograms {
  /** The programs of the menus, by folder. */
  menu(): ReadonlyMap<string, readonly { readonly id: string; readonly entry: DesktopEntry }[]>;
  entry(id: string): DesktopEntry | null;
  start(id: string, target?: LaunchTarget): Promise<void>;
  /** The program that opens content of `type`: Yore's own before another. */
  opener(type: string): string | null;
  identify(appId: string, pid: number): ClientIdentity;
  dispose(): void;
}

export function startLinuxPrograms(options: LinuxProgramsOptions): LinuxPrograms {
  const roots = options.dataFolders.map((folder) => join(folder, "applications"));
  let entries = new Map<string, DesktopEntry>();
  /** What each registered program was registered from. */
  const registered = new Map<string, string>();
  /** The programs started from here, by process. */
  const started = new Map<number, string>();
  const watches: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  async function run(entry: DesktopEntry, command: readonly string[]): Promise<void> {
    const environment = options.environment();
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
    const token = options.activationToken();
    const runtime = environment["XDG_RUNTIME_DIR"];
    // The user's service manager gives the program a scope of its own, so a
    // program that runs away takes nothing else with it.
    if (
      runtime &&
      existsSync(join(runtime, "systemd/private")) &&
      findExecutable("systemd-run", path)
    ) {
      args = [
        "--user",
        "--scope",
        "--collect",
        "--quiet",
        "--slice=app.slice",
        `--unit=${scopeName(entry.id, randomBytes(4).toString("hex"))}`,
        `--description=${entry.name}`,
        "--",
        program,
        ...args,
      ];
      program = "systemd-run";
    }
    await new Promise<void>((resolve, reject) => {
      const child = spawn(program, args, {
        cwd: entry.path && existsSync(entry.path) ? entry.path : homedir(),
        detached: true,
        // What it prints goes where the session's own does (the journal).
        stdio: ["ignore", "inherit", "inherit"],
        env: { ...environment, XDG_ACTIVATION_TOKEN: token, DESKTOP_STARTUP_ID: token },
      });
      child.once("error", reject);
      child.once("spawn", () => {
        const { pid } = child;
        if (pid !== undefined) {
          started.set(pid, programId(entry.id));
          child.once("exit", () => {
            started.delete(pid);
          });
        }
        child.unref();
        resolve();
      });
    });
  }

  async function start(id: string, target: LaunchTarget = {}): Promise<void> {
    const entry = entries.get(id);
    if (!entry) throw new Error(`There is no program ${id}.`);
    const commands = launchCommands(entry, target);
    if (!commands.length) throw new Error(`“${entry.name}” does not say how it is started.`);
    for (const command of commands) await run(entry, command);
  }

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
    return {
      label: entry.name,
      kind: "app",
      category: programCategory(entry),
      icon: entry.extra["X-Yore-Icon"] ?? "px-app",
      ...(entry.comment ? { description: entry.comment } : {}),
      keywords: [...entry.keywords],
      startMenu: shownIn(entry, DESKTOP_NAMES),
      opens: types.includes("inode/directory") ? ["folder"] : [],
      openMimes: types,
      schemes,
      module: () =>
        Promise.resolve({
          create: () => ({
            show: () => start(id),
            openFile: (file: unknown) => start(id, { files: [pathOf(file)] }),
            openUrl: (url: string | URL) => start(id, { urls: [String(url)] }),
          }),
        }),
    };
  }

  function scan() {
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

  scan();
  for (const root of roots)
    try {
      watches.push(
        watch(root, () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (!disposed) scan();
          }, RESCAN_MS);
        }),
      );
    } catch {
      // No such folder: nothing to hear from.
    }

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
    start,
    opener(type) {
      const takers = [...entries].filter(([, entry]) => entry.mimeTypes.includes(type));
      const found = takers.find(([, entry]) => entry.id.startsWith(YORE)) ?? takers[0];
      return found?.[0] ?? null;
    },
    identify(appId, pid) {
      const entry = entryOfWindow([...entries.values()], appId);
      if (entry) return { app: programId(entry.id), label: entry.name };
      const id = started.get(pid);
      const own = id === undefined ? undefined : entries.get(id);
      if (id !== undefined && own) return { app: id, label: own.name };
      return { app: appId || "program", label: appId || "Program" };
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      for (const each of watches) each.close();
      for (const id of registered.keys()) options.unregister(id);
      registered.clear();
    },
  };
}
