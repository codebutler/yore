// Writing an archive's files into a folder: where each one lands, and the VFS
// record it becomes. Loaded on the first extraction (it brings in the import
// classifier). No dialogs: the caller tells the user.

import { isWritablePath, mkdir, stat, uniqueName } from "../../../system/files.ts";
import { writeImportedRecord, type WriteRecord } from "../../../system/files/import.ts";
import { recordForFile } from "../../../system/files/ingest.ts";
import { YoreError } from "../../../std/errors.ts";
import type { ArchiveEntry, ArchiveExtraction, ArchiveProgress } from "../../archive.ts";
import { isRealOsType } from "./entry-type.ts";

/** One extraction: the files, how to read them, and who hears of it. */
export interface ExtractJob {
  readonly entries: readonly ArchiveEntry[];
  read(path: string): Promise<Uint8Array<ArrayBuffer>>;
  resourceFork(path: string): Promise<Uint8Array<ArrayBuffer> | null>;
  /** Refuse the job before anything is written (a missing password). */
  check(): Promise<void>;
  /** Rejects for a place the program that extracts may not write to. */
  admit(path: string): Promise<void>;
  /** Stops the job between two files. */
  readonly signal: AbortSignal;
  readonly onProgress?: ((progress: ArchiveProgress) => void | Promise<void>) | undefined;
}

/** The files an extraction writes to: the desktop's, or a test's. */
export interface ExtractTarget {
  /** What is at `path`: "folder", a file's type, or null when nothing is. */
  typeAt(path: string): Promise<string | null>;
  isWritable(path: string): boolean;
  mkdir(path: string): Promise<unknown>;
  /** `name`, or a name like it that nothing in `folder` has. */
  uniqueName(folder: string, name: string): Promise<string>;
  /** Makes ready to store an entry's file, and answers what stores it at a path. */
  prepare(
    entry: ArchiveEntry,
    file: File,
    resourceFork: ExtractJob["resourceFork"],
  ): Promise<(path: string) => Promise<unknown>>;
}

const DESKTOP: ExtractTarget = {
  typeAt: async (path) => (await stat(path))?.type ?? null,
  isWritable: isWritablePath,
  mkdir,
  uniqueName,
  prepare: async (entry, file, resourceFork) => {
    const record = await recordFor(entry, file, resourceFork);
    return (path) => writeImportedRecord(path, record);
  },
};

const join = (folder: string, name: string): string =>
  folder === "/" ? `/${name}` : `${folder}/${name}`;

/** Where an entry's path leads inside the folder it is extracted to, or null
 *  for one that would climb out of it (`../../x`). An absolute path loses its
 *  root, so it lands inside like any other. */
export function safeSegments(path: string): string[] | null {
  const parts = path.split("/").filter((part) => part && part !== ".");
  return parts.length && !parts.includes("..") ? parts : null;
}

/** The names at the top of the archive: files there, and the first folder of
 *  everything else. */
export function topLevelNames(entries: readonly ArchiveEntry[]): string[] {
  const names = new Set<string>();
  for (const entry of entries) {
    const first = safeSegments(entry.path)?.[0];
    if (first !== undefined) names.add(first);
  }
  return [...names];
}

/** The folder made for an archive's files: its name without the extension. */
export function folderNameFor(archivePath: string): string {
  const name = archivePath.slice(archivePath.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
  return /^\.*$/.test(name) ? "archive" : name;
}

async function openFolder(path: string, target: ExtractTarget): Promise<string> {
  const folder = path.replace(/\/+$/, "") || "/";
  const type = await target.typeAt(folder);
  if (type === null) throw new YoreError(`No folder "${folder}".`, "ENOENT");
  if (type !== "folder") throw new YoreError(`"${folder}" is not a folder.`, "ENOTDIR");
  if (!target.isWritable(folder)) throw new YoreError(`"${folder}" is read-only.`, "EROFS");
  return folder;
}

/** The record an entry is stored as. One with a resource fork is a classic Mac
 *  file, both forks in one record, which Executor opens; every other file is
 *  classified like one dropped on the desktop. */
export async function recordFor(
  entry: ArchiveEntry,
  file: File,
  resourceFork: ExtractJob["resourceFork"],
): Promise<WriteRecord> {
  const { mac } = entry;
  const fork = mac?.rsrcLen ? await resourceFork(entry.path) : null;
  const record: WriteRecord = fork?.length
    ? {
        type: "file",
        kind: null,
        mime: "application/octet-stream",
        blob: file,
        size: file.size,
        origName: entry.name,
        creator: "executor",
        forks: { rsrc: new Blob([fork]) },
        ...(mac?.type === "APPL" ? { icon: "px-apple" } : {}),
      }
    : (await recordForFile(file)).record;
  if (mac) {
    if (isRealOsType(mac.type)) record.macType = mac.type;
    if (isRealOsType(mac.creator)) record.macCreator = mac.creator;
    if (mac.finderFlags) record.finderFlags = mac.finderFlags;
  }
  return record;
}

/** Write every entry of the job under `root`, where `place` says. */
async function writeAll(
  root: string,
  job: ExtractJob,
  target: ExtractTarget,
  place: (segments: string[]) => string[] = (segments) => segments,
): Promise<ArchiveExtraction> {
  const total = job.entries.length;
  const made = new Set([root]);
  const stopped = (): boolean => job.signal.aborted;
  let extracted = 0;
  let failed = 0;
  for (const entry of job.entries) {
    if (stopped()) break;
    try {
      const inside = safeSegments(entry.path);
      if (!inside) throw new YoreError(`"${entry.path}" leads out of the folder.`, "UNSAFE_PATH");
      const file = new File([await job.read(entry.path)], entry.name);
      const store = await target.prepare(entry, file, (path) => job.resourceFork(path));
      let at = root;
      const segments = place(inside);
      for (const [i, segment] of segments.entries()) {
        at = join(at, segment);
        if (i === segments.length - 1 || made.has(at)) continue;
        await job.admit(at);
        await target.mkdir(at);
        made.add(at);
      }
      // The VFS would turn a folder of this name into the file.
      if ((await target.typeAt(at)) === "folder")
        throw new YoreError(`"${at}" is a folder.`, "EISDIR");
      await job.admit(at);
      await store(at);
      extracted += 1;
    } catch (error) {
      if (stopped()) break;
      console.warn("[archive] could not extract", entry.path, error);
      failed += 1;
    }
    await job.onProgress?.({ done: extracted + failed, total, path: entry.path });
  }
  return { folder: root, extracted, failed, cancelled: extracted + failed < total };
}

/** Extract the job's files into `folder`, which must exist. */
export async function extractInto(
  folder: string,
  job: ExtractJob,
  target: ExtractTarget = DESKTOP,
): Promise<ArchiveExtraction> {
  const root = await openFolder(folder, target);
  await job.check();
  return writeAll(root, job, target);
}

/** Extract the job's files into the folder the archive is in: several items at
 *  its top get a new folder named after the archive, a single one is put beside
 *  it under a name nothing there has. */
export async function extractBeside(
  archivePath: string,
  job: ExtractJob,
  target: ExtractTarget = DESKTOP,
): Promise<ArchiveExtraction> {
  const parent = await openFolder(archivePath.slice(0, archivePath.lastIndexOf("/")), target);
  await job.check();
  const tops = topLevelNames(job.entries);
  const top = tops[0];
  if (top === undefined || job.signal.aborted) return writeAll(parent, job, target);
  if (tops.length === 1) {
    const name = await target.uniqueName(parent, top);
    return writeAll(parent, job, target, (segments) => [name, ...segments.slice(1)]);
  }
  const root = join(parent, await target.uniqueName(parent, folderNameFor(archivePath)));
  await job.admit(root);
  await target.mkdir(root);
  return writeAll(root, job, target);
}
