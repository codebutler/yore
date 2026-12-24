// Which files in a shared folder a machine may save to again, also after the
// AppleShare or SMB server that saw it make them has stopped.
//
// Each time a server stores a file that a machine made, it puts a mark on the
// record, in the same write: the record's id, and a digest of what the machine
// had in the file. The mark counts only where both are true still. So it stays
// through a rename, a move and a restart, and it does not count
//
// - on a copy, which has an id of its own;
// - once the user has changed the file: from then on it is the user's. Restoring
//   a version is such a change, and takes the mark off (user-fs-core.ts).
//
// It says what a machine may do in a folder where it may only add files
// (machine-changes.ts has the others): save to such a file, rename and delete it.
//
// A server also remembers what it stored itself (`MachineFiles`): not every
// filesystem keeps the mark. The rule is the same for a file made in this run.
import type { FileEntry } from "../../files.ts";
import { DEFAULT_BYTE_BUDGET, MADE_BY_MACHINE } from "../../files/internal/versions-policy.ts";
import { sha256Hex } from "../../packages/internal/verify.ts";

/** What the machines had in a file when it was last stored: digests, "" for
 *  nothing. */
export interface MachineContents {
  readonly data: string;
  readonly rsrc: string;
}
const NOTHING: MachineContents = { data: "", rsrc: "" };

interface Bytes {
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

function markOf(entry: FileEntry | null): MachineContents | null {
  const mark = entry?.[MADE_BY_MACHINE];
  if (typeof mark !== "object" || mark === null) return null;
  const { id, data, rsrc } = mark as Record<string, unknown>;
  return typeof id === "string" &&
    id === entry?.id &&
    typeof data === "string" &&
    typeof rsrc === "string"
    ? { data, rsrc }
    : null;
}

async function digestOf(bytes: Bytes | null): Promise<string> {
  return bytes?.size ? sha256Hex(await bytes.arrayBuffer()) : "";
}

/** Whether the file has a mark of its own: for a listing, which reads no files. */
export const isMarked = (entry: FileEntry): boolean => markOf(entry) !== null;

/** The files of one server run, as it last stored them. */
export class MachineFiles {
  readonly #last = new Map<
    string,
    { readonly has: MachineContents; readonly size: unknown; modifiedAt: unknown }
  >();

  /** A machine has made this file, which is empty; or it has these contents now. */
  stored(entry: FileEntry, has: MachineContents = NOTHING): void {
    if (entry.id) this.#last.set(entry.id, { has, size: entry.size, modifiedAt: entry.modifiedAt });
  }

  /** What a machine had in the file when it was last stored in this run. */
  lastOf(id: string): MachineContents | undefined {
    return this.#last.get(id)?.has;
  }

  /** What a file has once `bytes` are its contents, or its resource fork;
   *  `before` is the file as it is now. */
  async with(
    before: FileEntry | null,
    id: string,
    fork: keyof MachineContents,
    bytes: Uint8Array,
  ): Promise<MachineContents> {
    const had = markOf(before) ?? this.#last.get(id)?.has ?? NOTHING;
    return { ...had, [fork]: bytes.length ? await sha256Hex(bytes) : "" };
  }

  /** Whether the file is as a machine left it. */
  async areTheirs(
    entry: FileEntry,
    read: { data(): Promise<Bytes>; rsrc(): Promise<Bytes | null> },
  ): Promise<boolean> {
    const last = this.#last.get(entry.id ?? "");
    const mark = markOf(entry);
    if (!last && !mark) return false;
    const fork = await read.rsrc();
    const rsrc = await digestOf(fork);
    // (On a disk the time and the size are those of the data alone. Where no fork
    // is there, or none can be kept, there is none of the user's to lose.)
    if (
      last &&
      typeof entry.modifiedAt === "number" &&
      entry.modifiedAt === last.modifiedAt &&
      entry.size === last.size &&
      (!fork || rsrc === last.has.rsrc)
    )
      return true;
    const data = await digestOf(await read.data());
    const isAsIn = (has: MachineContents | undefined | null) =>
      has?.data === data && has.rsrc === rsrc;
    // (A new name or a new colour is no new contents.)
    if (last && isAsIn(last.has)) last.modifiedAt = entry.modifiedAt;
    return isAsIn(last?.has) || isAsIn(mark);
  }
}

/** The record field that goes with such contents. */
export const machineMark = (id: string, has: MachineContents): Record<string, unknown> => ({
  [MADE_BY_MACHINE]: { id, data: has.data, rsrc: has.rsrc },
});

/** Whether contents of this size would stay in a file's history when newer ones
 *  come after them. It has room for so much in all, and lets the oldest go. */
export const staysInHistory = (bytes: number): boolean => bytes <= DEFAULT_BYTE_BUDGET / 2;
