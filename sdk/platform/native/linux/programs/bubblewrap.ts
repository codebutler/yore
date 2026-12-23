// The sandbox a program is run in: bubblewrap, as Flatpak's is. What is not
// named in `SandboxOptions` is not there for the program: no file of the
// user's, no other program, no D-Bus, no X11.
//
// It holds against a program that was made to get out of it, as far as the
// kernel and the graphics driver, which the program reaches, have no fault.
import { closeSync, lstatSync, readlinkSync, writeSync } from "node:fs";
import type { ApartSocket } from "../wayland/apart-socket.ts";
import { openPipe } from "./libc.ts";
import { systemCallFilter, type Machine } from "./system-calls.ts";

/** A file or folder of the computer's, and where the program finds it. */
export interface SandboxFolder {
  readonly from: string;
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

export interface SandboxOptions {
  /** Where the program starts, as it sees it. */
  readonly folder: string;
  readonly folders: readonly SandboxFolder[];
  readonly layers?: readonly SandboxLayers[];
  /** Short files made for it, by the path it finds them at. */
  readonly texts?: Readonly<Record<string, string>>;
  /** All it knows of the environment, but for where its own folders are. */
  readonly environment: Readonly<Record<string, string>>;
  /** Its windows. None: it shows none. */
  readonly wayland?: ApartSocket;
  /** The Internet, and with it every service this computer has for itself. */
  readonly network?: boolean;
  /** The sound server's sockets, by which it can also listen to a microphone. */
  readonly sound?: { readonly runtime: string };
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
  ...["fonts", "ld.so.cache", "ld.so.conf", "ld.so.conf.d", "localtime", "locale.conf"],
  ...["glvnd", "vulkan", "drirc", "egl", "alternatives"],
];
/** And to reach the network. */
const NETWORK = [
  ...["resolv.conf", "hosts", "nsswitch.conf", "host.conf", "gai.conf", "services", "protocols"],
  ...["ssl", "ca-certificates", "pki"],
];
/** The graphics card, and the kernel's help for Wine. */
const DEVICES = [
  ...["dri", "nvidia0", "nvidiactl", "nvidia-modeset", "nvidia-uvm", "nvidia-uvm-tools"],
  ...["mali0", "ntsync"],
];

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
  const { wayland, sound, network = false, traces = false } = options;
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
    const filter = give(handed(systemCallFilter(machine, { traces })));
    const args = [
      ...["--unshare-user", "--disable-userns", "--unshare-pid", "--unshare-ipc"],
      ...["--unshare-uts", "--hostname", "computer", "--unshare-cgroup-try", "--new-session"],
      ...(network ? [] : ["--unshare-net"]),
      ...["--ro-bind", "/usr", "/usr"],
      ...["/bin", "/sbin", "/lib", "/lib64"].flatMap(systemFolder),
      ...[...SETTINGS, ...(network ? NETWORK : [])].flatMap((name) => [
        "--ro-bind-try",
        `/etc/${name}`,
        `/etc/${name}`,
      ]),
      ...["--ro-bind-try", "/var/cache/fontconfig", "/var/cache/fontconfig"],
      ...["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/dev/shm"],
      ...["--perms", "1777", "--tmpfs", "/tmp"],
      ...DEVICES.flatMap((name) => ["--dev-bind-try", `/dev/${name}`, `/dev/${name}`]),
      // The driver finds the card in these.
      ...["/sys/dev", "/sys/devices", "/sys/class", "/sys/bus"].flatMap((path) => [
        "--ro-bind-try",
        path,
        path,
      ]),
      ...["--perms", "0700", "--tmpfs", HOME, "--perms", "0700", "--tmpfs", RUNTIME],
    ];
    for (const { base, changes, work, to } of options.layers ?? [])
      args.push("--overlay-src", base, "--overlay", changes, work, to);
    for (const { from, to, writable } of options.folders)
      args.push(writable ? "--bind" : "--ro-bind", from, to);
    for (const [path, text] of Object.entries(options.texts ?? {}))
      args.push("--ro-bind-data", give(handed(new TextEncoder().encode(text))), path);
    if (wayland) args.push("--ro-bind", wayland.path, `${RUNTIME}/${WAYLAND}`);
    if (sound)
      for (const name of ["pipewire-0", "pulse"])
        args.push("--ro-bind-try", `${sound.runtime}/${name}`, `${RUNTIME}/${name}`);
    args.push("--clearenv");
    for (const [name, value] of Object.entries(environment)) args.push("--setenv", name, value);
    // Last: what comes before still makes folders.
    args.push("--remount-ro", "/", "--chdir", options.folder, "--seccomp", filter);
    // The socket answers for as long as this is held.
    if (hold) args.push("--sync-fd", hold);
    return { command: ["bwrap", ...args, "--", ...command], files, close };
  } catch (error) {
    close();
    throw error;
  }
}
