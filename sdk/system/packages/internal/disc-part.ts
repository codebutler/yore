// A disc's download on a computer whose files are its own: written to a file
// beside the installed one as it comes, checked there, and given its name
// once it is right, so a disc of any size is never held in memory.

import type { FileEntry, FileWriter } from "../../files.ts";
import type { PieceSource } from "./verify.ts";

/** What of the file system it uses. */
export interface DiscPartFiles {
  storageQuotaShortfall(bytes: number): Promise<string | null>;
  openWrite(path: string): Promise<FileWriter>;
  openReadSource(path: string): Promise<Blob | PieceSource>;
  move(from: string, to: string, opts: { overwrite: true }): Promise<unknown>;
  remove(path: string): Promise<unknown>;
  list(folder: string): Promise<readonly FileEntry[]>;
}

const SUFFIX = ".part";
const DAY_MS = 24 * 60 * 60 * 1000;
/** Bytes gathered before they are written. */
const WRITE_BYTES = 4 * 1024 * 1024;

/** Removes downloads a program that ended left behind: one still being
 *  written changes all the time. */
async function sweep(files: DiscPartFiles, folder: string, now: number): Promise<void> {
  for (const entry of await files.list(folder))
    if (entry.path?.endsWith(SUFFIX) && now - Number(entry.modifiedAt) > DAY_MS)
      await files.remove(entry.path).catch(() => {});
}

export async function downloadToPart(
  files: DiscPartFiles,
  {
    url,
    path,
    folder,
    bytes,
    fetchImpl,
    signal,
    progress,
    now,
  }: {
    readonly url: string;
    /** Where the disc is going to be. */
    readonly path: string;
    readonly folder: string;
    readonly bytes: number;
    readonly fetchImpl: typeof fetch;
    readonly signal: AbortSignal;
    readonly progress: (loaded: number) => void;
    readonly now: number;
  },
): Promise<{
  /** The file's content, read from the disk a piece at a time. */
  readonly content: Blob | PieceSource;
  /** Gives it its name, over the disc that had it. */
  keep(): Promise<void>;
  /** Removes it, unless it was kept. */
  discard(): Promise<void>;
}> {
  const shortfall = await files.storageQuotaShortfall(bytes);
  if (shortfall) throw new Error(shortfall);
  await sweep(files, folder, now).catch(() => {});
  const response = await fetchImpl(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
  if (!response.body) throw new Error("Response has no body");
  const part = `${path}.${crypto.randomUUID().slice(0, 8)}${SUFFIX}`;
  let there = true;
  const discard = async () => {
    if (!there) return;
    there = false;
    await files.remove(part).catch(() => {});
  };
  const reader = response.body.getReader();
  try {
    const writer = await files.openWrite(part);
    try {
      let gathered: Uint8Array<ArrayBuffer>[] = [];
      let size = 0;
      let loaded = 0;
      const flush = async () => {
        if (size) await writer.write(new Blob(gathered));
        gathered = [];
        size = 0;
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        signal.throwIfAborted();
        gathered.push(value);
        size += value.length;
        loaded += value.length;
        // No more is written than was asked for, whatever the server sends.
        if (bytes > 0 && loaded > bytes) throw new Error("The download is longer than expected");
        if (size >= WRITE_BYTES) await flush();
        progress(loaded);
      }
      await flush();
    } finally {
      await writer.close();
    }
    return {
      content: await files.openReadSource(part),
      keep: async () => {
        await files.move(part, path, { overwrite: true });
        there = false;
      },
      discard,
    };
  } catch (error) {
    await reader.cancel().catch(() => {});
    await discard();
    throw error;
  }
}
