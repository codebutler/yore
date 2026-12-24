// Mac OS X 10.6.7 on the disk, for the engine to read, and what a Mac of it
// starts with. Both come from the champagne-root package
// (sdk/system/packages/internal/champagne-root.ts): the system in pieces of 256 KiB,
// each compressed on its own, which the browser reads one by one, and here
// all are fetched and put together to the image they were made of.
import {
  chmod,
  lutimes,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  symlink,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { inflate } from "node:zlib";
import { byteSize } from "../../../../sdk/std/number-format.ts";
import type { ChampagneRoot } from "../../../../sdk/system/packages/internal/champagne-root-channel.ts";

const HEADER = 64;
const ENTRY = 12;
/** So many pieces are written before the disk is told to keep them. */
const KEPT = 256;
const TRIES = 5;
const AGAIN_MS = 2000;
/** What is left free beside the system. */
const SPARE = 512 * 1024 * 1024;

/** What the head of the piece image says. */
export interface PieceHead {
  /** How long a piece is once inflated; the last may be shorter. */
  readonly piece: number;
  readonly count: number;
  /** How long the image is. */
  readonly size: number;
}

const damaged = () => new Error("The download is damaged. Try again later.");
const unanswered = (cause: unknown) =>
  new Error("The server does not answer. Check your connection and try again.", { cause });
const full = (cause?: unknown) =>
  new Error("The disk is full. Delete files to make room.", { cause });

export function readPieceHead(bytes: Uint8Array): PieceHead {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const name = new TextDecoder().decode(bytes.subarray(0, 8));
  const [piece, count] = [view.getUint32(8, true), view.getUint32(12, true)];
  const size = Number(view.getBigUint64(16, true));
  if (name !== "CHPIECE1" || !piece || count !== Math.ceil(size / piece)) throw damaged();
  return { piece, count, size };
}

/** Where each piece is in the file: they follow each other, and the last entry
 *  is where they end. */
export function readPieceTable(bytes: Uint8Array, { count }: PieceHead, end: number): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const starts: number[] = [];
  let next = HEADER + count * ENTRY;
  for (let n = 0; n < count; n++) {
    const at = Number(view.getBigUint64(n * ENTRY, true));
    if (at !== next) throw damaged();
    starts.push(at);
    next = at + view.getUint32(n * ENTRY + 8, true);
  }
  if (next !== end) throw damaged();
  return [...starts, end];
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The bytes from `start` on, up to `end`. */
async function part(get: Fetch, url: string, start: number, end: number, signal: AbortSignal) {
  const response = await get(url, {
    headers: { Range: `bytes=${String(start)}-${String(end - 1)}` },
    signal,
  }).catch((error: unknown) => {
    throw signal.aborted ? error : unanswered(error);
  });
  if (response.status !== 206 || !response.body) throw unanswered(response.status);
  return response;
}

const whole = async (response: Promise<Response>) =>
  new Uint8Array(await (await response).arrayBuffer());

/** Cuts what comes from a server into parts, `lengths` after another. */
export async function* cut(
  coming: AsyncIterable<Uint8Array>,
  lengths: readonly number[],
): AsyncGenerator<Uint8Array> {
  let [n, filled] = [0, 0];
  let now = new Uint8Array(lengths[0] ?? 0);
  for await (const chunk of coming) {
    for (let at = 0; at < chunk.length && n < lengths.length; ) {
      const some = chunk.subarray(at, at + now.length - filled);
      now.set(some, filled);
      at += some.length;
      filled += some.length;
      if (filled < now.length) continue;
      yield now;
      filled = 0;
      now = new Uint8Array(lengths[++n] ?? 0);
    }
  }
  if (n < lengths.length) throw unanswered("the connection ended");
}

/** A disk that is full may take a part of what it is given. */
async function writeWhole(file: FileHandle, bytes: Uint8Array, at: number): Promise<void> {
  for (let done = 0; done < bytes.length; ) {
    const { bytesWritten } = await file
      .write(bytes, done, bytes.length - done, at + done)
      .catch((error: unknown) => {
        throw (error as { code?: unknown } | null)?.code === "ENOSPC" ? full(error) : error;
      });
    if (!bytesWritten) throw full();
    done += bytesWritten;
  }
}

export interface SystemFiles {
  /** The image. */
  readonly image: string;
  /** What a new Mac's disk has on it, `makeMac`'s. */
  readonly seed: string;
}

const isThere = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** The system in `folder`, or null while it is not there whole. */
export async function installedSystem(folder: string): Promise<SystemFiles | null> {
  const found = { image: join(folder, "system.img"), seed: join(folder, "seed.json") };
  // The seed is written last.
  return (await isThere(found.seed)) && (await isThere(found.image)) ? found : null;
}

export interface FetchSystemOptions {
  /** How much of it is there, 0 to 1. */
  readonly progress: (part: number) => void;
  readonly signal: AbortSignal;
  readonly get?: Fetch;
}

/** How much room the system takes. */
export async function systemSize(
  root: ChampagneRoot,
  signal: AbortSignal,
  get: Fetch = fetch,
): Promise<number> {
  return readPieceHead(await whole(part(get, root.url, 0, HEADER, signal))).size;
}

/** Fetches the system to `folder`. What an earlier try left there is gone on
 *  with. */
export async function fetchSystem(
  root: ChampagneRoot,
  folder: string,
  { progress, signal, get = fetch }: FetchSystemOptions,
): Promise<void> {
  if (!root.seed) throw damaged();
  await mkdir(folder, { recursive: true });
  const { url, bytes } = root;
  const head = readPieceHead(await whole(part(get, url, 0, HEADER, signal)));
  const table = await whole(part(get, url, HEADER, HEADER + head.count * ENTRY, signal));
  const starts = readPieceTable(table, head, bytes);
  const seed = await get(root.seed, { signal });
  if (!seed.ok) throw unanswered(seed.status);
  const seedText = await seed.text();
  readSeed(seedText);

  // Its name says which image it is a part of.
  const partial = join(folder, `${root.cache}.part`);
  for (const name of await readdir(folder))
    if (name.endsWith(".part") && join(folder, name) !== partial) await rm(join(folder, name));
  const file = await open(partial, (await isThere(partial)) ? "r+" : "w+");
  try {
    // What the disk was not told to keep may be lost.
    const kept = Math.floor((await file.stat()).size / head.piece / KEPT) - 1;
    let done = Math.max(0, kept) * KEPT;
    const { bavail, bsize } = await statfs(folder);
    const needed = head.size - done * head.piece;
    if (bavail * bsize < needed + SPARE)
      throw new Error(
        `It needs ${byteSize(needed + SPARE)}, and ${byteSize(bavail * bsize)} are free. Delete files to make room.`,
      );
    for (let tries = 0; done < head.count; ) {
      const before = done;
      try {
        const response = await part(get, url, starts[done] ?? 0, bytes, signal);
        const lengths = starts.slice(done, -1).map((at, n) => (starts[done + n + 1] ?? 0) - at);
        for await (const packed of cut(response.body as AsyncIterable<Uint8Array>, lengths)) {
          // It knows by a sum whether they are the bytes that were packed.
          const raw = await promisify(inflate)(packed);
          const at = done * head.piece;
          if (raw.length !== Math.min(head.piece, head.size - at)) throw damaged();
          await writeWhole(file, raw, at);
          progress(++done / head.count);
          if (done % KEPT === 0) await file.datasync();
        }
      } catch (error) {
        tries = done > before ? 1 : tries + 1;
        if (signal.aborted || tries >= TRIES) throw error;
        await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
      }
    }
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(partial, join(folder, "system.img"));
  await writeFile(join(folder, "seed.json.new"), seedText);
  await rename(join(folder, "seed.json.new"), join(folder, "seed.json"));
}

/** A path on the Mac's disk, its rights, when it was changed (ms), and what it
 *  is: a file's bytes in base64, a link, or null for a folder. */
type SeedEntry = readonly [string, number, number, string | { readonly link: string } | null];

function isSeedEntry(value: unknown): value is SeedEntry {
  if (!Array.isArray(value)) return false;
  const [path, mode, changed, what] = value as unknown[];
  return (
    typeof path === "string" &&
    path.startsWith("/") &&
    !path
      .slice(1)
      .split("/")
      .some((name) => ["", ".", ".."].includes(name)) &&
    typeof mode === "number" &&
    typeof changed === "number" &&
    (what === null ||
      typeof what === "string" ||
      (typeof what === "object" && typeof (what as { link?: unknown }).link === "string"))
  );
}

/** What `text` says a new Mac's disk has on it, each after the folder it is in. */
export function readSeed(text: string): readonly SeedEntry[] {
  const wrong = damaged();
  const list: unknown = JSON.parse(text);
  if (!Array.isArray(list)) throw wrong;
  const folders = new Set(["/"]);
  const paths = new Set(folders);
  return list.map((entry: unknown) => {
    // Nothing is written through a link: neither one on the way, nor one that was
    // there under the same path.
    if (!isSeedEntry(entry) || !folders.has(dirname(entry[0])) || paths.has(entry[0])) throw wrong;
    paths.add(entry[0]);
    if (entry[3] === null) folders.add(entry[0]);
    return entry;
  });
}

/** Makes the folder of a new Mac's disk, if it is not there: the caches a Mac
 *  makes when it first starts are in it already. */
export async function makeMac(folder: string, seed: string): Promise<void> {
  if (await isThere(folder)) return;
  const made = `${folder}.new`;
  await rm(made, { recursive: true, force: true });
  await mkdir(made, { recursive: true });
  const all = readSeed(await readFile(seed, "utf8"));
  for (const [path, , , what] of all) {
    const at = made + path;
    if (what === null) await mkdir(at);
    // `wx`: only where there is nothing, not even a link.
    else if (typeof what === "string")
      await writeFile(at, Buffer.from(what, "base64"), { flag: "wx" });
    else await symlink(what.link, at);
  }
  // Last, and what is in a folder before it: its own time changes with that.
  for (const [path, mode, changed, what] of [...all].reverse()) {
    const at = made + path;
    if (what === null || typeof what === "string") await chmod(at, mode & 0o777);
    await lutimes(at, changed / 1000, changed / 1000);
  }
  await rename(made, folder);
}
