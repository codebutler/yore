// Which programs use a camera. The kernel says when one is opened or closed
// (inotify), never by whom: only then are the programs looked through for it.
// One that is not found there (another user's, one that hides, one that was
// quick) is still said to be one.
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
const IN_OPEN = 0x20;
/** IN_CLOSE_WRITE and IN_CLOSE_NOWRITE. */
const IN_CLOSE = 0x8 | 0x10;
/** Too much happened to say it all. */
const IN_Q_OVERFLOW = 0x4000;
/** `struct inotify_event` without its name. */
const EVENT_BYTES = 16;
const LOOK_MS = 1000;
/** How long a use is shown at least: a single picture takes no time. */
const SHOWN_MS = 5000;

/** What was done to a camera, by its path. "lost": to any, any number of
 *  times. */
export type OpenEvent =
  | { readonly kind: "opened" | "closed"; readonly path: string }
  | { readonly kind: "lost" };

/** What a camera is opened or closed with, said by the kernel. */
export interface OpenWatch {
  add(path: string): void;
  /** What happened since it was last asked. */
  heard(): readonly OpenEvent[];
  close(): void;
}

/** The events in what an inotify file gives; `paths` is by its numbers. */
export function parseEvents(
  bytes: Uint8Array,
  paths: ReadonlyMap<number, string>,
): readonly OpenEvent[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const events: OpenEvent[] = [];
  for (let at = 0; at + EVENT_BYTES <= bytes.length; ) {
    const mask = view.getUint32(at + 4, true);
    const path = paths.get(view.getInt32(at, true));
    if (mask & IN_Q_OVERFLOW) events.push({ kind: "lost" });
    else if (path !== undefined && mask & IN_OPEN) events.push({ kind: "opened", path });
    else if (path !== undefined && mask & IN_CLOSE) events.push({ kind: "closed", path });
    at += EVENT_BYTES + view.getUint32(at + 12, true);
  }
  return events;
}

function inotify(): OpenWatch {
  const ffi = runtimeFFI as {
    dlopen(path: string, wanted: typeof symbols): { symbols: Calls };
  };
  const calls = ffi.dlopen("libc.so.6", symbols).symbols;
  const fd = calls.inotify_init1(FLAGS);
  if (fd < 0) throw new Error("The kernel gives no watch");
  const bytes = new Uint8Array(4096);
  const paths = new Map<number, string>();
  return {
    add(path) {
      const name = new TextEncoder().encode(`${path}\0`);
      const number = calls.inotify_add_watch(fd, name, IN_OPEN | IN_CLOSE);
      // One that is plugged in again has a new number: the old one is gone.
      for (const [old, of] of paths) if (of === path) paths.delete(old);
      if (number >= 0) paths.set(number, path);
    },
    heard() {
      const events: OpenEvent[] = [];
      try {
        for (;;) {
          const read = readSync(fd, bytes);
          if (read <= 0) break;
          events.push(...parseEvents(bytes.subarray(0, read), paths));
        }
      } catch {
        // Nothing more to read (EAGAIN).
      }
      return events;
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

/** Each time a process has one of `files` open, of those that may be seen. */
export async function usersOf(
  files: ReadonlySet<string>,
  proc: string,
): Promise<readonly { readonly pid: number; readonly file: string }[]> {
  const pids = (await readdir(proc)).filter((name) => /^\d+$/.test(name));
  const users = await Promise.all(
    pids.map(async (pid) => {
      const folder = `${proc}/${pid}/fd`;
      const open = await readdir(folder).catch(() => []);
      const links = await Promise.all(
        open.map((fd) => readlink(`${folder}/${fd}`).catch(() => "")),
      );
      return links.filter((link) => files.has(link)).map((file) => ({ pid: Number(pid), file }));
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
  return label ?? (name || UNNAMED);
}

const UNNAMED = "A program";

interface Roots {
  readonly dev: string;
  readonly udev: string;
  readonly proc: string;
}

/** Tells `changed` which programs use a camera, by name, each time that may
 *  have changed. `known` names a process, if the caller can. */
export function followCameraUse(
  changed: (programs: readonly string[]) => void,
  known: (pid: number) => string | null,
  options: {
    readonly opens?: () => OpenWatch;
    readonly roots?: Roots;
    readonly lookMs?: number;
    readonly shownMs?: number;
  } = {},
): () => void {
  const { lookMs = LOOK_MS, shownMs = SHOWN_MS } = options;
  const roots = options.roots ?? { dev: "/dev", udev: "/run/udev/data", proc: "/proc" };
  const opens = (options.opens ?? inotify)();
  const cameras = new Set<string>();
  const ended = new AbortController();
  const isOver = () => ended.signal.aborted;
  /** How often it was asked to look. */
  let asked = 0;
  /** How often each camera is open, as far as the kernel said: one that was
   *  open before it was asked is not counted. */
  const open = new Map<string, number>();
  /** Until when what was just opened is shown, and who was found with it. */
  let shownUntil = 0;
  let shown = new Set<string>();
  const take = (): boolean => {
    const events = opens.heard();
    for (const event of events) {
      if (event.kind === "lost") {
        open.clear();
        continue;
      }
      const count = open.get(event.path) ?? 0;
      open.set(event.path, Math.max(0, count + (event.kind === "opened" ? 1 : -1)));
      if (event.kind === "opened") shownUntil = Date.now() + shownMs;
    }
    return events.length > 0;
  };
  const names = async (): Promise<readonly string[]> => {
    const users = await usersOf(cameras, roots.proc).catch(() => []);
    // One opened while it was looked is not hidden: look again.
    if (take()) asked++;
    const found = await Promise.all(
      [...new Set(users.map(({ pid }) => pid))].map((pid) => processLabel(pid, known, roots.proc)),
    );
    const isHidden = [...open].some(
      ([path, count]) => count > users.filter(({ file }) => file === path).length,
    );
    const now = new Set(found);
    if (Date.now() < shownUntil) {
      for (const name of now) shown.add(name);
      for (const name of shown) now.add(name);
      if (!now.size) now.add(UNNAMED);
    } else shown = new Set();
    if (isHidden) now.add(UNNAMED);
    return [...now];
  };
  let looking = false;
  const look = async () => {
    asked++;
    if (looking) return;
    looking = true;
    for (let tries = 1, seen = 0; seen !== asked && !isOver(); tries++) {
      seen = asked;
      const now = await names();
      if (isOver()) break;
      // Out of date already; but whoever never stops is still shown.
      if (seen === asked || tries % 3 === 0) changed(now);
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
    open.delete(`${roots.dev}/${name}`);
    void look();
    clearTimeout(settling);
    // udev says what it is a moment after it is there.
    settling = setTimeout(() => void plugged(), lookMs);
  });
  void plugged();
  const timer = setInterval(() => {
    const isOverdue = shownUntil > 0 && Date.now() >= shownUntil;
    if (isOverdue) shownUntil = 0;
    if (take() || isOverdue) void look();
  }, lookMs);
  timer.unref();
  return () => {
    ended.abort();
    clearTimeout(settling);
    clearInterval(timer);
    devices.close();
    opens.close();
  };
}
