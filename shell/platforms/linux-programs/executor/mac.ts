// One Mac as a program of the computer's: what the engine is given to see,
// and the command that starts it. What it may have was decided before
// (apps/executor/may-start.ts).
//
// Its disk is one folder and all it sees of the files. "own": a sandbox whose
// disk holds the program's folder and a System Folder, and with no network.
// "files": the disk holds the home folder besides, without what Yore keeps
// there and without its hidden files; the rest of the computer the engine reaches as any program of
// the user's does, and gives the Mac none of it.
import { closeSync, mkdirSync } from "node:fs";
import { mkdir, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { emptyApplication } from "../../../../apps/executor/empty-application.ts";
import type { MacStart } from "../../../../apps/executor/may-start.ts";
import {
  openSandbox,
  type SandboxFolder,
} from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import {
  namedEnvironment,
  sessionEnvironment,
} from "../../../../sdk/platform/native/linux/programs/guest-program.ts";
import {
  heard,
  soundEnvironment,
  type PipedSound,
} from "../../../../sdk/platform/native/linux/programs/heard.ts";
import { makeNamedPipe } from "../../../../sdk/platform/native/linux/programs/libc.ts";
import { openApartSocket } from "../../../../sdk/platform/native/linux/wayland/apart-socket.ts";
import { doubleName } from "../../../../sdk/system/files/classic-mac.ts";
import { isIn } from "../shelf/folders.ts";
import { holdFolder } from "../shelf/held.ts";

const ENGINE = "/usr/lib/yore/executor/executor";
/** The disk's name, as every Mac came with. */
const DISK = "Macintosh HD";
const SYSTEM = "System Folder";
/** Where one with the user's files has its disk: a folder every system has,
 *  empty as a rule, and for this program alone something else. */
const ROOM = "/mnt";
/** The names a disk may not give a program's folder. */
const TAKEN = new Set([SYSTEM, "Home"]);
/** What a Mac plays. */
const MAC_SOUND: PipedSound = { format: "u8", rate: 22255, channels: 1 };

export interface MacOptions {
  readonly start: MacStart;
  /** What its windows are called by, and the program's name. */
  readonly id: string;
  readonly name: string;
  /** The engine's options. */
  readonly args: readonly string[];
  /** It is heard. */
  readonly sound: boolean;
  /** Where this Mac keeps its System Folder and its settings. */
  readonly at: string;
  /** The Mac disk of the Browser. */
  readonly disk: string;
  readonly home: string;
  /** `privatePlaces`. */
  readonly hidden: readonly string[];
  /** The looks the engine can wear, as files for a System Folder. */
  readonly looks: string;
  readonly runtime: string;
  /** Another number for each start. */
  readonly mark: string;
  readonly token: string;
}

export interface MacCommand {
  readonly command: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly files: readonly number[];
  /** Once it was started, or if it is not. */
  close(): void;
  /** Once it has ended. */
  over(): Promise<void>;
}

/** What no Mac program sees of the user's files, by where it really is: Yore's
 *  folders (`library`), and the hidden files of the home folder with what they
 *  are links to. What stays is a place of the system's behind one, which
 *  everybody may read, and the session's sockets (`runtime`): the engine needs
 *  both. */
export async function privatePlaces(
  home: string,
  library: readonly string[],
  runtime: string,
): Promise<string[]> {
  const names = (await readdir(home)).filter((name) => name.startsWith("."));
  const hidden = await Promise.all(
    names.map(async (name) => {
      const path = await realpath(join(home, name)).catch(() => null);
      // A link to all of the home folder hides itself and no more.
      if (path === null || isIn(path, home) || isIn(path, runtime)) return [];
      if (isIn(home, path)) return [path];
      return (await stat(path)).uid === process.getuid?.() ? [path] : [];
    }),
  );
  const own = await Promise.all(library.map((path) => realpath(path).catch(() => path)));
  return [...new Set([...own, ...hidden.flat()])];
}

/** What puts nothing in the place of what is at `path`, for good: what a program
 *  saved in an empty folder there would be gone when it ends. */
const cover = async (path: string): Promise<((at: string) => string[])[]> => {
  const info = await stat(path).catch(() => null);
  if (!info) return [];
  return [
    (at) =>
      info.isDirectory() ? ["--tmpfs", at, "--remount-ro", at] : ["--ro-bind", "/dev/null", at],
  ];
};

/** What the engine is told of where its things are, by the names it reads. */
export function engineFolders(disk: string, settings: string, images: string) {
  return {
    LocalVolume: disk,
    SystemFolder: `${disk}/${SYSTEM}`,
    Configuration: `${settings}/Configuration`,
    ExecutorDirectoryMap: `${settings}/cnidmap`,
    OffsetFile: `${settings}/offset_file`,
    PrintersIni: `${settings}/printers.ini`,
    PrintDef: `${settings}/printdef.ini`,
    MacVolumes: images,
  };
}

/** What a folder is called on the disk. */
export function folderOnDisk(path: string, hidden: boolean): string {
  const name = basename(path);
  // One Yore made is called after a digest.
  return hidden || !name || TAKEN.has(name) ? "Program" : name;
}

/** Where a folder in the home folder is on the disk, or null. */
export function inHome(path: string, home: string, hidden: readonly string[]): string | null {
  if (!isIn(home, path) || hidden.some((folder) => isIn(folder, path))) return null;
  return `Home${path.slice(home.length)}`;
}

/** Makes the System Folder what this Mac starts with, then starts it. From
 *  inside: the folder is the Mac's, and a link it left there leads no further
 *  than it can go itself. */
const FURNISH = `
system=$1 looks=$2 empty=$3
shift 3
mkdir -p "$system" || exit
for look in mac.rsrc windows.rsrc; do
  [ -e "$system/$look" ] && continue
  cp --remove-destination "$looks/$look.ad" "$system/${doubleName("$look")}" || exit
  cp --remove-destination "$looks/$look" "$system/$look" || exit
done
if [ -n "$empty" ]; then
  rm -f "$system/Browser" && : >"$system/Browser" || exit
  cp --remove-destination "$empty" "$system/${doubleName("Browser")}" || exit
fi
exec "$@"
`;

export async function macCommand(options: MacOptions): Promise<MacCommand> {
  const { start, id, name, at, disk, home, hidden, runtime, mark, token } = options;
  const browser = start.path === null || start.folder === null;
  // The Browser's is on the Mac disk, as on a Mac.
  const system = join(at, SYSTEM);
  const settings = join(at, "settings");
  const sound = join(at, "sound");
  const empty = join(at, "empty");
  await mkdir(settings, { recursive: true });
  if (!browser) {
    await mkdir(system, { recursive: true });
    // The engine starts the "Browser" of its System Folder when a program ends,
    // and itself ends with that. This one ends at once.
    await writeFile(empty, emptyApplication());
  }
  await rm(sound, { force: true });
  if (options.sound) makeNamedPipe(sound);

  const engine = (
    at: { disk: string; sound: string; looks: string; empty: string },
    program: string | null,
  ) =>
    [
      ["bash", "-c", FURNISH, "furnish"],
      [`${at.disk}/${SYSTEM}`, at.looks, browser ? "" : at.empty],
      ENGINE,
      options.args,
      ["--nodrivesearch", `--name=${name}`, `--app-id=${id}`],
      options.sound ? ["--sound-output", at.sound] : ["--nosound"],
      program === null ? [] : [`${at.disk}/${program}`],
    ].flat();
  const played = (command: readonly string[]) =>
    options.sound ? heard(sound, name, command, MAC_SOUND) : [...command];
  const program = browser ? null : basename(start.path);
  const activation: Record<string, string> = token ? { XDG_ACTIVATION_TOKEN: token } : {};

  if (start.access === "own") {
    const room = {
      disk: `/${DISK}`,
      sound: "/run/user/yore/sound",
      looks: "/looks",
      empty: "/empty",
    };
    const folders: SandboxFolder[] = [{ from: options.looks, to: room.looks }];
    let on: string | null = null;
    if (browser) folders.push({ from: disk, to: room.disk, writable: true });
    else {
      const folder = folderOnDisk(
        start.folder,
        hidden.some((it) => start.folder?.startsWith(`${it}/`)),
      );
      on = `${folder}/${program ?? ""}`;
      folders.push(
        // Another program may write where this folder is.
        { from: holdFolder(start.folder), to: `${room.disk}/${folder}`, writable: true },
        { from: system, to: `${room.disk}/${SYSTEM}`, writable: true },
        { from: empty, to: room.empty },
      );
    }
    folders.push({ from: settings, to: "/settings", writable: true });
    if (options.sound) folders.push({ from: sound, to: room.sound, writable: true });

    const display = process.env["WAYLAND_DISPLAY"];
    if (!display) throw new Error("There is no session to show its windows in.");
    const sockets = join(runtime, "yore", "executor");
    mkdirSync(sockets, { recursive: true, mode: 0o700 });
    const socket = join(sockets, mark);
    const wayland = openApartSocket(
      isAbsolute(display) ? display : join(runtime, display),
      socket,
      {
        app: id,
        instance: mark,
        mac: true,
      },
    );
    const sandbox = openSandbox(
      {
        folder: "/",
        folders,
        environment: {
          // An image is never asked about: only the Browser's Mac has them.
          ...engineFolders(room.disk, "/settings", browser ? `${room.disk}/Disks` : ""),
          ...activation,
        },
        wayland,
      },
      engine(room, on),
    );
    return {
      command: played(sandbox.command),
      environment: { ...sessionEnvironment(), ...soundEnvironment() },
      files: sandbox.files,
      close: () => {
        sandbox.close();
      },
      over: () => rm(socket, { force: true }),
    };
  }

  const room = {
    disk: `${ROOM}/${DISK}`,
    sound: `${ROOM}/sound`,
    looks: `${ROOM}/looks`,
    empty: `${ROOM}/empty`,
  };
  const folder = start.folder ?? "";
  const known = inHome(folder, home, hidden);
  const on = known ?? folderOnDisk(folder, true);
  const held = holdFolder(folder);
  const covers = await Promise.all(
    hidden
      // What is in a folder that is covered is with it.
      .filter((it) => !hidden.some((other) => it !== other && isIn(other, it)))
      .map(async (it) => ({ it, empty: await cover(it) })),
  );
  return {
    command: played(
      [
        ["bwrap", "--dev-bind", "/", "/", "--tmpfs", ROOM],
        ["--bind", home, `${room.disk}/Home`],
        // Links in the home folder lead to where they are, not to the disk.
        covers.flatMap(({ it, empty }) => {
          const there = inHome(it, home, []);
          const places = [it, ...(there ? [`${room.disk}/${there}`] : [])];
          return empty.flatMap((covered) => places.flatMap(covered));
        }),
        ["--bind", system, `${room.disk}/${SYSTEM}`, "--bind", settings, `${ROOM}/settings`],
        ["--ro-bind", options.looks, room.looks, "--ro-bind", empty, room.empty],
        known === null ? ["--bind-fd", "3", `${room.disk}/${on}`] : [],
        options.sound ? ["--bind", sound, room.sound] : [],
        // Last: what comes before still makes folders. Beside those on the disk
        // nothing can be saved either.
        ["--remount-ro", ROOM, "--chdir", "/", "--"],
        engine(room, `${on}/${program ?? ""}`),
      ].flat(),
    ),
    environment: {
      ...sessionEnvironment(),
      ...soundEnvironment(),
      ...namedEnvironment("WAYLAND_DISPLAY", "LANG"),
      ...engineFolders(room.disk, `${ROOM}/settings`, ""),
      ...activation,
    },
    files: known === null ? [held] : [],
    close: () => {
      closeSync(held);
    },
    over: () => Promise.resolve(),
  };
}
