// What belongs to no folder any more, in a storage that keeps Home as records
// that name their folder (user-fs-core.ts). An older Yore deleted a folder
// without what was in it, and could write a file over a folder that held
// something. Both left records that are at no path, and still take their space.
//
// Only what is certain counts: a record whose folder is gone, or whose folder is
// a file now. A record that names no folder, has a name no path can have, or is
// in a circle is left alone, and so is all that may be Yore's own.
import type { UserRecord } from "./file-records.ts";
import { validateEntryName } from "./linux-posix.ts";
import { USER_FS_ROOT_ID } from "./user-fs-contract.ts";

/** An item that belongs to no folder any more, with all that is in it. */
export interface Leftover {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  /** When it last changed, in milliseconds since 1970. */
  readonly modifiedAt: number;
  /** The files: itself, or those in it. */
  readonly files: number;
  readonly bytes: number;
  /** An app may have kept it for itself (`mayBeApps`), or something that was in
   *  the same folder. Then it has no name here, and can only be deleted. */
  readonly isApps?: true;
}

export type RecordHeader = Pick<UserRecord, "id" | "parentId" | "name" | "type" | "modifiedAt">;

/** An item that is left over, as its records' headers tell. */
export interface LeftoverItem {
  readonly top: RecordHeader;
  /** The files that count with it. */
  readonly files: readonly string[];
  /** Every record that goes where it goes. */
  readonly all: readonly string[];
}

/** Whether a record whose folder is `parent` belongs to no folder. */
export const isLeftOver = (record: Pick<UserRecord, "parentId">, parent: object | null) =>
  typeof record.parentId === "string" &&
  record.parentId !== "" &&
  (parent === null || (parent as Partial<UserRecord>).type !== "folder");

function hasName({ name }: RecordHeader): boolean {
  try {
    validateEntryName(name);
    return true;
  } catch {
    return false;
  }
}

/** What Sync names its records: they hold the keys of the synced folders. */
const SYNC_RECORDS: ReadonlySet<string> = new Set(["share.json", "device.json"]);

/** Whether a file may be one that an app kept for itself: the disk of a virtual
 *  machine, or a file of the profile of Surf's engine, with what the user is
 *  logged in to (sdk/lib/gecko/session.ts). There is no path to tell them by,
 *  and the engine's names say nothing: it writes a file under another name
 *  first. So a large file that was written in parts can be taken for one too, and
 *  so can a document that a Basilisk Mac saved and gave no type: earlier versions
 *  of Yore wrote those the same way. One with a type is the user's. */
export const mayBeApps = (record: UserRecord) =>
  record.versioning === false &&
  record.mime === "application/octet-stream" &&
  typeof record.macType !== "string";

/** Says of an item that it was left over. In the Trash it is closed to programs
 *  that did not come with Yore (closed-records.ts), should it be a record that
 *  was not known for one. */
export const LEFT_OVER = { leftOver: true } as const;
export const wasLeftOver = (item: object) =>
  (item as { readonly leftOver?: unknown }).leftOver === true;

/** The items that are left over, by the headers of every record. Those that were
 *  in one folder are together in one list: where one is Yore's own, all are. */
export function leftoverGroups(headers: readonly RecordHeader[]): LeftoverItem[][] {
  const byId = new Map(headers.map((header) => [header.id, header]));
  if (!byId.has(USER_FS_ROOT_ID)) return [];
  const inside = new Map<string, RecordHeader[]>();
  for (const header of headers) {
    if (typeof header.parentId !== "string") continue;
    const beside = inside.get(header.parentId);
    if (beside) beside.push(header);
    else inside.set(header.parentId, [header]);
  }

  /** The names on the way from Home to a record, or null in a circle or below a
   *  record that names no folder. One whose folder is gone starts the way. */
  function wayTo(header: RecordHeader): string[] | null {
    const names: string[] = [];
    const seen = new Set<string>();
    for (let at: RecordHeader | undefined = header; at; at = byId.get(at.parentId)) {
      if (at.id === USER_FS_ROOT_ID) return names;
      if (typeof at.parentId !== "string" || at.parentId === "" || seen.has(at.id)) return null;
      seen.add(at.id);
      names.unshift(at.name);
    }
    return names;
  }

  const groups: LeftoverItem[][] = [];
  for (const [parentId, tops] of inside) {
    const parent = byId.get(parentId);
    if (parentId === "" || parent?.type === "folder") continue;
    if (parent) {
      const way = wayTo(parent);
      // In the Library is what apps and services keep.
      if (!way || way[0] === "Library") continue;
    }
    const group: LeftoverItem[] = [];
    let isOwn = false;
    for (const top of tops) {
      const files: string[] = [];
      const all: string[] = [];
      // What is below a file goes along with it, and is an item of its own.
      const waiting = [{ header: top, counts: true }];
      for (let next = waiting.pop(); next; next = waiting.pop()) {
        const { header, counts } = next;
        all.push(header.id);
        if (SYNC_RECORDS.has(header.name)) isOwn = true;
        const isFolder = header.type === "folder";
        if (!isFolder && counts) files.push(header.id);
        for (const child of inside.get(header.id) ?? [])
          waiting.push({ header: child, counts: counts && isFolder });
      }
      if (hasName(top)) group.push({ top, files, all });
    }
    if (group.length > 0 && !isOwn) groups.push(group);
  }
  return groups;
}
