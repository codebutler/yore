// One Mac as a program of the computer's: what the engine is given to see,
// and the command that starts it. What it may have was decided before
// (apps/executor/may-start.ts).
//
// Its disk is one folder and all it sees of the files; both kinds run in a
// sandbox. "own": the disk holds the program's folder and a System Folder, and
// there is no network. "files": it holds a home folder besides, the Mac's own
// with the user's folders for documents in it (shelf/home.ts), and it has the
// network and the clipboard.
import { mkdirSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { emptyApplication } from "../../../../apps/executor/empty-application.ts";
import type { MacStart } from "../../../../apps/executor/may-start.ts";
import {
  openSandbox,
  type SandboxCover,
  type SandboxFolder,
} from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import { sessionEnvironment } from "../../../../sdk/platform/native/linux/programs/guest-program.ts";
import {
  heard,
  soundEnvironment,
  type PipedSound,
} from "../../../../sdk/platform/native/linux/programs/heard.ts";
import { makeNamedPipe } from "../../../../sdk/platform/native/linux/programs/libc.ts";
import { openApartSocket } from "../../../../sdk/platform/native/linux/wayland/apart-socket.ts";
import { ASIDE_PREFIX } from "../../../../sdk/system/files/internal/set-aside.ts";
import { doubleName } from "../../../../sdk/system/files/classic-mac.ts";
import { isIn } from "../shelf/folders.ts";
import { holdFolder } from "../shelf/held.ts";
import { homeInSandbox, inGiven, type GivenFolder } from "../shelf/home.ts";
import { keptList, type MacPlace } from "./kept.ts";

const ENGINE = "/usr/lib/yore/executor/executor";
/** The disk's name, as every Mac came with. */
const DISK = "Macintosh HD";
const SYSTEM = "System Folder";
const HOME = "Home";
/** The names a disk may not give a program's folder. */
const TAKEN = new Set([SYSTEM, HOME]);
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
  /** Where the app keeps what is its own. */
  readonly data: string;
  /** `documentFolders`. */
  readonly documents: readonly GivenFolder[];
  /** The looks the engine can wear, as files for a System Folder. */
  readonly looks: string;
  /** Where `yore-apart` is. */
  readonly apart: string;
  readonly runtime: string;
  /** Another number for each start. */
  readonly mark: string;
  readonly token: string;
}

export interface MacCommand {
  readonly command: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly files: readonly number[];
  /** The folders it may write to that are not only the engine's. */
  readonly places: readonly MacPlace[];
  /** Once it was started, or if it is not. */
  close(): void;
  /** Once it has ended. */
  over(): Promise<void>;
}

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
  const { start, id, name, at, disk, home, hidden, documents, data, runtime, mark, token } =
    options;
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

  const room = {
    disk: `/${DISK}`,
    sound: "/run/user/yore/sound",
    looks: "/looks",
    empty: "/empty",
  };
  const withFiles = start.access === "files";
  const folders: SandboxFolder[] = [{ from: options.looks, to: room.looks }];
  const covers: SandboxCover[] = [];
  const places: MacPlace[] = [
    { inside: `${room.disk}/${SYSTEM}`, path: browser ? join(disk, SYSTEM) : system, own: true },
  ];
  if (withFiles) {
    const given = await homeInSandbox(join(at, HOME), `${room.disk}/${HOME}`, home, documents);
    folders.push(...given.folders);
    covers.push(...given.covers);
    const inside = `${room.disk}/${HOME}`;
    places.push(
      { inside, path: join(at, HOME) },
      ...documents.map(({ path }) => ({ inside: inside + path.slice(home.length), path })),
      ...given.covers.map((cover) => ({ inside: cover.at, path: null })),
    );
  }
  let program: string | null = null;
  if (start.path === null || start.folder === null) {
    folders.push({ from: disk, to: room.disk, writable: true });
    places.push({ inside: room.disk, path: disk });
  } else {
    const { folder } = start;
    // The neighbors' are there, where others write while it runs.
    if (isIn(runtime, folder))
      throw new Error("Programs can’t run from this folder. Copy it to a folder of your own.");
    const known = withFiles ? inGiven(folder, home, documents) : null;
    const isKept = hidden.some((it) => isIn(it, folder));
    const place = known === null ? folderOnDisk(folder, isKept) : `${HOME}/${known}`;
    program = `${place}/${basename(start.path)}`;
    if (known === null) {
      const to = `${room.disk}/${place}`;
      // Another program may write where this folder is.
      folders.push({ from: holdFolder(folder, data), to, writable: true });
      places.push({ inside: to, path: folder });
    }
    folders.push(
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
  const wayland = openApartSocket(isAbsolute(display) ? display : join(runtime, display), socket, {
    app: id,
    instance: mark,
    told: withFiles,
    mac: true,
  });
  const sandbox = openSandbox(
    {
      folder: "/",
      folders,
      covers,
      environment: {
        // An image is never asked about: only the Browser's Mac has them.
        ...engineFolders(room.disk, "/settings", browser ? `${room.disk}/Disks` : ""),
        ...(token ? { XDG_ACTIVATION_TOKEN: token } : {}),
      },
      wayland,
      // A Mac program has the engine's own MacTCP, and that opens connections
      // by an address and a port, and nothing else.
      ...(withFiles ? { network: { apart: options.apart } } : {}),
    },
    [
      "bash",
      "-c",
      FURNISH,
      "furnish",
      `${room.disk}/${SYSTEM}`,
      room.looks,
      browser ? "" : room.empty,
      ENGINE,
      ...options.args,
      "--nodrivesearch",
      `--keep-list=/settings/${keptList(mark)}`,
      `--keep-prefix=${ASIDE_PREFIX}`,
      `--name=${name}`,
      `--app-id=${id}`,
      ...(options.sound ? ["--sound-output", room.sound] : ["--nosound"]),
      ...(program === null ? [] : [`${room.disk}/${program}`]),
    ],
  );
  return {
    command: options.sound ? heard(sound, name, sandbox.command, MAC_SOUND) : [...sandbox.command],
    environment: { ...sessionEnvironment(), ...soundEnvironment() },
    files: sandbox.files,
    places,
    close: () => {
      sandbox.close();
    },
    over: () => rm(socket, { force: true }),
  };
}
