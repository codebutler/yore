// Which programs use a camera. The kernel says when one is opened or closed
// (inotify), never by whom: only then are the programs looked through for it.
// Whether one was missed there (another user's, one that hides) is said by the
// driver, whose module is held once for each opening. Where that is not to be
// read, by the openings that had no closing: in doubt, somebody watches.
//
// Most programs read a camera from PipeWire, which has it open for them:
// PipeWire says who they are (camera-graph.ts), and is asked for as long as it
// has one, for no opening tells of a second reader. One that is open for nobody
// PipeWire names is in use all the same, once PipeWire had the time to close it.
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";
import { closeSync, readSync, watch } from "node:fs";
import { readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { pipeWireReaders, type CameraReader } from "./camera-graph.ts";

const symbols = {
  inotify_init1: { args: ["i32"], returns: "i32" },
  inotify_add_watch: { args: ["i32", "buffer", "u32"], returns: "i32" },
  syscall: { args: ["i64", "i64", "i64", "i64", "i64", "i64"], returns: "i64" },
} as const;
interface Calls {
  inotify_init1(flags: number): number;
  inotify_add_watch(fd: number, path: Uint8Array, mask: number): number;
  syscall(
    number: number,
    pid1: number,
    pid2: number,
    type: number,
    fd1: number,
    fd2: number,
  ): bigint | number;
}
const libc = (): Calls =>
  (runtimeFFI as { dlopen(path: string, wanted: typeof symbols): { symbols: Calls } }).dlopen(
    "libc.so.6",
    symbols,
  ).symbols;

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
/** How often it is looked again while somebody who watches is not found, or
 *  PipeWire has a camera open. */
const AGAIN_MS = 3000;
/** How long a use is shown at least: a single picture takes no time. */
const SHOWN_MS = 5000;
/** How long PipeWire may keep a camera open that nobody reads any more: it
 *  closes one after five seconds. */
const UNREAD_MS = 8000;
/** How long one look may take. */
const LOOK_LIMIT_MS = 10_000;

/** What was done to a camera, by its path; the same done twice may be said
 *  once. "lost": something to any of them. */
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
  const calls = libc();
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

/** Which node `/dev/<name>` is, if it gives pictures: by udev, for a graphics
 *  card's decoder is a video device too. Another camera that is plugged in is
 *  another node of the same name. */
async function cameraNode(name: string, roots: Roots): Promise<string | null> {
  if (!/^video\d+$/.test(name)) return null;
  try {
    const { ino, rdev } = await stat(`${roots.dev}/${name}`);
    const id = `c${String((rdev >> 8) & 0xfff)}:${String(rdev & 0xff)}`;
    const about = await readFile(`${roots.udev}/${id}`, "utf8");
    return /^E:ID_V4L_CAPABILITIES=.*:capture:/m.test(about)
      ? `${String(ino)} ${String(rdev)}`
      : null;
  } catch {
    return null;
  }
}

/** A number process `pid` has `file` open by. */
export interface Use {
  readonly pid: number;
  readonly fd: number;
  readonly file: string;
}

/** Whether two numbers are of one opening: a program that starts another
 *  gives it its own. */
export type SameOpening = (one: Use, other: Use) => boolean;

/** `kcmp`, by the processor. */
const KCMP: Readonly<Record<string, number>> = { arm64: 272, x64: 312 };

/** Asks the kernel. What it does not say is taken for one: then there may be
 *  more openings than were found, and never fewer. */
function kernelCompares(): SameOpening {
  const call = KCMP[process.arch];
  if (call === undefined) return () => true;
  const calls = libc();
  return (one, other) => Number(calls.syscall(call, one.pid, other.pid, 0, one.fd, other.fd)) <= 0;
}

/** How many openings `uses` are of. */
export function openingsOf(uses: readonly Use[], same: SameOpening): number {
  const found: Use[] = [];
  for (const use of uses)
    if (!found.some((each) => each.file === use.file && same(each, use))) found.push(use);
  return found.length;
}

/** The nodes of `/dev` that belong to a driver of video, and the folder of the
 *  driver's module. A built-in driver has none. */
async function moduleNodes(roots: Roots): Promise<ReadonlyMap<string, string>> {
  const nodes = new Map<string, string>();
  const add = async (folder: string) => {
    for (const name of await readdir(folder).catch(() => []))
      try {
        const place = await realpath(`${folder}/${name}`);
        // A media node is right in its device's folder.
        const device = await realpath(`${place}/device`).catch(() => dirname(place));
        nodes.set(`${roots.dev}/${name}`, await realpath(`${device}/driver/module`));
      } catch {
        // No driver, or no module.
      }
  };
  await add(`${roots.sys}/class/video4linux`);
  await add(`${roots.sys}/bus/media/devices`);
  return nodes;
}

/** How many openings hold the module at `folder`; null where it does not say.
 *  Another module that builds on it holds it, too. */
async function holdsOn(folder: string): Promise<number | null> {
  try {
    const held = (await readFile(`${folder}/refcnt`, "utf8")).trim();
    if (!/^\d+$/.test(held)) return null;
    return Number(held) - (await readdir(`${folder}/holders`).catch(() => [])).length;
  } catch {
    return null;
  }
}

/** A file, whatever it is called where a process sees it. */
export interface FileNode {
  readonly ino: number;
  /** Of the file system it is on. */
  readonly dev: number;
}

/** A number that only names its file (`O_PATH`): no driver hears of it. */
const O_PATH = 0o10000000;

/** The file systems of a `/proc/<pid>/mountinfo`, each by its mount's number,
 *  as `stat` gives them. */
export function mountDevices(mountinfo: string): ReadonlyMap<string, number> {
  const devices = new Map<string, number>();
  for (const line of mountinfo.split("\n")) {
    const [id, , device = ""] = line.split(" ");
    const [major, minor] = device.split(":").map(Number);
    if (id && major !== undefined && minor !== undefined) devices.set(id, makeDevice(major, minor));
  }
  return devices;
}

/** The C library's `makedev`. */
const makeDevice = (major: number, minor: number) =>
  Number(
    (BigInt(minor) & 0xffn) |
      ((BigInt(major) & 0xfffn) << 8n) |
      ((BigInt(minor) & ~0xffn) << 12n) |
      ((BigInt(major) & ~0xfffn) << 32n),
  );

/** Each number a process has one of `files` open by, of those that may be
 *  seen. A name says nothing, for a process can have a `/dev` of its own; and
 *  a file of a process is never asked what it is, for it may be one that never
 *  answers: the kernel says it in `/proc`. */
export async function usersOf(
  files: readonly string[],
  proc: string,
  nodeOf: (path: string) => Promise<FileNode> = stat,
): Promise<readonly Use[]> {
  const nodes = new Map<string, string>();
  const nameOf = (dev: number, ino: number) => `${String(dev)} ${String(ino)}`;
  for (const file of files) {
    const node = await nodeOf(file).catch(() => null);
    if (node) nodes.set(nameOf(node.dev, node.ino), file);
  }
  const numbers = new Set([...nodes.keys()].map((name) => name.split(" ")[1]));
  const devicesIn = async (process: string) =>
    mountDevices(await readFile(`${proc}/${process}/mountinfo`, "utf8").catch(() => ""));
  const fileOf = async (
    folder: string,
    fd: string,
    devices: () => Promise<ReadonlyMap<string, number>>,
  ): Promise<string | null> => {
    const about = await readFile(`${folder}/fdinfo/${fd}`, "utf8");
    if (parseInt(/^flags:\s*([0-7]+)/m.exec(about)?.[1] ?? "0", 8) & O_PATH) return null;
    const ino = /^ino:\s*(\d+)/m.exec(about)?.[1];
    if (ino === undefined) {
      // A kernel before 5.14: the name is all it says.
      const link = await readlink(`${folder}/fd/${fd}`);
      return files.includes(link) ? link : null;
    }
    if (!numbers.has(ino)) return null;
    const mount = /^mnt_id:\s*(\d+)/m.exec(about)?.[1] ?? "";
    // One that was handed over may be on a mount only the giver sees.
    const dev = (await devices()).get(mount) ?? (await devicesIn("self")).get(mount);
    return dev === undefined ? null : (nodes.get(nameOf(dev, Number(ino))) ?? null);
  };
  // Always in the same order, which is that of the names the user is shown.
  const pids = (await readdir(proc))
    .filter((name) => /^\d+$/.test(name))
    .sort((a, b) => Number(a) - Number(b));
  const users = await Promise.all(
    pids.map(async (pid) => {
      const folder = `${proc}/${pid}`;
      const open = await readdir(`${folder}/fd`).catch(() => []);
      let known: Promise<ReadonlyMap<string, number>> | null = null;
      const devices = () => (known ??= devicesIn(pid));
      const uses = await Promise.all(
        open.map(async (fd): Promise<Use[]> => {
          const file = await fileOf(folder, fd, devices).catch(() => null);
          return file === null ? [] : [{ pid: Number(pid), fd: Number(fd), file }];
        }),
      );
      return uses.flat();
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

/** `work`'s answer, or `late`'s when that is not there within `ms`. */
async function inTime<T>(work: Promise<T>, ms: number, late: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      resolve(late());
    }, ms);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

interface Roots {
  readonly dev: string;
  readonly udev: string;
  readonly proc: string;
  readonly sys: string;
}

/** Tells `changed` which programs use a camera, by name, each time that may
 *  have changed. `known` names a process, if the caller can, and `nameOf` an
 *  app by its id. */
export function followCameraUse(
  changed: (programs: readonly string[]) => void,
  known: (pid: number) => string | null,
  options: {
    readonly nameOf?: (app: string) => string;
    readonly opens?: () => OpenWatch;
    /** Whom process `pid` reads a camera for; null where that is itself, or
     *  not known. */
    readonly readers?: (pid: number) => Promise<readonly CameraReader[] | null>;
    readonly unreadMs?: number;
    readonly roots?: Roots;
    readonly same?: SameOpening;
    readonly nodeOf?: (path: string) => Promise<FileNode>;
    readonly lookMs?: number;
    readonly againMs?: number;
    readonly shownMs?: number;
    readonly limitMs?: number;
  } = {},
): () => void {
  const {
    lookMs = LOOK_MS,
    againMs = AGAIN_MS,
    shownMs = SHOWN_MS,
    limitMs = LOOK_LIMIT_MS,
    unreadMs = UNREAD_MS,
  } = options;
  const roots = options.roots ?? {
    dev: "/dev",
    udev: "/run/udev/data",
    proc: "/proc",
    sys: "/sys",
  };
  const opens = (options.opens ?? inotify)();
  const same = options.same ?? kernelCompares();
  const readersOf = options.readers ?? ((pid: number) => pipeWireReaders(pid));
  const nameOf = options.nameOf ?? ((app: string) => app);
  /** The cameras, and which node each is. */
  const cameras = new Map<string, string>();
  const ended = new AbortController();
  const isOver = () => ended.signal.aborted;
  /** How often it was asked to look. */
  let asked = 0;
  let modules: ReadonlyMap<string, string> = new Map();
  /** How many openings of each camera had no closing yet. "unknown": some may
   *  have none, until the next closing. */
  const open = new Map<string, number | "unknown">();
  /** Until when what was just opened is shown, and who was found with it. */
  let shownUntil = 0;
  let shown = new Set<string>();
  /** When it is looked again for somebody who was not found. */
  let againAt = Infinity;
  const take = (): boolean => {
    // Its number may be another file's by now.
    if (isOver()) return false;
    const events = opens.heard();
    for (const event of events) {
      if (event.kind === "lost") {
        for (const path of cameras.keys()) open.set(path, "unknown");
        continue;
      }
      const count = open.get(event.path) ?? 0;
      if (event.kind === "opened") {
        shownUntil = Date.now() + shownMs;
        if (count !== "unknown") open.set(event.path, count + 1);
      } else open.set(event.path, count === "unknown" ? 0 : Math.max(0, count - 1));
    }
    return events.length > 0;
  };
  /** Whether a camera is open that none of `uses` explains. */
  const isMissing = async (uses: readonly Use[]): Promise<boolean> => {
    const asked = new Set<string>();
    for (const camera of cameras.keys()) {
      const module = modules.get(camera);
      const holds = module === undefined ? null : await holdsOn(module);
      if (holds === null) {
        const count = open.get(camera) ?? 0;
        const found = openingsOf(
          uses.filter(({ file }) => file === camera),
          same,
        );
        if (count === "unknown" ? !found : count > found) return true;
      } else if (module !== undefined && !asked.has(module)) {
        asked.add(module);
        const found = openingsOf(
          uses.filter(({ file }) => modules.get(file) === module),
          same,
        );
        if (holds > found) return true;
      }
    }
    return false;
  };
  const names = async (): Promise<readonly string[]> => {
    const files = [...new Set([...cameras.keys(), ...modules.keys()])];
    const uses = await usersOf(files, roots.proc, options.nodeOf).catch(() => []);
    const isHidden = await isMissing(uses);
    // What changed while it was looked is looked at again.
    if (take()) asked++;
    const pids = new Set(uses.filter(({ file }) => cameras.has(file)).map(({ pid }) => pid));
    let servers = 0;
    const nowUnread = new Map<number, number>();
    const labels = await Promise.all(
      [...pids].map(async (pid) => {
        const readers = await readersOf(pid);
        if (!readers) return [await processLabel(pid, known, roots.proc)];
        servers++;
        if (!readers.length) {
          const since = unread.get(pid) ?? Date.now();
          nowUnread.set(pid, since);
          return Date.now() - since < unreadMs ? [] : [UNNAMED];
        }
        return Promise.all(
          readers.map(async (reader) => {
            if (!reader) return UNNAMED;
            if ("app" in reader) return nameOf(reader.app);
            return await processLabel(reader.pid, known, roots.proc);
          }),
        );
      }),
    );
    unread = nowUnread;
    const now = new Set(labels.flat());
    // Only one of them was asked, and nothing says which.
    if (servers > 1) now.add(UNNAMED);
    if (Date.now() < shownUntil) {
      for (const name of now) shown.add(name);
      for (const name of shown) now.add(name);
      if (!now.size) now.add(UNNAMED);
    } else shown = new Set();
    if (isHidden) now.add(UNNAMED);
    againAt = isHidden || servers ? Date.now() + againMs : Infinity;
    return [...now];
  };
  /** Since when each process has a camera open for nobody it names. */
  let unread: ReadonlyMap<number, number> = new Map();
  let looking = false;
  const look = async () => {
    asked++;
    if (looking) return;
    looking = true;
    try {
      for (let tries = 1, seen = 0; seen !== asked && !isOver(); tries++) {
        seen = asked;
        const now = await inTime(names(), limitMs, () => {
          // Whether anybody watches is not known: say so, and look again.
          console.warn("[camera] who uses one took too long to find out");
          againAt = Date.now() + againMs;
          return [UNNAMED];
        });
        if (isOver()) break;
        // Out of date already; but whoever never stops is still shown.
        if (seen === asked || tries % 3 === 0) changed(now);
      }
    } catch (error) {
      console.error("[camera] who uses one is not known:", String(error));
    } finally {
      looking = false;
    }
  };
  const plugged = async () => {
    modules = await moduleNodes(roots);
    const found = new Map<string, string>();
    for (const name of await readdir(roots.dev)) {
      const node = await cameraNode(name, roots);
      if (node !== null) found.set(`${roots.dev}/${name}`, node);
    }
    if (isOver()) return;
    for (const [path, node] of cameras)
      if (found.get(path) !== node) {
        cameras.delete(path);
        open.delete(path);
      }
    for (const [path, node] of found)
      if (!cameras.has(path)) {
        cameras.set(path, node);
        opens.add(path);
      }
    void look();
  };
  let settling: ReturnType<typeof setTimeout> | undefined;
  const devices = watch(roots.dev, (_, name) => {
    if (!name?.startsWith("video")) return;
    clearTimeout(settling);
    // udev says what it is a moment after it is there.
    settling = setTimeout(() => void plugged(), lookMs);
  });
  void plugged();
  const timer = setInterval(() => {
    const time = Date.now();
    const isOverdue = shownUntil > 0 && time >= shownUntil;
    if (isOverdue) shownUntil = 0;
    if (take() || isOverdue || time >= againAt) void look();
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
