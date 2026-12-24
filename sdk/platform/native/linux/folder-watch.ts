// What changes in a folder and all that is in it, as the kernel says it
// (inotify). Unlike `fs.watch` it tells of a file once it is written to the
// end, and says when it cannot tell everything: too much happened at once, the
// folder itself went, or its files change where this kernel does not see it.
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";
import {
  closeSync,
  lstatSync,
  readdirSync,
  readSync,
  realpathSync,
  statfsSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import type { FolderWatcher } from "../real-files.ts";
import { kindOfType } from "../volume-kind.ts";

const symbols = {
  inotify_init1: { args: ["i32"], returns: "i32" },
  inotify_add_watch: { args: ["i32", "buffer", "u32"], returns: "i32" },
  inotify_rm_watch: { args: ["i32", "i32"], returns: "i32" },
} as const;
interface Calls {
  inotify_init1(flags: number): number;
  inotify_add_watch(fd: number, path: Uint8Array, mask: number): number;
  inotify_rm_watch(fd: number, number: number): number;
}

/** IN_NONBLOCK and IN_CLOEXEC. */
const FLAGS = 0o4000 | 0o2000000;
export const IN = {
  attrib: 0x4,
  closeWrite: 0x8,
  movedFrom: 0x40,
  movedTo: 0x80,
  create: 0x100,
  delete: 0x200,
  deleteSelf: 0x400,
  moveSelf: 0x800,
  unmount: 0x2000,
  overflow: 0x4000,
  isDir: 0x4000_0000,
} as const;
/** Only a folder, and no link to one. */
const ONLY_DIR = 0x100_0000 | 0x200_0000;
const WANTED =
  ONLY_DIR |
  IN.attrib |
  IN.closeWrite |
  IN.movedFrom |
  IN.movedTo |
  IN.create |
  IN.delete |
  IN.deleteSelf |
  IN.moveSelf;
/** `struct inotify_event` without its name. */
const EVENT_BYTES = 16;

/** How often the kernel is asked what it has. */
const READ_MS = 500;
/** How often it is looked whether the folder is still the one at its path:
 *  one that it is in may have been moved. */
const PLACE_MS = 60_000;
/** How often everything is looked at anew where not everything is told. */
const LOOK_MS = 5 * 60_000;
/** A folder that comes with more than this in it is better looked at whole. */
const MOST_TOLD = 100;

export interface FolderEvent {
  /** The number of the folder it is in. */
  readonly folder: number;
  readonly mask: number;
  /** The item's name; "" for the folder itself. */
  readonly name: string;
}

/** The events in what an inotify file gives. */
export function parseFolderEvents(bytes: Uint8Array): readonly FolderEvent[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const events: FolderEvent[] = [];
  for (let at = 0; at + EVENT_BYTES <= bytes.length; ) {
    const length = view.getUint32(at + 12, true);
    const name = bytes.subarray(at + EVENT_BYTES, at + EVENT_BYTES + length);
    const end = name.indexOf(0);
    events.push({
      folder: view.getInt32(at, true),
      mask: view.getUint32(at + 4, true) >>> 0,
      name: new TextDecoder().decode(end < 0 ? name : name.subarray(0, end)),
    });
    at += EVENT_BYTES + length;
  }
  return events;
}

/** The kernel's side of one watch. */
export interface Inotify {
  /** The folder's number, or -1. */
  add(path: string): number;
  remove(folder: number): void;
  read(): readonly FolderEvent[];
  close(): void;
}

export function openInotify(): Inotify {
  const calls = (
    runtimeFFI as { dlopen(path: string, wanted: typeof symbols): { symbols: Calls } }
  ).dlopen("libc.so.6", symbols).symbols;
  const fd = calls.inotify_init1(FLAGS);
  if (fd < 0) throw new Error("The kernel gives no watch");
  const bytes = new Uint8Array(64 * 1024);
  return {
    add: (path) => calls.inotify_add_watch(fd, new TextEncoder().encode(`${path}\0`), WANTED),
    remove(folder) {
      calls.inotify_rm_watch(fd, folder);
    },
    read() {
      const events: FolderEvent[] = [];
      try {
        for (;;) {
          const read = readSync(fd, bytes);
          if (read <= 0) break;
          events.push(...parseFolderEvents(bytes.subarray(0, read)));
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

/** Watches `root`, and with `recursive` all that is in it. `listener` hears
 *  each changed item by its path from there, and null when it has to look for
 *  itself: "lost" says that not everything was told, and "rename" that the
 *  folder itself is no longer there, or is another one. */
export function watchFolder(
  root: string,
  { recursive }: { readonly recursive: boolean },
  listener: (event: string, name: string | null) => void,
  options: { readonly open?: () => Inotify; readonly readMs?: number } = {},
): FolderWatcher {
  // One that is not there says so, as `fs.watch` does.
  const { ino, dev } = statSync(root);
  /** The way to it may lead over a link; in it none is followed. */
  const place = realpathSync(root);
  let kernel: Inotify | null = null;
  try {
    kernel = (options.open ?? openInotify)();
  } catch (error) {
    console.warn(`[folder-watch] ${root} is looked at now and then only:`, String(error));
  }
  /** The watched folders by their numbers, from `root`; "" is itself. */
  const folders = new Map<number, string>();
  /** Whether some of it is not watched. */
  let partial = kernel === null;
  try {
    // Other computers, and programs, change files where the kernel does not see it.
    partial ||= kindOfType(statfsSync(root).type) !== "disk";
  } catch {
    partial = true;
  }

  /** Watches the folder at `rel` and those in it; what it finds in them. */
  const enter = (rel: string): string[] => {
    const found: string[] = [];
    const left = [rel];
    for (let at = left.pop(); at !== undefined; at = left.pop()) {
      const path = at ? join(root, at) : root;
      const number = kernel?.add(at ? path : place) ?? -1;
      if (number >= 0) folders.set(number, at);
      let items;
      try {
        items = readdirSync(path, { withFileTypes: true });
      } catch {
        // Gone again, or not ours to read: then nothing in it is told.
        continue;
      }
      if (number < 0 && !partial) {
        console.warn(`[folder-watch] not everything in ${root} can be watched (${path})`);
        partial = true;
      }
      if (!recursive) break;
      for (const item of items) {
        const inside = at ? `${at}/${item.name}` : item.name;
        found.push(inside);
        if (item.isDirectory()) left.push(inside);
      }
    }
    return found;
  };
  const leave = (rel: string) => {
    for (const [number, at] of folders)
      if (at === rel || at.startsWith(`${rel}/`)) {
        folders.delete(number);
        kernel?.remove(number);
      }
  };
  const lookAll = () => {
    listener("lost", null);
  };

  /** Whether a file that was just made is all there: another name for one, or
   *  a link. Others are told once they are written. */
  const isWhole = (rel: string): boolean => {
    try {
      const info = lstatSync(join(root, rel));
      return info.isSymbolicLink() || info.nlink > 1;
    } catch {
      return false;
    }
  };

  const hear = () => {
    const events = kernel?.read() ?? [];
    let lost = false;
    let gone = false;
    const told = new Set<string>();
    for (const { folder, mask, name } of events) {
      if (mask & (IN.overflow | IN.unmount)) {
        lost = true;
        continue;
      }
      const at = folders.get(folder);
      if (at === undefined) continue;
      if (!name) {
        // What is in the folder it is in tells of the others.
        if (!at && mask & (IN.moveSelf | IN.deleteSelf)) lost = gone = true;
        continue;
      }
      const rel = at ? `${at}/${name}` : name;
      if (!(mask & IN.isDir)) {
        if (!(mask & IN.create) || isWhole(rel)) told.add(rel);
        continue;
      }
      told.add(rel);
      if (!recursive) continue;
      if (mask & (IN.movedFrom | IN.delete)) leave(rel);
      if (mask & (IN.movedTo | IN.create)) {
        const found = enter(rel);
        if (found.length > MOST_TOLD) lost = true;
        else for (const inside of found) told.add(inside);
      }
    }
    if (lost && kernel) {
      // Folders may have come and gone unheard.
      for (const number of folders.keys()) kernel.remove(number);
      folders.clear();
      enter("");
    }
    for (const rel of told) listener("change", rel);
    if (lost) lookAll();
    if (gone) listener("rename", null);
  };

  enter("");
  const timers = [
    setInterval(hear, options.readMs ?? READ_MS),
    setInterval(() => {
      let isHere = false;
      try {
        const now = statSync(root);
        isHere = now.ino === ino && now.dev === dev;
      } catch {
        // It is not.
      }
      if (!isHere) listener("rename", null);
    }, PLACE_MS),
    setInterval(() => {
      if (partial) lookAll();
    }, LOOK_MS),
  ];
  for (const timer of timers) timer.unref();
  return {
    close() {
      for (const timer of timers) clearInterval(timer);
      kernel?.close();
      kernel = null;
    },
    on() {
      // It never fails after it began: it looks again instead.
    },
  };
}
