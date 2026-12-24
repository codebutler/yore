// A phone's or a camera's files as files of this computer. They can be copied
// off, and new ones on; what was there before is neither changed nor deleted.
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { extname } from "node:path";
import type {
  FileFacts,
  FileVolume,
  Limits,
  OpenWays,
} from "../../../sdk/platform/native/linux/fuse/files.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import { plainName } from "../../../sdk/std/plain-name.ts";
import { MtpClient, OP, type MtpObject, type MtpStorage, type Pipes } from "./mtp-client.ts";
import type { RemoteFolder } from "./servers.ts";
import { writeAll } from "../../../sdk/platform/native/write-all.ts";
import { stageFiles, type KeepUnsent } from "./staged.ts";

/** Sending and fetching whole files; the client ends one that stands still. */
const WHOLE_MS = 60 * 60_000;
/** A folder of a camera's: its files are asked for one by one. */
const LIST_MS = 120_000;
/** How long a folder's listing is taken as it was. */
const FRESH_MS = 2000;
/** From so many new ones on, all of a folder is asked for at once. */
const MANY = 4;
/** What one file of a phone can be at most, as it is told here. */
const MOST = 0xfffffffe;

interface Folder {
  readonly client: MtpClient;
  readonly storage: MtpStorage;
  /** Null: the storage's top. */
  readonly handle: number | null;
}
type Found =
  /** The top of a device with several. */
  | { readonly is: "storages" }
  | ({ readonly is: "folder" } & Folder)
  | { readonly is: "file"; readonly client: MtpClient; readonly entry: Entry }
  | null;
interface Entry extends MtpObject {
  /** The name it has here: no other in its folder has it. */
  readonly shown: string;
}

const refuse = (code: string, words: string) => new YoreError(words, code);
const cutShort = () => refuse("EIO", "Only a part of the file came here");
const theirs = () => refuse("EACCES", "What is on the device already is not changed from here");

/** The names of a folder's objects as files, each one's own. */
function named(objects: readonly MtpObject[]): Entry[] {
  const taken = new Set<string>();
  /** The next number of a name that there are several of. */
  const next = new Map<string, number>();
  return objects.map((object) => {
    const name = object.name.replaceAll("/", "-") || "Unnamed";
    const end = extname(name);
    let shown = name;
    let nth = next.get(name) ?? 2;
    for (; taken.has(shown); nth++)
      shown = `${name.slice(0, name.length - end.length)} (${String(nth)})${end}`;
    next.set(name, nth);
    taken.add(shown);
    return { ...object, shown };
  });
}

/** Another name for a while, with the same end: a phone tells by it what a file
 *  is. */
const asideOf = (name: string) => {
  const end = extname(name).slice(0, 20);
  return `${name.slice(0, name.length - end.length).slice(0, 200)}.${randomUUID().slice(0, 8)}${end}`;
};

/** `scratch` and `keepUnsent`: as for a web folder. */
export function openMtpDevice(
  connect: () => Pipes,
  scratch: string,
  keepUnsent: KeepUnsent,
): RemoteFolder {
  let opening: Promise<{ client: MtpClient; storages: ReadonlyMap<string, MtpStorage> }> | null =
    null;
  let isClosed = false;
  /** What was sent from here since it was connected, which may go again. */
  const ours = new Set<number>();
  const known = new Map<number, MtpObject>();
  const listings = new Map<string, { at: number; entries: Promise<readonly Entry[]> }>();

  const device = async () => {
    if (isClosed) throw refuse("ENOTCONN", "The device was let go");
    const had = opening;
    const opened = await had?.catch(() => null);
    // One that stopped answering is connected anew. (It gives its files other
    // numbers then, so that none is known to be ours.)
    if (had && had === opening && (!opened || opened.client.isOver)) {
      opening = null;
      ours.clear();
      known.clear();
      listings.clear();
    }
    return (opening ??= (async () => {
      const client = await MtpClient.open(connect());
      const storages = new Map<string, MtpStorage>();
      for (const storage of await client.storages()) {
        const name = plainName(storage.name).replaceAll("/", "-") || "Storage";
        let shown = name;
        for (let nth = 2; storages.has(shown); nth++) shown = `${name} ${String(nth)}`;
        storages.set(shown, storage);
      }
      return { client, storages };
    })());
  };

  const listOf = async ({ client, storage, handle }: Folder): Promise<Entry[]> => {
    const handles = await client.handles(storage.id, handle);
    const missing = handles.filter((each) => !known.has(each));
    if (handle !== null && missing.length >= MANY)
      for (const each of (await client.allIn(handle)) ?? []) known.set(each.handle, each);
    for (const each of missing)
      if (!known.has(each))
        try {
          known.set(each, await client.about(each));
        } catch (error) {
          // It went meanwhile.
          if (client.isOver) throw error;
        }
    return named(handles.flatMap((each) => known.get(each) ?? []));
  };
  const keyOf = ({ storage, handle }: Folder) => `${String(storage.id)} ${String(handle)}`;
  const entriesOf = async (folder: Folder) => {
    const key = keyOf(folder);
    const had = listings.get(key);
    if (had && Date.now() - had.at < FRESH_MS) return had.entries;
    const made = { at: Infinity, entries: listOf(folder) };
    listings.set(key, made);
    try {
      return await made.entries;
    } finally {
      made.at = Date.now();
    }
  };

  /** What is at `path`; null for nothing. */
  const find = async (path: string): Promise<Found> => {
    const { client, storages } = await device();
    const names = path.split("/").filter(Boolean);
    const [only, another] = storages.values();
    // With one storage, the top is that one's.
    const storage = only && !another ? only : storages.get(names.shift() ?? "");
    if (!storage) return path === "/" ? { is: "storages" } : null;
    let folder: Folder = { client, storage, handle: null };
    for (const [i, name] of names.entries()) {
      const entry = (await entriesOf(folder)).find((each) => each.shown === name);
      if (!entry) return null;
      if (!entry.isFolder) {
        if (i < names.length - 1) throw refuse("ENOTDIR", path);
        return { is: "file", client, entry };
      }
      folder = { client, storage, handle: entry.handle };
    }
    return { is: "folder", ...folder };
  };
  const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
  const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

  /** The folder a new `path` goes into. */
  const into = async (path: string): Promise<Folder> => {
    const folder = await find(parentOf(path));
    if (!folder) throw refuse("ENOENT", path);
    if (folder.is === "file") throw refuse("ENOTDIR", path);
    if (folder.is === "storages")
      throw refuse("EACCES", "A file goes into one of the device's storages");
    if (folder.storage.readOnly || !folder.client.can(OP.sendObject))
      throw refuse("EROFS", "Files can only be copied off this device");
    if (nameOf(path).length > 254) throw refuse("ENAMETOOLONG", path);
    return folder;
  };

  const fileFacts = ({ handle, size, modifiedAt }: MtpObject): FileFacts => ({
    kind: "file",
    size,
    modifiedAt,
    ...(ours.has(handle) ? {} : { readOnly: true }),
  });
  const FOLDER_FACTS: FileFacts = { kind: "folder", size: 0, modifiedAt: 0 };

  /** The number of what is at `path`, if it came from here. */
  const own = async (path: string): Promise<{ client: MtpClient; handle: number }> => {
    const found = await find(path);
    if (!found) throw refuse("ENOENT", path);
    const handle =
      found.is === "file" ? found.entry.handle : found.is === "folder" ? found.handle : null;
    if (found.is === "storages" || handle === null || !ours.has(handle)) throw theirs();
    return { client: found.client, handle };
  };
  const forget = (handle: number) => {
    ours.delete(handle);
    known.delete(handle);
    listings.clear();
  };
  const removeOwn = async (path: string) => {
    const { client, handle } = await own(path);
    await client.remove(handle);
    forget(handle);
  };
  const renameTo = async (client: MtpClient, handle: number, name: string) => {
    await client.rename(handle, name);
    known.delete(handle);
    listings.clear();
  };
  const canRename = (client: MtpClient) => client.can(OP.setPropertyValue);

  const staged = stageFiles({
    scratch,
    keepUnsent,
    async load(path, file) {
      const found = await find(path);
      if (found?.is !== "file") throw refuse("ENOENT", path);
      const { client, entry } = found;
      const PART = 1024 * 1024;
      if (!client.canReadParts(entry.size)) {
        const all = await client.readAll(entry.handle);
        if (all.length !== entry.size) throw cutShort();
        await writeAll(file, all, 0);
        return all.length;
      }
      let at = 0;
      while (at < entry.size) {
        const part = await client.readPart(entry.handle, at, Math.min(PART, entry.size - at));
        if (!part.length) throw cutShort();
        await writeAll(file, part, at);
        at += part.length;
      }
      return at;
    },
    async send(path, { name, length, modifiedAt }) {
      if (length > MOST) throw refuse("EFBIG", "A file for the device may have 4 GB at most");
      const { client, storage, handle: folder } = await into(path);
      const room = (await client.storages()).find(({ id }) => id === storage.id);
      if (room?.total && length > room.free)
        throw refuse("ENOSPC", "There is not enough room left on the device");
      // It cannot be written over. The one that is there goes when the new one
      // is; a device that cannot rename has to be rid of it first.
      const old = (await find(path)) && (await own(path)).handle;
      const isAside = old !== null && canRename(client);
      if (old !== null && !isAside) await removeOwn(path);
      const handle = await client.make(
        storage.id,
        folder,
        isAside ? asideOf(nameOf(path)) : nameOf(path),
        {
          length,
          pieces: length
            ? (createReadStream(name, { end: length - 1 }) as AsyncIterable<Uint8Array>)
            : [],
          modifiedAt: modifiedAt ?? Date.now(),
        },
      );
      ours.add(handle);
      listings.clear();
      if (old === null || !isAside) return;
      try {
        await client.remove(old);
      } catch (error) {
        if (!client.isOver)
          await client
            .remove(handle)
            .then(() => {
              forget(handle);
            })
            .catch(() => {});
        throw error;
      }
      forget(old);
      await renameTo(client, handle, nameOf(path));
    },
  });

  const volume: FileVolume = {
    async stat(path) {
      const found = await find(path);
      if (found) return found.is === "file" ? fileFacts(found.entry) : FOLDER_FACTS;
      // (How long it is by now, whoever writes to it is told.)
      return staged.has(path) ? { kind: "file", size: 0, modifiedAt: Date.now() } : null;
    },
    async list(path) {
      const folder = await find(path);
      if (!folder) throw refuse("ENOENT", path);
      if (folder.is === "file") throw refuse("ENOTDIR", path);
      if (folder.is === "storages")
        return Array.from((await device()).storages.keys(), (name) => ({ name, ...FOLDER_FACTS }));
      const entries = await entriesOf(folder);
      const pending = staged
        .paths()
        .filter((each) => parentOf(each) === path)
        .map(nameOf)
        .filter((name) => !entries.some((each) => each.shown === name));
      return [
        ...entries.map((entry) => ({
          name: entry.shown,
          ...(entry.isFolder ? FOLDER_FACTS : fileFacts(entry)),
        })),
        ...pending.map((name) => ({
          name,
          kind: "file" as const,
          size: 0,
          modifiedAt: Date.now(),
        })),
      ];
    },
    async open(path, ways: OpenWays) {
      const found = await find(path);
      if ((found || staged.has(path)) && ways.create === "new") throw refuse("EEXIST", path);
      if (staged.has(path)) return staged.open(path, 0, "there");
      if (!found) {
        if (!ways.create) throw refuse("ENOENT", path);
        await into(path);
        return staged.open(path, 0, "new");
      }
      if (found.is !== "file") throw refuse("EISDIR", path);
      const { client, entry } = found;
      if (ways.write && !ours.has(entry.handle)) throw theirs();
      if (ways.write || !client.canReadParts(entry.size))
        return staged.open(path, entry.size, "there");
      const no = () => Promise.reject(refuse("EBADF", "opened to read"));
      return {
        size: entry.size,
        async read(at, count) {
          if (at >= entry.size) return new Uint8Array(0);
          const part = await client.readPart(entry.handle, at, Math.min(count, entry.size - at));
          // None would be the end of the file to whoever copies it.
          if (!part.length) throw cutShort();
          return part;
        },
        write: no,
        resize: no,
        close: () => Promise.resolve(),
      };
    },
    async makeFolder(path) {
      const { client, storage, handle } = await into(path);
      if (await find(path)) throw refuse("EEXIST", path);
      ours.add(await client.make(storage.id, handle, nameOf(path), null));
      listings.clear();
    },
    async removeFolder(path) {
      const folder = await find(path);
      // It goes with all that is in it: asked anew, and what the device tells
      // nothing of counts, too.
      if (
        folder?.is === "folder" &&
        ((await folder.client.handles(folder.storage.id, folder.handle)).length ||
          staged.paths().some((each) => each.startsWith(`${path}/`)))
      )
        throw refuse("ENOTEMPTY", path);
      await removeOwn(path);
    },
    async remove(path) {
      await staged.keep(path);
      // One that was not sent yet is only here.
      if ((await find(path)) || !staged.has(path)) await removeOwn(path);
      staged.lost(path);
    },
    async rename(from, to, replace) {
      // Programs copy it then, and delete the first.
      if (parentOf(from) !== parentOf(to)) throw refuse("EXDEV", to);
      const there = await find(to);
      if (there && !replace) throw refuse("EEXIST", to);
      if (there && there.is !== "file") throw refuse("EISDIR", to);
      const old = there && (await own(to)).handle;
      if (await find(from)) {
        const { client, handle } = await own(from);
        // The one that is there stays until this one has its name.
        if (old !== null) await renameTo(client, old, asideOf(nameOf(to)));
        try {
          await renameTo(client, handle, nameOf(to));
        } catch (error) {
          if (old !== null && !client.isOver)
            await renameTo(client, old, nameOf(to)).catch(() => {});
          throw error;
        }
        if (old !== null)
          await client.remove(old).then(
            () => {
              forget(old);
            },
            (error: unknown) => {
              console.warn("[yore-mounts] a file that was replaced stays:", String(error));
            },
          );
      }
      // (One that is still here takes the other's place when it is sent.)
      else if (!staged.has(from)) throw refuse("ENOENT", from);
      staged.lost(to);
      staged.moved(from, to);
      listings.clear();
    },
    async space() {
      const { client } = await device();
      const all = await client.storages();
      const sum = (part: (storage: MtpStorage) => number) =>
        all.reduce((had, each) => had + part(each), 0);
      return { total: sum((each) => each.total), free: sum((each) => each.free) };
    },
  };
  const limits: Partial<Limits> = { answer: LIST_MS, list: LIST_MS, change: WHOLE_MS };
  return {
    volume,
    limits,
    async check() {
      const { client, storages } = await device();
      if (storages.size) return;
      client.close();
      throw refuse(
        "EAGAIN",
        "It shows no files yet. Unlock it, and allow this computer to see them. An Android phone asks what the cable is for: choose “File transfer”",
      );
    },
    async close() {
      isClosed = true;
      const opened = await opening?.catch(() => null);
      await opened?.client.end();
    },
  };
}
