// Which programs use a camera. The kernel says when one is opened or closed
// (inotify), never by whom: only then are the programs looked through for it.
// Those of other users are not seen.
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";
import { closeSync, readSync, watch } from "node:fs";
import { readdir, readFile, readlink, stat } from "node:fs/promises";

const symbols = {
  inotify_init1: { args: ["i32"], returns: "i32" },
  inotify_add_watch: { args: ["i32", "buffer", "u32"], returns: "i32" },
} as const;
interface Calls {
  inotify_init1(flags: number): number;
  inotify_add_watch(fd: number, path: Uint8Array, mask: number): number;
}

/** IN_NONBLOCK and IN_CLOEXEC. */
const FLAGS = 0o4000 | 0o2000000;
/** IN_OPEN, IN_CLOSE_WRITE and IN_CLOSE_NOWRITE. */
const OPENED_OR_CLOSED = 0x20 | 0x8 | 0x10;
const LOOK_MS = 1000;

/** What a camera is opened or closed with, said by the kernel. */
export interface OpenWatch {
  add(path: string): void;
  /** Whether anything was opened or closed since it was last asked. */
  heard(): boolean;
  close(): void;
}

function inotify(): OpenWatch {
  const ffi = runtimeFFI as {
    dlopen(path: string, wanted: typeof symbols): { symbols: Calls };
  };
  const calls = ffi.dlopen("libc.so.6", symbols).symbols;
  const fd = calls.inotify_init1(FLAGS);
  if (fd < 0) throw new Error("The kernel gives no watch");
  const bytes = new Uint8Array(4096);
  return {
    add(path) {
      calls.inotify_add_watch(fd, new TextEncoder().encode(`${path}\0`), OPENED_OR_CLOSED);
    },
    heard() {
      let any = false;
      try {
        while (readSync(fd, bytes) > 0) any = true;
      } catch {
        // Nothing more to read (EAGAIN).
      }
      return any;
    },
    close() {
      closeSync(fd);
    },
  };
}

/** Whether `/dev/<name>` gives pictures: by udev, for a graphics card's
 *  decoder is a video device too. */
async function isCamera(name: string, roots: Roots): Promise<boolean> {
  if (!/^video\d+$/.test(name)) return false;
  try {
    const { rdev } = await stat(`${roots.dev}/${name}`);
    const id = `c${String((rdev >> 8) & 0xfff)}:${String(rdev & 0xff)}`;
    const about = await readFile(`${roots.udev}/${id}`, "utf8");
    return /^E:ID_V4L_CAPABILITIES=.*:capture:/m.test(about);
  } catch {
    return false;
  }
}

/** The processes that have one of `files` open. */
export async function usersOf(files: ReadonlySet<string>, proc: string): Promise<number[]> {
  const pids = (await readdir(proc)).filter((name) => /^\d+$/.test(name));
  const users = await Promise.all(
    pids.map(async (pid) => {
      const folder = `${proc}/${pid}/fd`;
      const open = await readdir(folder).catch(() => []);
      const links = await Promise.all(
        open.map((fd) => readlink(`${folder}/${fd}`).catch(() => "")),
      );
      return links.some((link) => files.has(link)) ? [Number(pid)] : [];
    }),
  );
  return users.flat();
}

/** What the user calls the program of process `pid`: `known`'s word for it or
 *  for the one that started it (a browser gives its pictures to a helper),
 *  else the name it runs under. */
export async function processLabel(
  pid: number,
  known: (pid: number) => string | null,
  proc = "/proc",
): Promise<string> {
  const read = async (of: number) => {
    const status = await readFile(`${proc}/${String(of)}/status`, "utf8").catch(() => "");
    return {
      name: /^Name:\s+(.*)$/m.exec(status)?.[1] ?? "",
      parent: Number(/^PPid:\s+(\d+)$/m.exec(status)?.[1] ?? 0),
    };
  };
  const { name, parent } = await read(pid);
  let label = known(pid);
  for (let up = parent; label === null && up > 1; up = (await read(up)).parent) label = known(up);
  return label ?? (name || "A program");
}

interface Roots {
  readonly dev: string;
  readonly udev: string;
  readonly proc: string;
}

/** Tells `changed` which processes use a camera, each time that may have
 *  changed. */
export function followCameraUse(
  changed: (pids: readonly number[]) => void,
  options: { readonly opens?: () => OpenWatch; readonly roots?: Roots } = {},
): () => void {
  const roots = options.roots ?? { dev: "/dev", udev: "/run/udev/data", proc: "/proc" };
  const opens = (options.opens ?? inotify)();
  const cameras = new Set<string>();
  const ended = new AbortController();
  const isOver = () => ended.signal.aborted;
  let looking = false;
  let stale = false;
  const look = async () => {
    stale = true;
    if (looking) return;
    looking = true;
    while (stale && !isOver()) {
      stale = false;
      const users = cameras.size ? await usersOf(cameras, roots.proc) : [];
      if (!isOver()) changed(users);
    }
    looking = false;
  };
  const plugged = async () => {
    for (const name of await readdir(roots.dev)) {
      const path = `${roots.dev}/${name}`;
      if (cameras.has(path) || !(await isCamera(name, roots))) continue;
      if (isOver()) return;
      cameras.add(path);
      opens.add(path);
      void look();
    }
  };
  let settling: ReturnType<typeof setTimeout> | undefined;
  const devices = watch(roots.dev, (_, name) => {
    if (!name?.startsWith("video")) return;
    // One that comes back under the same name is watched anew.
    cameras.delete(`${roots.dev}/${name}`);
    clearTimeout(settling);
    // udev says what it is a moment after it is there.
    settling = setTimeout(() => void plugged(), LOOK_MS);
  });
  void plugged();
  const timer = setInterval(() => {
    if (cameras.size && opens.heard()) void look();
  }, LOOK_MS);
  timer.unref();
  return () => {
    ended.abort();
    clearTimeout(settling);
    clearInterval(timer);
    devices.close();
    opens.close();
  };
}
