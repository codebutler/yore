import * as defaultVfs from "../../sdk/system/files.ts";
import type { FileEntry, FileRecord, FileWriter, OpenWriteOpts } from "../../sdk/system/files.ts";

// Wire's partial-download state, stored under the Wire app data folder
// (`${appDataFolder("wire")}/partials/<encodedReqId>/`):
//   meta.json  — peer/source/hash/size metadata (no versioning)
//   data.bin   — partial bytes streamed incrementally via `vfs.openWrite`
//
// Growing partial bytes through `vfs.openWrite` avoids rewriting earlier bytes
// on every checkpoint and keeps large partial downloads out of program
// databases / IndexedDB.

export interface WirePartialMeta {
  reqId: string;
  peerPubkey: string;
  /** Whether the bytes are from a computer that had proven to be `peerPubkey`'s. */
  proven: boolean;
  peerScreenName: string;
  sourcePath: string;
  name: string;
  hash: string;
  expectedSize: number;
  receivedBytes: number;
  updatedAt: number;
}

export interface WirePartialRecord extends WirePartialMeta {
  blob: Blob;
}

export type WirePartialStreamMeta = Omit<WirePartialMeta, "receivedBytes" | "updatedAt">;

export interface WirePartialWriter {
  readonly reqId: string;
  readonly receivedBytes: number;
  write(chunk: BufferSource | Blob): Promise<void>;
  truncate(size: number): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export type PartialWriteRecord = FileRecord & {
  blob?: Blob;
  origName?: string;
  versioning?: boolean;
};

export interface PartialsVfs {
  appDataFolder(id: string): string;
  stat(path: string): Promise<FileEntry | null>;
  mkdir(path: string): Promise<FileEntry>;
  list(path: string): Promise<FileEntry[]>;
  write(path: string, record: PartialWriteRecord): Promise<FileEntry>;
  openWrite(path: string, opts?: OpenWriteOpts): Promise<FileWriter>;
  readBlob(path: string): Promise<Blob>;
  remove(path: string): Promise<void>;
}

export interface WirePartialsStore {
  partialsDir(): string;
  partialDir(reqId: string): string;
  openStream(meta: WirePartialStreamMeta, opts?: { append?: boolean }): Promise<WirePartialWriter>;
  put(record: WirePartialRecord): Promise<void>;
  get(reqId: string): Promise<WirePartialRecord | null>;
  remove(reqId: string): Promise<void>;
  all(): Promise<WirePartialRecord[]>;
}

const PARTIALS_SUBDIR = "partials";
const META_FILE = "meta.json";
const DATA_FILE = "data.bin";

/** Encode a `reqId` into a single, collision-free, path-safe folder name. */
export function partialDirName(reqId: string): string {
  if (!reqId) throw new RangeError("Wire partial reqId must not be empty");
  return encodeURIComponent(reqId).replace(/\./g, "%2E");
}

/** `proven` is missing from what an older Wire kept. */
type StoredPartialMeta = Omit<WirePartialMeta, "proven"> & { proven?: unknown };

function isWirePartialMeta(value: unknown): value is StoredPartialMeta {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.reqId === "string" &&
    r.reqId.length > 0 &&
    typeof r.peerPubkey === "string" &&
    typeof r.peerScreenName === "string" &&
    typeof r.sourcePath === "string" &&
    typeof r.name === "string" &&
    typeof r.hash === "string" &&
    typeof r.expectedSize === "number" &&
    typeof r.receivedBytes === "number" &&
    typeof r.updatedAt === "number"
  );
}

function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? error.code : undefined;
  if (code === "ENOENT") return true;
  const message = "message" in error ? error.message : undefined;
  return typeof message === "string" && message.includes("ENOENT");
}

async function mkdirp(fs: PartialsVfs, dir: string): Promise<void> {
  const parts = dir.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur += "/" + part;
    if (!(await fs.stat(cur))) await fs.mkdir(cur);
  }
}

async function writeMeta(fs: PartialsVfs, path: string, meta: WirePartialMeta): Promise<void> {
  const blob = new Blob([JSON.stringify(meta)], { type: "application/json" });
  await fs.write(path, {
    type: "file",
    blob,
    mime: "application/json",
    size: blob.size,
    origName: META_FILE,
    versioning: false,
  });
}

async function readRecordFromDir(fs: PartialsVfs, dir: string): Promise<WirePartialRecord | null> {
  const metaPath = `${dir}/${META_FILE}`;
  const dataPath = `${dir}/${DATA_FILE}`;
  if (!(await fs.stat(metaPath)) || !(await fs.stat(dataPath))) return null;
  let parsed: unknown;
  try {
    const text = await (await fs.readBlob(metaPath)).text();
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isWirePartialMeta(parsed)) return null;
  let blob: Blob;
  try {
    blob = await fs.readBlob(dataPath);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  return {
    ...parsed,
    proven: parsed.proven === true,
    receivedBytes: blob.size,
    blob,
  };
}

export function createPartialsStore(fs: PartialsVfs = defaultVfs): WirePartialsStore {
  const partialsDir = () => `${fs.appDataFolder("wire")}/${PARTIALS_SUBDIR}`;
  const partialDir = (reqId: string) => `${partialsDir()}/${partialDirName(reqId)}`;

  async function openStream(
    meta: WirePartialStreamMeta,
    opts: { append?: boolean } = {},
  ): Promise<WirePartialWriter> {
    const dir = partialDir(meta.reqId);
    const metaPath = `${dir}/${META_FILE}`;
    const dataPath = `${dir}/${DATA_FILE}`;
    await mkdirp(fs, dir);
    const existing = opts.append ? await fs.stat(dataPath) : null;
    const writer = await fs.openWrite(dataPath, {
      append: Boolean(existing),
      mime: "application/octet-stream",
      versioning: false,
    });
    const persistMeta = () =>
      writeMeta(fs, metaPath, {
        ...meta,
        receivedBytes: writer.size,
        updatedAt: Date.now(),
      });
    try {
      await persistMeta();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
    return {
      reqId: meta.reqId,
      get receivedBytes() {
        return writer.size;
      },
      async write(chunk: BufferSource | Blob) {
        await writer.write(chunk);
        await persistMeta();
      },
      async truncate(size: number) {
        await writer.truncate(size);
        await persistMeta();
      },
      async close() {
        await writer.close();
        await persistMeta();
      },
      async abort() {
        await writer.abort();
      },
    };
  }

  async function put(record: WirePartialRecord): Promise<void> {
    const dir = partialDir(record.reqId);
    const metaPath = `${dir}/${META_FILE}`;
    const dataPath = `${dir}/${DATA_FILE}`;
    await mkdirp(fs, dir);

    const existing = await fs.stat(dataPath);
    const useAppend = Boolean(existing) && record.blob.size > 0;
    const writer = await fs.openWrite(dataPath, {
      append: useAppend,
      mime: "application/octet-stream",
      versioning: false,
    });
    try {
      if (useAppend) {
        if (record.blob.size > writer.size) {
          await writer.write(record.blob.slice(writer.size));
        } else if (record.blob.size < writer.size) {
          await writer.truncate(0);
          await writer.write(record.blob);
        }
      } else if (record.blob.size > 0) {
        await writer.write(record.blob);
      }
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }

    await writeMeta(fs, metaPath, {
      reqId: record.reqId,
      peerPubkey: record.peerPubkey,
      proven: record.proven,
      peerScreenName: record.peerScreenName,
      sourcePath: record.sourcePath,
      name: record.name,
      hash: record.hash,
      expectedSize: record.expectedSize,
      receivedBytes: record.blob.size,
      updatedAt: record.updatedAt,
    });
  }

  async function get(reqId: string): Promise<WirePartialRecord | null> {
    return readRecordFromDir(fs, partialDir(reqId));
  }

  async function remove(reqId: string): Promise<void> {
    const dir = partialDir(reqId);
    if (!(await fs.stat(dir))) return;
    try {
      await fs.remove(dir);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  async function all(): Promise<WirePartialRecord[]> {
    const base = partialsDir();
    if (!(await fs.stat(base))) return [];
    const entries = await fs.list(base).catch(() => []);
    const out: WirePartialRecord[] = [];
    for (const entry of entries) {
      if (entry.type !== "folder" || !entry.name) continue;
      const record = await readRecordFromDir(fs, `${base}/${entry.name}`);
      if (record) out.push(record);
    }
    return out;
  }

  return { partialsDir, partialDir, openStream, put, get, remove, all };
}

const defaultStore = createPartialsStore();

export function openStream(
  meta: WirePartialStreamMeta,
  opts?: { append?: boolean },
): Promise<WirePartialWriter> {
  return defaultStore.openStream(meta, opts);
}

export function put(record: WirePartialRecord): Promise<void> {
  return defaultStore.put(record);
}

export function get(reqId: string): Promise<WirePartialRecord | null> {
  return defaultStore.get(reqId);
}

export function remove(reqId: string): Promise<void> {
  return defaultStore.remove(reqId);
}

export function all(): Promise<WirePartialRecord[]> {
  return defaultStore.all();
}
