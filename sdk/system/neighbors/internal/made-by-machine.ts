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
// It says who may change the contents, no more: what was there before this run
// of a server can't be deleted, renamed or moved from a machine.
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

/** The record fields that go with `bytes` as a file's new contents, or its new
 *  resource fork; `before` is the file as it is now. */
export async function machineMark(
  before: FileEntry | null,
  id: string,
  fork: keyof MachineContents,
  bytes: Uint8Array,
): Promise<Record<string, unknown>> {
  const digest = bytes.length ? await sha256Hex(bytes) : "";
  return { [MADE_BY_MACHINE]: { ...NOTHING, ...markOf(before), id, [fork]: digest } };
}

/** Whether the file has a mark of its own: for a listing, which reads no files. */
export const isMarked = (entry: FileEntry): boolean => markOf(entry) !== null;

/** Whether the file is as a machine left it. */
export async function isMachines(
  entry: FileEntry,
  read: { data(): Promise<Bytes>; rsrc(): Promise<Bytes | null> },
): Promise<boolean> {
  const mark = markOf(entry);
  return (
    mark !== null &&
    mark.data === (await digestOf(await read.data())) &&
    mark.rsrc === (await digestOf(await read.rsrc()))
  );
}

/** Whether contents of this size would stay in a file's history when newer ones
 *  come after them. It has room for so much in all, and lets the oldest go. */
export const staysInHistory = (bytes: number): boolean => bytes <= DEFAULT_BYTE_BUDGET / 2;
