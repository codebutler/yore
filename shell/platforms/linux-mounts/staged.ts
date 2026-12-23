// Files that are written to, for a side that takes whole ones only (WebDAV, a
// phone): each is a file of this computer until its program closes it, or asks
// for it to be on the disk. That is when it is sent, and when the program hears
// whether it was taken.
import { randomUUID } from "node:crypto";
import { open as openFile, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import type { OpenedFile } from "../../../sdk/platform/native/linux/fuse/files.ts";

/** All who have one file open have the same. */
interface Held {
  path: string;
  users: number;
  /** Its name here. */
  readonly name: string;
  readonly file: FileHandle;
  /** Null: the other side's bytes are not here yet. */
  loaded: Promise<void> | null;
  size: number;
  changes: number;
  sent: number;
  sending: Promise<void>;
  /** The time a program gave it. */
  time: number | null;
  isGone: boolean;
}

export interface ToSend {
  /** The file here with all of it. */
  readonly name: string;
  readonly length: number;
  /** Null: when it is sent. */
  readonly modifiedAt: number | null;
}

export interface StagedFiles {
  /** Opens the file at `path`, which is `size` long on the other side. "made":
   *  it was made there just now, and is empty. "new": it is not there, and is
   *  sent also when nothing is written to it. */
  open(path: string, size: number, is: "there" | "made" | "new"): Promise<OpenedFile>;
  /** Whether a program writes to it. */
  has(path: string): boolean;
  /** All of those, by their paths. */
  paths(): string[];
  /** Before it goes from the other side: whoever has it open keeps it. */
  keep(path: string): Promise<void>;
  /** What was at `path`, and in it, is no more. */
  lost(path: string): void;
  moved(from: string, to: string): void;
}

export function stageFiles(options: {
  /** Where they are meanwhile. */
  readonly scratch: string;
  /** Writes the other side's bytes into `file`; resolves with their length. */
  load(path: string, file: FileHandle): Promise<number>;
  send(path: string, file: ToSend): Promise<void>;
  /** Of one that is there already. */
  setModified?(path: string, at: number): Promise<void>;
}): StagedFiles {
  const all = new Map<string, Held>();

  const load = (held: Held): Promise<void> => {
    const loaded = (held.loaded ??= options.load(held.path, held.file).then((size) => {
      held.size = size;
    }));
    loaded.catch(() => {
      if (held.loaded === loaded) held.loaded = null;
    });
    return loaded;
  };

  /** Sends it, unless the other side has it as it is. */
  const send = (held: Held): Promise<void> => {
    const sending = held.sending.then(async () => {
      while (held.sent !== held.changes && !held.isGone) {
        const { changes, name, size: length, time: modifiedAt } = held;
        await options.send(held.path, { name, length, modifiedAt });
        held.sent = changes;
      }
    });
    held.sending = sending.catch(() => {});
    return sending;
  };

  const within = (path: string) =>
    [...all.values()].filter((each) => each.path === path || each.path.startsWith(`${path}/`));
  const drop = (held: Held) => {
    if (all.get(held.path) === held) all.delete(held.path);
  };

  return {
    async open(path, size, is) {
      let held = all.get(path);
      if (!held) {
        const name = join(options.scratch, randomUUID());
        const file = await openFile(name, "wx+", 0o600);
        held = all.get(path);
        if (held) {
          await file.close();
          await unlink(name);
        } else {
          held = {
            path,
            users: 0,
            name,
            file,
            loaded: is !== "there" || size === 0 ? Promise.resolve() : null,
            size,
            changes: is === "new" ? 1 : 0,
            sent: 0,
            sending: Promise.resolve(),
            time: null,
            isGone: false,
          };
          all.set(path, held);
        }
      }
      const mine = held;
      mine.users++;
      return {
        size: mine.size,
        async read(at, count) {
          await load(mine);
          const bytes = new Uint8Array(count);
          const { bytesRead } = await mine.file.read(bytes, 0, count, at);
          return bytes.subarray(0, bytesRead);
        },
        async write(at, bytes) {
          await load(mine);
          await mine.file.write(bytes, 0, bytes.length, at);
          mine.size = Math.max(mine.size, at + bytes.length);
          mine.changes++;
        },
        async resize(length) {
          // What is being sent has the length it began with.
          await mine.sending;
          if (length === 0) mine.loaded ??= Promise.resolve();
          else await load(mine);
          await mine.file.truncate(length);
          mine.size = length;
          mine.changes++;
        },
        settle: () => send(mine),
        async setModified(at) {
          mine.time = at;
          if (mine.sent === mine.changes && !mine.isGone)
            await options.setModified?.(mine.path, at);
        },
        async close() {
          try {
            await send(mine);
          } finally {
            if (--mine.users === 0) {
              drop(mine);
              await mine.file.close();
              await unlink(mine.name).catch(() => {});
            }
          }
        },
      };
    },
    has: (path) => all.has(path),
    paths: () => [...all.keys()],
    async keep(path) {
      const held = all.get(path);
      if (held) await load(held);
    },
    lost(path) {
      for (const held of within(path)) {
        held.isGone = true;
        drop(held);
      }
    },
    moved(from, to) {
      for (const held of within(from)) {
        drop(held);
        held.path = to + held.path.slice(from.length);
        all.set(held.path, held);
      }
    },
  };
}
