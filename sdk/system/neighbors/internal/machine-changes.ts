// What a machine on the Yore LAN deletes, moves and makes in a shared folder: the
// part of the rule that the AppleShare and the SMB server have in common. (What it
// writes: held-writes.ts.)
//
// In a shared folder a machine reads everything and adds files, and a file that a
// machine made is a machine's until the user changes it (made-by-machine.ts). Where
// the user lets machines change files, all that is in the folder is theirs to
// change, folders too. Of shared folders in one another the innermost counts, and a
// shared folder itself is never moved or deleted.
//
// Old programs know no Trash, and many save by deleting. So it goes as for one that
// runs in an emulator here (emulated/internal/kept.ts): what is deleted is in the
// Trash, and a new file that takes the name of one just deleted is that file, with
// its versions. Then the new file is gone and the old one is there in its place:
// callers go on with the record these calls answer.
import {
  mustBeEmpty,
  notThere,
  removeOne,
  type DriveFiles,
} from "../../emulated/internal/folder.ts";
import type { KeptFiles, KeptIds } from "../../emulated/keep.ts";
import type { FileEntry, FileRecord } from "../../files.ts";
import type { MayServe } from "../../sharing/internal/where-it-leads.ts";
import { machineMark, type MachineFiles } from "./made-by-machine.ts";

type ChangeFiles = Pick<
  DriveFiles,
  "stat" | "list" | "readBlob" | "write" | "mkdir" | "remove" | "move" | "patch"
>;

/** The user's folders and files, as far as machines may change them. */
export interface ChangeableFolders {
  /** Whether the user lets machines change what is at `path`; asked at each call. */
  mayChange(path: string): boolean;
  /** Whether a shared folder is at `path` or somewhere in it. */
  holdsShare(path: string): boolean;
  readonly files: ChangeFiles;
  /** The same files for one run of a server, with the Trash and the versions. */
  keep(files: ChangeFiles, ids: KeptIds): KeptFiles;
}

export const isWithin = (path: string, folder: string) =>
  path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);

/** Whether machines may change what is at `path`, with `shared` folders of which
 *  `changeable` ones are open to that: the innermost says. */
export function mayChangeIn(
  path: string,
  shared: readonly string[],
  changeable: readonly string[],
): boolean {
  let inmost: string | null = null;
  for (const folder of shared)
    if (isWithin(path, folder) && (inmost === null || isWithin(folder, inmost))) inmost = folder;
  return inmost !== null && changeable.includes(inmost);
}

/** A record as a server writes it: its contents may come with it. */
export type MachineRecord = FileRecord & { readonly blob?: Blob };

/** `isInShare` of a server for the shared folders `folders`. */
export const isInOneOf =
  (folders: readonly string[], mayServe: MayServe) =>
  async (path: string): Promise<boolean> => {
    for (const folder of folders)
      if (isWithin(path, folder) && (await mayServe(folder, path))) return true;
    return false;
  };

/** A server's own view of the files, and what it knows of them. */
export interface MachineServer {
  write(path: string, record: MachineRecord): Promise<FileEntry>;
  removeById(id: string): Promise<unknown>;
  renameById(id: string, to: { name: string }): Promise<FileEntry>;
  /** Whether `path` is in a shared folder, also once links on the way are followed. */
  isInShare(path: string): Promise<boolean>;
  /** Whether the file is as a machine left it. */
  isMachines(entry: FileEntry, path: string): Promise<boolean>;
  /** Whether a machine has the file open (other than for the call that goes on). */
  isOpen(id: string): boolean;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** One run of a server. Its calls come one after the other. */
export class MachineChanges {
  readonly #server: MachineServer;
  readonly #folders: ChangeableFolders | undefined;
  readonly #machines: MachineFiles;
  readonly #kept: KeptFiles | null;
  /** Of what was deleted or replaced, by id: whether it was a machine's. */
  readonly #wasMachines = new Map<string, boolean>();
  /** When the user's files that this server wrote to were last changed by it. */
  readonly #left = new Map<string, unknown>();
  /** The user's files that are to be written anew, by id: they are empty still. */
  readonly #begun = new Set<string>();
  #joined: { readonly path: string; readonly old: string; readonly made?: string } | null = null;

  /** Without `folders` every folder is one to add files to, and what a machine
   *  made in this run and deletes is gone. */
  constructor(
    server: MachineServer,
    folders: ChangeableFolders | undefined,
    machines: MachineFiles,
  ) {
    this.#server = server;
    this.#folders = folders;
    this.#machines = machines;
    this.#kept =
      folders?.keep(
        { ...folders.files, write: (path, record) => this.#fill(path, record) },
        {
          isItsOwn: async (path, file) => {
            const entry = file as FileEntry;
            return !server.isOpen(entry.id ?? "") && (await server.isMachines(entry, path));
          },
          joined: (path, old, made) => {
            this.#joined = {
              path,
              old: String(old),
              ...(typeof made === "string" ? { made } : {}),
            };
          },
        },
      ) ?? null;
  }

  /** Whether what is deleted can come back: then an older file that a machine made
   *  may be deleted and renamed too. */
  get isKept(): boolean {
    return this.#kept !== null;
  }

  mayChange(path: string): boolean {
    return this.#folders?.mayChange(path) ?? false;
  }

  holdsShare(path: string): boolean {
    return this.#folders?.holdsShare(path) ?? true;
  }

  /** Fails for a path that leads out of the shared folder now. To be asked right
   *  before each change: a folder on the way may have become a link since. */
  async mustBeInShare(...paths: string[]): Promise<void> {
    for (const path of paths) if (!(await this.#server.isInShare(path))) throw notThere(path);
  }

  /** A user's file has been written to, and `entry` is it now. */
  left(entry: FileEntry): void {
    if (!entry.id) return;
    this.#left.set(entry.id, entry.modifiedAt);
    // (A Mac may write the resource fork first.)
    if (dataSize(entry) > 0) this.#begun.delete(entry.id);
  }

  /** Whether a machine has made this file of the user's anew and not written to it
   *  yet. What the user had in it is in its history. */
  isBegun(id: string): boolean {
    return this.#begun.has(id);
  }

  /** Whether a user's file is as this server wrote it last. Where it isn't, what it
   *  has now is to be kept before it is written over. */
  isAsLeft(entry: FileEntry): boolean {
    return entry.modifiedAt !== undefined && this.#left.get(entry.id ?? "") === entry.modifiedAt;
  }

  /** Makes a file for a machine at `path`, where none is. */
  async create(path: string, record: MachineRecord): Promise<FileEntry> {
    await this.mustBeInShare(path);
    const entry = this.#kept
      ? ((await this.#do((kept) => kept.write(path, record))) as FileEntry)
      : await this.#server.write(path, record);
    const joined = this.#take();
    if (!joined || this.#wasMachines.get(joined.old)) this.#machines.stored(entry);
    else if (entry.id) this.#begun.add(entry.id);
    return entry;
  }

  /** Deletes the file `entry`, which is at `path` now. */
  async remove(path: string, entry: FileEntry): Promise<void> {
    if (!this.#kept) {
      await this.mustBeInShare(path);
      await this.#server.removeById(entry.id ?? "");
      return;
    }
    await this.#mustBe(path, entry);
    await this.#remember(path, entry);
    await this.mustBeInShare(path);
    await this.#do((kept) => kept.remove(path));
    await this.#mark();
  }

  /** Moves the file or folder `entry` from `from` to `to`, and answers what is
   *  there then. With `over`, that file goes, and `to` is its path. */
  async move(
    from: string,
    to: string,
    entry: FileEntry,
    over: FileEntry | null = null,
  ): Promise<FileEntry> {
    if (!this.#kept) {
      await this.mustBeInShare(from, to);
      if (over?.id) await this.#server.removeById(over.id);
      return this.#server.renameById(entry.id ?? "", { name: nameOf(to) });
    }
    await this.#mustBe(from, entry);
    if (over) {
      await this.#mustBe(to, over);
      await this.#remember(to, over);
    }
    await this.mustBeInShare(from, to);
    await this.#do((kept) => kept.move(from, to, { overwrite: over !== null }));
    await this.#mark();
    const now = (await this.#folders?.files.stat(to)) as FileEntry | null;
    if (!now) throw notThere(to);
    return now;
  }

  async makeFolder(path: string): Promise<FileEntry> {
    await this.mustBeInShare(path);
    return (await this.#folders?.files.mkdir(path)) as FileEntry;
  }

  /** Deletes a folder with nothing in it, also nothing the machine can't see. */
  async removeFolder(path: string, entry: FileEntry): Promise<void> {
    await this.#mustBe(path, entry);
    await this.mustBeInShare(path);
    if (this.#folders) await removeOne(this.#folders.files, path);
  }

  /** Fails for a folder that `removeFolder` would not delete. */
  async mustBeEmpty(path: string): Promise<void> {
    if (this.#folders) await mustBeEmpty(this.#folders.files, path);
  }

  /** Writes a file that is new, or that gets the contents of one: then it stays of
   *  its kind, and its program's. */
  async #fill(path: string, record: object): Promise<unknown> {
    const files = this.#folders?.files;
    const entry = (await files?.stat(path)) as FileEntry | null;
    return files?.write(
      path,
      entry ? await asKindOf(entry, record as FileEntry, nameOf(path)) : record,
    );
  }

  async #do<T>(work: (kept: KeptFiles) => Promise<T>): Promise<T> {
    this.#joined = null;
    if (!this.#kept) throw new Error("no kept files");
    return work(this.#kept);
  }

  /** (The calls below go by paths: another file may have taken this one's.) */
  async #mustBe(path: string, entry: FileEntry): Promise<void> {
    if ((await this.#folders?.files.stat(path))?.id !== entry.id) throw notThere(path);
  }

  async #remember(path: string, entry: FileEntry): Promise<void> {
    if (entry.id && entry.type !== "folder")
      this.#wasMachines.set(entry.id, await this.#server.isMachines(entry, path));
  }

  #take(): { readonly path: string; readonly old: string; readonly made?: string } | null {
    const joined = this.#joined;
    this.#joined = null;
    return joined;
  }

  /** An old file of a machine's that has a new one's contents is a machine's still. */
  async #mark(): Promise<void> {
    const joined = this.#take();
    if (joined?.made === undefined || !this.#wasMachines.get(joined.old)) return;
    const has = this.#machines.lastOf(joined.made);
    if (!has) return;
    const { files } = this.#folders ?? {};
    await files?.patch?.(joined.path, machineMark(joined.old, has));
    const entry = (await files?.stat(joined.path)) as FileEntry | null | undefined;
    if (entry) this.#machines.stored(entry, has);
  }
}

/** What the desktop knows of a file and no machine does. */
const LOOKS = ["icon", "x", "y"];
/** Files with bytes that the desktop has a kind of its own for. */
const KINDS = ["image", "music", "movie"];

/** Whether a program here keeps the file as text in its record, where it looks for
 *  it. (An image's is a data URL.) */
const isInBody = (entry: FileEntry | null): boolean =>
  typeof entry?.body === "string" && !entry.body.startsWith("data:");

const isKindOfBytes = (entry: FileEntry | null) => KINDS.includes(entry?.type ?? "");

/** `record`, which is to be written over `entry`, the file `name`, as `withBytes`
 *  has it. */
async function asKindOf(entry: FileEntry, record: FileEntry, name: string): Promise<object> {
  const own: Record<string, unknown> = {};
  if (typeof entry.creator === "string") own.creator = entry.creator;
  // (The machine's file may have had another name, a temporary one.)
  if (typeof entry.origName === "string") own.origName = entry.origName;
  else if (record.origName !== undefined) own.origName = name;
  if (!isInBody(entry) && !isKindOfBytes(entry)) return { ...record, ...own };
  const { type: _type, size: _size, blob, body, mime, ...rest } = record;
  const bytes =
    blob instanceof Blob
      ? new Uint8Array(await blob.arrayBuffer())
      : new TextEncoder().encode(typeof body === "string" ? body : "");
  return { ...rest, ...withBytes(entry, bytes, typeof mime === "string" ? mime : ""), ...own };
}

/** What a record is with `bytes` from a machine in the place of `entry`'s: its looks
 *  and its kind stay. (`null`: it had none.) */
export function withBytes(
  entry: FileEntry | null,
  bytes: Uint8Array<ArrayBuffer>,
  mime = "",
): Record<string, unknown> {
  const stays: Record<string, unknown> = {};
  for (const field of LOOKS)
    if (entry?.[field] !== undefined && entry[field] !== null) stays[field] = entry[field];
  if (isInBody(entry)) {
    try {
      const body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      const its = typeof entry?.mime === "string" ? { mime: entry.mime } : {};
      if (!body.startsWith("data:")) return { ...stays, type: entry?.type, body, ...its };
    } catch {
      // Not text as a record has it: a file from now on.
    }
  }
  const isKind = isKindOfBytes(entry);
  const own = isKind && typeof entry?.mime === "string" ? entry.mime : mime;
  return {
    ...stays,
    type: isKind ? entry?.type : "file",
    blob: new Blob([bytes], own ? { type: own } : {}),
    size: bytes.length,
    ...(own ? { mime: own } : {}),
  };
}

/** A listing entry's data size without reading it: its `size`, or an
 *  inline text body's UTF-8 length (notes carry no size); else 0. */
export function dataSize(entry: FileEntry): number {
  if (typeof entry.size === "number") return entry.size;
  return typeof entry.body === "string" ? new TextEncoder().encode(entry.body).length : 0;
}
