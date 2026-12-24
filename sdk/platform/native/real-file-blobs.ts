// Large files as Blobs that read the file when they are read (Linux): the
// descriptor stays open, so a disc that is mounted, or a machine's disk, reads
// on when another file has taken its name.
//
// A descriptor that is held keeps the space of a deleted file, and its volume
// from being ejected. Nothing tells when a Blob is done with, but the runtime
// does tell when nobody has it any more: some seconds after the last read it
// is asked to look, and the file goes with its last Blob. (By weak references:
// Bun's FinalizationRegistry can crash, scripts/test-preload.js.)
//
// A Blob names the file by a link of ours to the descriptor, not by its
// number: a copy that a worker still has when the file went finds nothing
// there, and never another file that has the number now.
//
// A file with several names (hard links) is written over where it is. Its Blobs
// read a copy of what it held from then on (`keepOld`); a worker that has
// opened the file itself reads what is written.
//
// Bun only: it is injected into bunRealFileOperations (real-files.ts).
import {
  fstatSync,
  mkdtempSync,
  openAsBlob,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YoreError } from "../../std/errors.ts";
import { noteBlobFile } from "../blob-files.ts";
import { onDriveLeaving } from "../drives.ts";
import { checkJoinedBlobs } from "./joined-blobs.ts";
import { bunOpenHeld } from "./real-file-holds.ts";
import type { HeldDescriptor } from "./real-files.ts";

declare const Bun: { gc(wait: boolean): void };

/** How long after a file's last read it is asked whether it is wanted. */
const IDLE_MS = 10_000;
/** The longest between two such questions, of a deleted file still wanted. */
const SELDOM_MS = 5 * 60_000;

interface Held {
  /** Which file it is (`keyOf`), and the file: another once it is a copy. */
  key: string;
  file: HeldDescriptor;
  readonly link: string;
  /** The Blobs that read it, those gone among them until they are looked for. */
  blobs: Set<WeakRef<Blob>>;
  /** Its next Blobs being made. */
  opening: number;
  /** When to ask next, and how long after that. */
  due: number;
  wait: number;
  /** Asked since its last read: again only once the file is deleted. */
  asked: boolean;
}

/** One file, whatever its names are. */
const keyOf = ({ dev, ino }: Pick<Stats, "dev" | "ino">) => `${String(dev)}:${String(ino)}`;

export interface FileBlobs {
  readonly open: (path: string, type: string) => Promise<Blob>;
  /** To be waited for before the file `was` is of is written over where it is:
   *  its Blobs go on reading `old`, all that it holds. `copy` is a file with just
   *  that, which may be deleted then. */
  readonly keepOld: (was: Stats, old: Uint8Array, copy: string | null) => Promise<void>;
  /** How many files are held now. */
  readonly held: () => number;
}

export function createFileBlobs(
  options: {
    readonly idleMs?: number;
    readonly openHeld?: (path: string) => Promise<HeldDescriptor | null>;
  } = {},
): FileBlobs {
  checkJoinedBlobs();
  const idleMs = options.idleMs ?? IDLE_MS;
  const openHeld = options.openHeld ?? bunOpenHeld;
  const files = new Map<string, Held>();
  let folder: string | null = null;
  let named = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const newName = (): string => {
    if (folder === null) {
      const made = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "yore-files-"));
      folder = made;
      process.once("exit", () => {
        rmSync(made, { recursive: true, force: true });
      });
    }
    return join(folder, String(++named));
  };
  const linkTo = (file: HeldDescriptor): string => {
    const link = newName();
    symlinkSync(`/proc/self/fd/${String(file.fd)}`, link);
    return link;
  };

  /** Lets `held` go when nobody has a Blob of it. */
  const settle = (held: Held) => {
    for (const blob of held.blobs) if (!blob.deref()) held.blobs.delete(blob);
    if (held.blobs.size || held.opening) return;
    files.delete(held.key);
    try {
      unlinkSync(held.link);
    } catch {
      // Gone already.
    }
    held.file.close();
    if (files.size || !timer) return;
    clearInterval(timer);
    timer = null;
  };
  const ask = () => {
    // What went since the last time.
    for (const held of files.values()) settle(held);
    const now = performance.now();
    let any = false;
    let deleted = false;
    for (const held of files.values()) {
      if (now < held.due) continue;
      const gone = fstatSync(held.file.fd).nlink === 0;
      if (held.asked && !gone) continue;
      held.asked = true;
      held.due = now + held.wait;
      held.wait = Math.min(held.wait * 2, SELDOM_MS);
      any = true;
      deleted ||= gone;
    }
    // Beside the program, which finds a Blob that did not live long. One that
    // did is found only while the program waits: that is done for the space
    // of a deleted file, and more and more seldom while it is wanted.
    if (any) Bun.gc(deleted);
  };
  const used = (held: Held) => {
    held.due = performance.now() + idleMs;
    held.wait = idleMs;
    held.asked = false;
    if (timer) return;
    timer = setInterval(ask, idleMs / 2);
    timer.unref();
  };

  // A drive that is ejected cannot wait to be asked about: what nobody wants is
  // looked for at once, in a turn of its own, which has none of them in hand.
  const letGo = async (folder: string) => {
    const there = [...files.values()].filter(({ file }) =>
      readlinkSync(`/proc/self/fd/${String(file.fd)}`).startsWith(`${folder}/`),
    );
    if (!there.length) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    Bun.gc(true);
    for (const held of there) if (files.get(held.key) === held) settle(held);
  };
  onDriveLeaving({ letGo });

  /** `blob` is one that reads `held`, and so is every part of it. */
  const reading = (blob: Blob, held: Held): Blob => {
    held.blobs.add(new WeakRef(blob));
    // The runtime's own, under the ones put over them here.
    const own = {
      slice: blob.slice.bind(blob),
      stream: blob.stream.bind(blob),
      arrayBuffer: blob.arrayBuffer.bind(blob),
      bytes: blob.bytes.bind(blob),
      text: blob.text.bind(blob),
    };
    /** The Blob is there until `read` is done. */
    const whole =
      <T>(read: () => Promise<T>) =>
      async (): Promise<T> => {
        used(held);
        try {
          return await read();
        } finally {
          used(held);
        }
      };
    return Object.assign(blob, {
      slice: (start?: number, end?: number, type?: string) => {
        used(held);
        return reading(own.slice(start, end, type), held);
      },
      arrayBuffer: whole(own.arrayBuffer),
      bytes: whole(own.bytes),
      text: whole(own.text),
      stream: () => {
        used(held);
        // Who reads the stream has the Blob with it.
        return Object.assign(own.stream(), { blob });
      },
    });
  };

  return {
    held: () => files.size,
    async keepOld(was, old, copy) {
      const key = keyOf(was);
      const held = files.get(key);
      if (!held) return;
      const at = copy ?? newName();
      let file: HeldDescriptor | null;
      try {
        if (copy === null) await writeFile(at, old, { flag: "wx", mode: 0o600 });
        file = await openHeld(at);
      } finally {
        if (copy === null) rmSync(at, { force: true });
      }
      if (!file) throw new YoreError(`${at} cannot be read`, "EIO");
      // (Nobody may want it any more, or it reads another copy already: the file
      // is written under two of its names at once.)
      if (files.get(key) !== held) {
        file.close();
        return;
      }
      renameSync(linkTo(file), held.link);
      held.file.close();
      held.file = file;
      files.delete(key);
      held.key = keyOf(fstatSync(file.fd));
      files.set(held.key, held);
      used(held);
    },
    async open(path, type) {
      const file = await openHeld(path);
      if (!file) throw new YoreError(`${path} is not a file that can be read`, "ENOTSUP");
      let size: number;
      let held: Held | undefined;
      try {
        const about = fstatSync(file.fd);
        size = about.size;
        const key = keyOf(about);
        held = files.get(key);
        if (!held) {
          held = {
            key,
            file,
            link: linkTo(file),
            blobs: new Set(),
            opening: 0,
            due: 0,
            wait: 0,
            asked: false,
          };
          files.set(key, held);
        }
      } finally {
        // It is held already, or could not be.
        if (held?.file !== file) file.close();
      }
      used(held);
      // It is there while its first Blob is made.
      held.opening++;
      try {
        // As long as it is now: one that grows is another Blob.
        const blob = reading((await openAsBlob(held.link)).slice(0, size, type), held);
        noteBlobFile(blob, held.link);
        return blob;
      } finally {
        held.opening--;
        settle(held);
      }
    },
  };
}
