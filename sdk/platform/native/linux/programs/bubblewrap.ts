// The sandbox a program is run in: bubblewrap, as Flatpak's is. What is not
// named in `SandboxOptions` is not there for the program: no file of the
// user's, no other program, no D-Bus, no X11.
//
// Sound it does not offer, since it cannot be given alone: the sound server's
// socket also records the microphone, shows the streams of other programs and
// of the screen, and loads modules (heard.ts has another way).
//
// The network (`network`) is the computer's own, and with it come the ports the
// computer answers on for itself (127.0.0.1) and the abstract sockets of the
// session's services. From those `yore-apart` keeps it. Where that does not work (a
// kernel that cannot, or a bubblewrap that is the administrator's when it runs) the
// program has no network at all. That is tried before each start.
//
// It holds against a program that was made to get out of it, as far as the
// kernel and the graphics driver, which the program reaches, have no fault.
import { spawnSync } from "node:child_process";
import { closeSync, lstatSync, readlinkSync, statSync, writeSync } from "node:fs";
import type { ApartSocket } from "../wayland/apart-socket.ts";
import { openPipe } from "./libc.ts";
import { systemCallFilter, type Machine } from "./system-calls.ts";

/** A file or folder of the computer's, and where the program finds it. */
export interface SandboxFolder {
  /** Its path, or the open file or folder itself, which is closed with the
   *  sandbox: by a path the program finds what is there when it starts, and in
   *  a folder that another program writes to that may be a link by then. */
  readonly from: string | number;
  readonly to: string;
  /** The program may change it. */
  readonly writable?: boolean;
}

/** A folder made of one that stays as it is and what was changed in it. */
export interface SandboxLayers {
  readonly base: string;
  /** Holds the changes; the kernel needs `work`, empty and beside it. */
  readonly changes: string;
  readonly work: string;
  readonly to: string;
}

export interface SandboxCover {
  readonly at: string;
  readonly isFolder: boolean;
}

/** The arguments that put nothing in the place of what is there, for good: what
 *  was saved in an empty folder there would be gone with the sandbox. */
const covered = ({ at, isFolder }: SandboxCover): string[] =>
  isFolder ? ["--tmpfs", at, "--remount-ro", at] : ["--ro-bind", "/dev/null", at];

export interface SandboxOptions {
  /** Where the program starts, as it sees it. */
  readonly folder: string;
  readonly folders: readonly SandboxFolder[];
  readonly layers?: readonly SandboxLayers[];
  /** What is in one of the folders and not for the program, by the paths it
   *  would find it at: there is nothing there, and nothing can be saved there. */
  readonly covers?: readonly SandboxCover[];
  /** Short files made for it, by the path it finds them at. */
  readonly texts?: Readonly<Record<string, string>>;
  /** All it knows of the environment, but for where its own folders are. */
  readonly environment: Readonly<Record<string, string>>;
  /** Its windows. None: it shows none. */
  readonly wayland?: ApartSocket;
  /** It may read the game controllers. Keyboards and mice stay the desktop's:
   *  the user's programs may not open them. */
  readonly controllers?: boolean;
  /** It has the computer's network, where it can be kept from the session's
   *  services (above). `apart`: where `yore-apart` is. */
  readonly network?: { readonly apart: string };
  /** Its processes may look into each other: Wine's have to. */
  readonly traces?: boolean;
}

/** A command that runs in a sandbox. */
export interface Sandbox {
  readonly command: readonly string[];
  /** Open files the command expects as 3, 4, … */
  readonly files: readonly number[];
  /** Closes them here: once it was started, or if it is not. */
  close(): void;
}

const HOME = "/home/user";
const RUNTIME = "/run/user/yore";
const WAYLAND = "wayland-0";

/** What of the system's settings a program looks at to draw and to run. */
const SETTINGS = [
  "fonts",
  "ld.so.cache",
  "ld.so.conf",
  "ld.so.conf.d",
  "localtime",
  "locale.conf",
  "glvnd",
  "vulkan",
  "drirc",
  "egl",
  "alternatives",
];
/** And to find other computers by their names. */
const NETWORK_SETTINGS = ["resolv.conf", "hosts", "nsswitch.conf", "host.conf", "gai.conf"];
/** The graphics card, and the kernel's help for Wine. */
const DEVICES = [
  "dri",
  "nvidia0",
  "nvidiactl",
  "nvidia-modeset",
  "nvidia-uvm",
  "nvidia-uvm-tools",
  "mali0",
  "ntsync",
];

/** What the system knows of its devices: which of them are controllers. */
const UDEV = "/run/udev/data";

/** Folders that are in `/usr` on some systems, and not on others. */
function systemFolder(path: string): string[] {
  try {
    const found = lstatSync(path);
    if (found.isSymbolicLink()) return ["--symlink", readlinkSync(path), path];
    return found.isDirectory() ? ["--ro-bind", path, path] : [];
  } catch {
    return [];
  }
}

/** Whether bubblewrap is the system administrator's when it runs, as on systems
 *  that let nobody else make a sandbox. `yore-apart` would take that from it. */
function isSetuid(): boolean {
  try {
    return (statSync("/usr/bin/bwrap").mode & 0o4000) !== 0;
  } catch {
    return false;
  }
}

/** Whether a program with the computer's network can be kept from the abstract
 *  sockets of others: `yore-apart` tries it, on a socket of its own. */
function canKeepApart(apart: string): boolean {
  if (!isSetuid() && spawnSync(apart, ["--check"], { stdio: "ignore" }).status === 0) return true;
  console.warn("[sandbox] no network: a program could not be kept from the session's services");
  return false;
}

/** Hands `bytes` to the program that is started next, through an open file. */
function handed(bytes: Uint8Array): number {
  const PIPE_HOLDS = 65536;
  if (bytes.length > PIPE_HOLDS) throw new Error("too long to hand to a sandbox");
  const { read, write } = openPipe();
  try {
    writeSync(write, bytes);
  } finally {
    closeSync(write);
  }
  return read;
}

/** `command` in a sandbox. */
export function openSandbox(
  options: SandboxOptions,
  command: readonly string[],
  machine = process.arch as Machine,
): Sandbox {
  const FIRST = 3;
  const files: number[] = [];
  const close = () => {
    for (const file of files.splice(0)) closeSync(file);
  };
  /** The number the program has it under. */
  const give = (file: number) => String(FIRST + files.push(file) - 1);
  const { wayland, traces = false } = options;
  const network = options.network && canKeepApart(options.network.apart) ? options.network : null;
  const environment: Record<string, string> = {
    HOME,
    USER: "user",
    LOGNAME: "user",
    PATH: "/usr/local/bin:/usr/bin",
    XDG_RUNTIME_DIR: RUNTIME,
    ...(wayland ? { WAYLAND_DISPLAY: WAYLAND } : {}),
    ...options.environment,
  };
  try {
    // Given first: from here on it is closed with the others.
    const hold = wayland && give(wayland.hold);
    const folders = options.folders.map(({ from, to, writable }) => {
      const bind = writable ? "--bind" : "--ro-bind";
      return typeof from === "number" ? [`${bind}-fd`, give(from), to] : [bind, from, to];
    });
    const filter = give(handed(systemCallFilter(machine, { traces })));
    const args = [
      "--unshare-user",
      "--disable-userns",
      "--unshare-pid",
      "--unshare-ipc",
      ...(network ? [] : ["--unshare-net"]),
      "--unshare-uts",
      "--hostname",
      "computer",
      "--unshare-cgroup-try",
      "--new-session",
      "--ro-bind",
      "/usr",
      "/usr",
      ...["/bin", "/sbin", "/lib", "/lib64"].flatMap(systemFolder),
      ...[...SETTINGS, ...(network ? NETWORK_SETTINGS : [])].flatMap((name) => [
        "--ro-bind-try",
        `/etc/${name}`,
        `/etc/${name}`,
      ]),
      "--ro-bind-try",
      "/var/cache/fontconfig",
      "/var/cache/fontconfig",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--tmpfs",
      "/dev/shm",
      "--perms",
      "1777",
      "--tmpfs",
      "/tmp",
      ...DEVICES.flatMap((name) => ["--dev-bind-try", `/dev/${name}`, `/dev/${name}`]),
      // The driver finds the card in these.
      ...["/sys/dev", "/sys/devices", "/sys/class", "/sys/bus"].flatMap((path) => [
        "--ro-bind-try",
        path,
        path,
      ]),
      "--perms",
      "0700",
      "--tmpfs",
      HOME,
      "--perms",
      "0700",
      "--tmpfs",
      RUNTIME,
    ];
    for (const { base, changes, work, to } of options.layers ?? [])
      args.push("--overlay-src", base, "--overlay", changes, work, to);
    if (options.controllers)
      args.push("--dev-bind-try", "/dev/input", "/dev/input", "--ro-bind-try", UDEV, UDEV);
    for (const each of folders) args.push(...each);
    for (const each of options.covers ?? []) args.push(...covered(each));
    for (const [path, text] of Object.entries(options.texts ?? {}))
      args.push("--ro-bind-data", give(handed(new TextEncoder().encode(text))), path);
    if (wayland) args.push("--ro-bind", wayland.path, `${RUNTIME}/${WAYLAND}`);
    args.push("--clearenv");
    for (const [name, value] of Object.entries(environment)) args.push("--setenv", name, value);
    // Last: what comes before still makes folders.
    args.push("--remount-ro", "/", "--chdir", options.folder, "--seccomp", filter);
    // The socket answers for as long as this is held.
    if (hold) args.push("--sync-fd", hold);
    const start = network ? [network.apart, "bwrap"] : ["bwrap"];
    return { command: [...start, ...args, "--", ...command], files, close };
  } catch (error) {
    close();
    throw error;
  }
}

/** `command` in a sandbox with nothing in it but the computer's programs: for a
 *  process that works out an answer from what it is told, and has no use for a
 *  file, a device, the network or another process. It ends with this one. */
export function openBareSandbox(
  command: readonly string[],
  machine = process.arch as Machine,
): Sandbox {
  const files = [handed(systemCallFilter(machine))];
  const args = [
    ["--unshare-user", "--disable-userns", "--unshare-pid", "--unshare-ipc", "--unshare-net"],
    ["--unshare-uts", "--unshare-cgroup-try", "--new-session", "--die-with-parent"],
    ["--ro-bind", "/usr", "/usr"],
    ["/bin", "/sbin", "/lib", "/lib64"].flatMap(systemFolder),
    ["--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache"],
    ["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"],
    ["--clearenv", "--setenv", "HOME", "/tmp", "--setenv", "PATH", "/usr/bin"],
    ["--remount-ro", "/", "--chdir", "/", "--seccomp", "3"],
  ].flat();
  return {
    command: ["bwrap", ...args, "--", ...command],
    files,
    close() {
      for (const file of files.splice(0)) closeSync(file);
    },
  };
}
