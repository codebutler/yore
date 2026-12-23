// One Mac as a program of the computer's: what the engine is given to see,
// and the command that starts it. What it may have was decided before
// (apps/executor/may-start.ts).
//
// Its disk is one folder and all it sees of the files. "own": a sandbox whose
// disk holds the program's folder and a System Folder, and with no network.
// "files": the disk holds the home folder besides, as it is but for what Yore
// keeps there; the rest of the computer the engine reaches as any program of
// the user's does, and gives the Mac none of it.
import { mkdirSync } from "node:fs";
import { copyFile, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { emptyApplication } from "../../../../apps/executor/empty-application.ts";
import type { MacStart } from "../../../../apps/executor/may-start.ts";
import {
  openSandbox,
  type SandboxFolder,
} from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import { sessionEnvironment } from "../../../../sdk/platform/native/linux/programs/guest-program.ts";
import { makeNamedPipe } from "../../../../sdk/platform/native/linux/programs/libc.ts";
import { childEnvironment } from "../../../../sdk/platform/native/linux/pty.ts";
import { openApartSocket } from "../../../../sdk/platform/native/linux/wayland/apart-socket.ts";
import { doubleName } from "../../../../sdk/system/files/classic-mac.ts";

const ENGINE = "/usr/lib/yore/executor/executor";
/** The disk's name, as every Mac came with. */
const DISK = "Macintosh HD";
const SYSTEM = "System Folder";
/** Where one with the user's files has its disk: a folder every system has,
 *  empty as a rule, and for this program alone something else. */
const ROOM = "/mnt";
/** The names a disk may not give a program's folder. */
const TAKEN = new Set([SYSTEM, "Home"]);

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
  /** What no program sees of the user's files. */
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

const isThere = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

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
  const within = (it: string, folder: string) => it === folder || it.startsWith(`${folder}/`);
  if (!within(path, home) || hidden.some((folder) => within(path, folder))) return null;
  return `Home${path.slice(home.length)}`;
}

/** Runs `command` and plays what comes out of the pipe `sound` while it does. */
export function heard(sound: string, name: string, command: readonly string[]): string[] {
  const script = [
    "sound=$1 name=$2; shift 2",
    // Open at both ends, it waits for nobody.
    'exec {pipe}<>"$sound"',
    "pacat --raw --format=u8 --rate=22255 --channels=1 --latency-msec=60 \\",
    '  --client-name="$name" --stream-name="$name" "$sound" >/dev/null 2>&1 &',
    "player=$!",
    '"$@" {pipe}>&-',
    "ended=$?",
    'kill "$player" 2>/dev/null',
    'exit "$ended"',
  ].join("\n");
  return ["bash", "-c", script, "executor", sound, name, ...command];
}

/** Makes the System Folder what this Mac starts with. */
async function furnish(system: string, options: MacOptions): Promise<void> {
  await mkdir(system, { recursive: true });
  if (options.start.path !== null) {
    // The engine starts the "Browser" of its System Folder when a program ends,
    // and itself ends with that. This one ends at once.
    await writeFile(join(system, "Browser"), "");
    await writeFile(join(system, doubleName("Browser")), emptyApplication());
  }
  for (const look of ["mac.rsrc", "windows.rsrc"]) {
    if (await isThere(join(system, look))) continue;
    await copyFile(join(options.looks, look), join(system, look));
    await copyFile(join(options.looks, `${look}.ad`), join(system, doubleName(look)));
  }
}

export async function macCommand(options: MacOptions): Promise<MacCommand> {
  const { start, id, name, at, disk, home, hidden, runtime, mark, token } = options;
  const browser = start.path === null || start.folder === null;
  // The Browser's is on the Mac disk, as on a Mac.
  const system = join(browser ? disk : at, SYSTEM);
  const settings = join(at, "settings");
  const sound = join(at, "sound");
  await furnish(system, options);
  await mkdir(settings, { recursive: true });
  await rm(sound, { force: true });
  if (options.sound) makeNamedPipe(sound);

  const engine = (at: { disk: string; sound: string }, program: string | null) => [
    ENGINE,
    ...options.args,
    ...["--nodrivesearch", `--name=${name}`, `--app-id=${id}`],
    ...(options.sound ? ["--sound-output", at.sound] : ["--nosound"]),
    ...(program === null ? [] : [`${at.disk}/${program}`]),
  ];
  const played = (command: readonly string[]) =>
    options.sound ? heard(sound, name, command) : [...command];
  const program = browser ? null : basename(start.path);
  const activation: Record<string, string> = token ? { XDG_ACTIVATION_TOKEN: token } : {};

  if (start.access === "own") {
    const room = { disk: `/${DISK}`, sound: "/run/user/yore/sound" };
    const folders: SandboxFolder[] = [];
    let on: string | null = null;
    if (browser) folders.push({ from: disk, to: room.disk, writable: true });
    else {
      const folder = folderOnDisk(
        start.folder,
        hidden.some((it) => start.folder?.startsWith(`${it}/`)),
      );
      on = `${folder}/${program ?? ""}`;
      folders.push(
        { from: start.folder, to: `${room.disk}/${folder}`, writable: true },
        { from: system, to: `${room.disk}/${SYSTEM}`, writable: true },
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
      environment: sessionEnvironment(),
      files: sandbox.files,
      close: () => {
        sandbox.close();
      },
      over: () => rm(socket, { force: true }),
    };
  }

  const room = { disk: `${ROOM}/${DISK}`, sound: `${ROOM}/sound` };
  const folder = start.folder ?? "";
  const known = inHome(folder, home, hidden);
  const on = known ?? folderOnDisk(folder, true);
  const covers = (await Promise.all(hidden.map(async (it) => ((await isThere(it)) ? [it] : []))))
    .flat()
    // A folder in one that is covered is with it.
    .filter((it, _, all) => !all.some((other) => it !== other && it.startsWith(`${other}/`)));
  return {
    command: played([
      ...["bwrap", "--dev-bind", "/", "/", "--tmpfs", ROOM],
      ...["--bind", home, `${room.disk}/Home`],
      // Links in the home folder lead to where they are, not to the disk.
      ...covers.flatMap((it) => {
        const there = inHome(it, home, []);
        return ["--tmpfs", it, ...(there ? ["--tmpfs", `${room.disk}/${there}`] : [])];
      }),
      ...["--bind", system, `${room.disk}/${SYSTEM}`, "--bind", settings, `${ROOM}/settings`],
      ...(known === null ? ["--bind", folder, `${room.disk}/${on}`] : []),
      ...(options.sound ? ["--bind", sound, room.sound] : []),
      ...["--chdir", "/", "--"],
      ...engine(room, `${on}/${program ?? ""}`),
    ]),
    environment: childEnvironment(process.env, {
      ...engineFolders(room.disk, `${ROOM}/settings`, ""),
      ...activation,
    }),
    files: [],
    close: () => {},
    over: () => Promise.resolve(),
  };
}
