// The neighbors' shared folders as files: a folder for each neighbor on
// YoreNet, in it the folders they share, or a note that says why it cannot be
// used. Reads ask the neighbor for the part
// that is wanted, a little ahead of a program that reads on; a new file goes
// to them once it is written, a long one in pieces.
import type {
  FuseEntry,
  FuseVolume,
  WrittenFile,
} from "../../../sdk/platform/native/linux/fuse/server.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import { bytesToBase64 } from "../../../sdk/std/internal/base64.ts";
import { mimeForName } from "../../../sdk/system/files/internal/mime.ts";
import type { openPut, thumbnail } from "../../../sdk/system/neighbors/internal/client.ts";
import {
  MAX_BYTES,
  MAX_FILE_BYTES,
  MAX_PART_BYTES,
} from "../../../sdk/system/neighbors/internal/protocol.ts";
import {
  bodyToBytes,
  buildNeighborDirectoryMap,
  type NetFsProxyEntry,
  type NetFsProxyFacade,
} from "../../../sdk/system/neighbors/internal/proxy-vfs.ts";

export interface NeighborFiles extends NetFsProxyFacade {
  /** Null from a neighbor that can only give files whole. */
  readPart(pubkey: string, path: string, at: number, count: number): Promise<Uint8Array | null>;
  /** Begins a new file that is sent in pieces; null when that neighbor takes
   *  files only whole. */
  readonly openPut: typeof openPut;
  /** The small picture that neighbor makes of a file. */
  readonly thumbnail: typeof thumbnail;
  /** Who is there and cannot be used, for a short reason and a longer one. */
  unusable(): { hostname: string; pubkey: string; label: string; reason: string }[];
}

/** How much read-ahead is kept, and how far ahead of a reader it goes. */
const KEPT_PARTS = 64;
const PARTS_AHEAD = 3;

/** Another computer's name for something, as a file name here. */
const fileName = (name: string): string => {
  // eslint-disable-next-line no-control-regex -- a name is what others typed
  const safe = name.replace(/[/\0-\x1f\x7f]/g, "-").trim();
  return safe === "" || safe === "." || safe === ".." ? "-" : safe;
};

/** Names each of `items`, telling the ones called the same apart. */
function named<T>(items: Iterable<readonly [string, T]>, other: (item: T) => string) {
  const out = new Map<string, T>();
  for (const [name, item] of items) {
    const safe = fileName(name);
    let own = out.has(safe) ? `${safe} (${fileName(other(item))})` : safe;
    while (out.has(own)) own += "'";
    out.set(own, item);
  }
  return out;
}

const isFolder = (entry: NetFsProxyEntry) => entry.type === "folder";

/** The longest file that is looked through for whether it is text: a neighbor
 *  whose Home is a browser's keeps a text as one. */
const MAX_WORDS_BYTES = 32 * 1024 * 1024;
/** How much of a new file is in memory at once. */
const PIECE_BYTES = 4 * MAX_PART_BYTES;
const AS_BYTES = "data:application/octet-stream;base64,";

async function* piecesOf(file: WrittenFile) {
  for (let at = 0; at < file.length; ) {
    const bytes = await file.read(at, Math.min(PIECE_BYTES, file.length - at));
    if (!bytes.length) throw new YoreError("the file to send ended early", "EIO");
    yield { at, bytes };
    at += bytes.length;
  }
}

/** Whether it is text. What begins as a data address is sent as bytes: as text
 *  it would be taken for what the address holds. */
async function isText(file: WrittenFile): Promise<boolean> {
  if (file.length > MAX_WORDS_BYTES) return false;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  try {
    for await (const { at, bytes } of piecesOf(file)) {
      const words = decoder.decode(bytes, { stream: true });
      if (words.includes("\0") || (at === 0 && words.startsWith("data:"))) return false;
    }
    decoder.decode();
    return true;
  } catch (error) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}

/** The neighbors that proved their key, each by its folder's name. */
export const neighborFolders = (files: NetFsProxyFacade) =>
  named(buildNeighborDirectoryMap(files), (peer) => peer.pubkey.slice(0, 8));

export interface NeighborsVolume extends FuseVolume {
  /** The small picture of the file at `path`, for a `px` square, which its owner
   *  makes: the file itself is not read. Null when it has none; rejects when
   *  there is no answer now. */
  readonly picture: (path: string, px: number, signal: AbortSignal) => Promise<Blob | null>;
}

export function neighborsVolume(files: NeighborFiles): NeighborsVolume {
  const parts = new Map<string, Promise<Uint8Array | null>>();

  const neighbors = () => neighborFolders(files);
  /** The folders of those that cannot be used, each with the one note in it. */
  const notes = () => {
    const taken = neighbors();
    const out = new Map<string, { file: string; text: Uint8Array }>();
    for (const { hostname, pubkey, label, reason } of files.unusable()) {
      const name = fileName(hostname);
      out.set(taken.has(name) || out.has(name) ? `${name} (${pubkey.slice(0, 8)})` : name, {
        file: `${label}.txt`,
        text: new TextEncoder().encode(`${reason}\n`),
      });
    }
    return out;
  };
  /** None from one that is here and does not share: it says so as if it were
   *  not here. */
  const shared = async (pubkey: string) => {
    try {
      return await files.list(pubkey, "/");
    } catch (error) {
      const isHere = [...neighbors().values()].some((peer) => peer.pubkey === pubkey);
      if (isHere && (error as { code?: unknown }).code === "EOFFLINE") return [];
      throw error;
    }
  };
  const shares = async (pubkey: string) =>
    named(
      (await shared(pubkey)).map((share) => [share.name, share] as const),
      (share) => share.path.slice(1),
    );

  /** Whose `path` is, and what they call it: "/" is all they share. */
  async function placeOf(path: string): Promise<{ pubkey: string; remote: string; share: string }> {
    const [neighbor = "", share, ...rest] = path.slice(1).split("/");
    const peer = neighbors().get(neighbor);
    if (!peer) throw new YoreError(path, "ENOENT");
    if (share === undefined) return { pubkey: peer.pubkey, remote: "/", share: "/" };
    const root = (await shares(peer.pubkey)).get(share);
    if (!root) throw new YoreError(path, "ENOENT");
    return {
      pubkey: peer.pubkey,
      share: root.path,
      remote: rest.length ? `${root.path}/${rest.join("/")}` : root.path,
    };
  }

  const entryOf = (entry: NetFsProxyEntry, isShare: boolean): FuseEntry => ({
    folder: isFolder(entry),
    size: entry.size ?? null,
    modifiedAt: entry.modifiedAt ?? 0,
    ...(isShare ? { takesFiles: true } : {}),
  });

  /** An alias leads to another place on their computer: nothing is there. */
  const shown = (entries: NetFsProxyEntry[]) => entries.filter((entry) => entry.type !== "alias");

  async function entryAt(path: string) {
    const place = await placeOf(path);
    const parent = place.remote.slice(0, place.remote.lastIndexOf("/")) || "/";
    // From the folder's listing, which is kept a few seconds: a program that
    // looks at every file of a folder asks its owner once.
    const siblings = await files.list(place.pubkey, place.remote === place.share ? "/" : parent);
    const entry = shown(siblings).find((each) => each.path === place.remote);
    return { place, entry };
  }

  function part(key: string, pubkey: string, path: string, index: number) {
    const id = `${key}#${String(index)}`;
    let held = parts.get(id);
    if (held) parts.delete(id);
    else {
      held = files.readPart(pubkey, path, index * MAX_PART_BYTES, MAX_PART_BYTES);
      held.catch(() => {
        parts.delete(id);
      });
    }
    parts.set(id, held);
    for (const oldest of parts.keys()) {
      if (parts.size <= KEPT_PARTS) break;
      parts.delete(oldest);
    }
    return held;
  }

  return {
    longest: MAX_FILE_BYTES,

    async stat(path) {
      if (path === "/") return { folder: true, size: 0, modifiedAt: 0 };
      const [neighbor = "", share, ...rest] = path.slice(1).split("/");
      const note = notes().get(neighbor);
      if (note && share !== undefined)
        return share === note.file && !rest.length
          ? { folder: false, size: note.text.length, modifiedAt: 0 }
          : null;
      if (note) return { folder: true, size: 0, modifiedAt: 0 };
      if (share === undefined)
        return neighbors().has(neighbor) ? { folder: true, size: 0, modifiedAt: 0 } : null;
      try {
        const { place, entry } = await entryAt(path);
        return entry ? entryOf(entry, place.remote === place.share) : null;
      } catch (error) {
        if ((error as { code?: unknown }).code === "ENOENT") return null;
        throw error;
      }
    },

    async list(path) {
      if (path === "/") {
        await files.ensureNetwork?.();
        return [...neighbors().keys(), ...notes().keys()].map((name) => ({
          name,
          folder: true,
          size: 0,
          modifiedAt: 0,
        }));
      }
      const note = notes().get(path.slice(1));
      if (note) return [{ name: note.file, folder: false, size: note.text.length, modifiedAt: 0 }];
      const { pubkey, remote } = await placeOf(path);
      if (remote === "/")
        return [...(await shares(pubkey))].map(([name, share]) => ({
          name,
          ...entryOf(share, true),
        }));
      return shown(await files.list(pubkey, remote)).map((entry) => ({
        name: entry.name,
        ...entryOf(entry, false),
      }));
    },

    async read(path, at, count) {
      const [neighbor = "", file] = path.slice(1).split("/");
      const note = notes().get(neighbor);
      if (note && file === note.file) return note.text.subarray(at, at + count);
      const { place, entry } = await entryAt(path);
      if (!entry) throw new YoreError(path, "ENOENT");
      if (isFolder(entry)) throw new YoreError(path, "EISDIR");
      const { pubkey, remote } = place;
      const size = entry.size;
      if (size !== undefined) {
        const key = `${pubkey}${remote}@${String(entry.modifiedAt)}:${String(size)}`;
        const end = Math.min(at + count, size);
        const [first, last] = [
          Math.floor(at / MAX_PART_BYTES),
          Math.floor((end - 1) / MAX_PART_BYTES),
        ];
        if (end <= at) return new Uint8Array(0);
        const wanted = [];
        for (let index = first; index <= last; index++)
          wanted.push(part(key, pubkey, remote, index));
        // Whoever read the part before this one will want the next.
        if (first === 0 || parts.has(`${key}#${String(first - 1)}`))
          for (let next = last + 1; next <= last + PARTS_AHEAD; next++)
            if (next * MAX_PART_BYTES < size) part(key, pubkey, remote, next).catch(() => {});
        const got = await Promise.all(wanted);
        if (got.every((bytes) => bytes !== null)) {
          const out = new Uint8Array(end - at);
          let length = 0;
          for (const [i, bytes] of got.entries()) {
            const from = (first + i) * MAX_PART_BYTES;
            const piece = bytes.subarray(Math.max(0, at - from), Math.max(0, end - from));
            out.set(piece, length);
            length += piece.length;
            // It ends sooner than it said: nothing follows.
            if (bytes.length < MAX_PART_BYTES) break;
          }
          return out.subarray(0, length);
        }
      }
      const { bytes } = bodyToBytes((await files.read(pubkey, remote))?.body);
      return bytes.subarray(at, at + count);
    },

    async picture(path, px, signal) {
      const [neighbor = "", share, ...rest] = path.slice(1).split("/");
      if (share === undefined || !rest.length || notes().has(neighbor)) return null;
      const { place, entry } = await entryAt(path);
      if (!entry || isFolder(entry)) return null;
      // As its owner has it, not as a program here was told: the picture is kept
      // for that version.
      const { type, modifiedAt, size } = entry;
      return files.thumbnail(place.pubkey, place.remote, {
        type,
        ...(modifiedAt === undefined ? {} : { modifiedAt }),
        ...(size === undefined ? {} : { size }),
        px,
        signal,
      });
    },

    async create(path, file) {
      const { pubkey, share, remote } = await placeOf(path);
      // Neighbors take files in a folder they share, and not in one of its.
      if (remote === "/" || remote.slice(0, remote.lastIndexOf("/")) !== share)
        throw new YoreError(path, "EROFS");
      const text = await isText(file);
      const type = text ? "page" : "file";
      const inOne = text ? file.length : AS_BYTES.length + 4 * Math.ceil(file.length / 3);
      if (inOne <= MAX_BYTES) {
        const bytes = await file.read(0, file.length);
        const body = text
          ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
          : `${AS_BYTES}${bytesToBase64(bytes)}`;
        await files.write(pubkey, remote, { type, body });
        return;
      }
      const put = await files.openPut(pubkey, remote, {
        type,
        mime: mimeForName(path),
        ...(text ? { text } : {}),
        size: file.length,
      });
      if (!put) throw new YoreError(`${path}: that computer takes 1 MB at most`, "EFBIG");
      try {
        for await (const { at, bytes } of piecesOf(file)) await put.piece(at, bytes);
        if ((await put.end(file.length)) !== file.length)
          throw new YoreError(`${path} did not arrive whole`, "EIO");
      } catch (error) {
        await put.drop().catch(() => {});
        throw error;
      }
    },
  };
}
