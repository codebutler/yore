// Value-only adapters between the VFS and the GUI file-transfer contract.
// Browser DataTransfer and object-URL details belong to the platform renderer.

import { boundFileSystem } from "./files-binding.ts";
import type { AppVfs } from "./vfs-instance.ts";
import { transferZip } from "./transfer-zip.ts";
import type {
  FileDragExport,
  FileDragEntry,
  FileDragRefusal,
  FileDragSnapshot,
} from "../../../gui/toolkit.ts";

/** Why a selection holding an alias does not leave Yore (decided for #1394).
 *  An alias has no portable payload: a Finder alias would point nowhere on
 *  the host, and a copy of its target would be a different item. */
export const ALIAS_EXPORT_REFUSAL = "Aliases can’t be exported. Drag the original instead.";

/** Why a neighbor's file does not leave Yore by a drag. A drag takes out
 *  bytes made ready before it starts, and a file is not fetched because the
 *  pointer passed over it. */
export const ELSEWHERE_EXPORT_REFUSAL =
  "That is on another computer. Copy it to this one first, then drag the copy out.";

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "application/json": "json",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/html": "html",
  "text/csv": "csv",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "audio/midi": "mid",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "application/pdf": "pdf",
  "application/zip": "zip",
};

function basename(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? path : path.slice(index + 1);
}

function downloadName(path: string, mime: string): string {
  const name = basename(path) || "file";
  if (/\.[A-Za-z0-9]+$/.test(name)) return name;
  const extension = MIME_EXTENSIONS[mime];
  return extension ? `${name}.${extension}` : name;
}

export async function prepareFileDragExport(
  path: string,
  files: AppVfs = boundFileSystem(),
): Promise<FileDragExport | null> {
  const entry = await files.stat(path);
  if (!entry || entry.type === "folder" || entry.type === "alias") return null;
  const blob = await files.readBlob(path);
  const mime = blob.type || "application/octet-stream";
  return { name: downloadName(path, mime), mime, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

function checkName(name: string): void {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    /[\\/:]/.test(name) ||
    name.includes(String.fromCharCode(0))
  )
    throw new Error(`Cannot export this filename: ${name}`);
}

async function snapshotEntry(
  path: string,
  owner: AppVfs,
  nested = false,
  depth = 0,
): Promise<FileDragEntry | FileDragRefusal> {
  if (depth >= 256) throw new Error("Export tree is too deep");
  if (await owner.isElsewhere?.(path)) return { refused: ELSEWHERE_EXPORT_REFUSAL };
  const entry = await owner.stat(path);
  if (!entry) throw new Error(`Export item no longer exists: ${path}`);
  // An alias is meaningful inside Yore, but has no portable file payload.
  // Keep its VFS path available for internal drops; the refusal is reported
  // only if the drag leaves the desktop, never when it is prepared on hover.
  // A symbolic link is one too, and may lead to a folder it is in.
  if (entry.type === "alias" || typeof entry.linkTarget === "string")
    return { refused: ALIAS_EXPORT_REFUSAL };
  const name = basename(path);
  checkName(name);
  if (entry.type === "folder") {
    const children: FileDragEntry[] = [];
    for (const child of await owner.list(path)) {
      const childName = child.name || basename(child.path || "");
      checkName(childName);
      const childEntry = await snapshotEntry(`${path}/${childName}`, owner, true, depth + 1);
      if ("refused" in childEntry) return childEntry;
      children.push(childEntry);
    }
    return { name, children };
  }
  const file = await prepareFileDragExport(path, owner);
  if (!file) throw new Error(`Export item changed while reading: ${path}`);
  // Descendant names are literal directory entries; MIME extensions apply only
  // to standalone downloads, where that has always been the export policy.
  return { ...file, name: nested ? name : file.name };
}

async function snapshotFiles(
  paths: readonly string[],
  owner: AppVfs,
): Promise<FileDragSnapshot | FileDragRefusal | null> {
  if (!paths.length) return null;
  // Before anything is read: a refusal needs none of it.
  for (const path of paths)
    if (await owner.isElsewhere?.(path)) return { refused: ELSEWHERE_EXPORT_REFUSAL };
  const files: FileDragEntry[] = [];
  const names = new Set<string>();
  for (const path of paths) {
    const file = await snapshotEntry(path, owner);
    // A selection containing an alias cannot be exported faithfully. An
    // incomplete archive would silently drop part of the selection.
    if ("refused" in file) return file;
    let name = file.name;
    for (let suffix = 2; names.has(name); suffix++) {
      const dot = "children" in file ? -1 : file.name.lastIndexOf(".");
      name =
        dot > 0
          ? `${file.name.slice(0, dot)} (${String(suffix)})${file.name.slice(dot)}`
          : `${file.name} (${String(suffix)})`;
    }
    names.add(name);
    files.push({ ...file, name });
  }
  const first = files[0];
  if (!first) return null;
  const download = files.length === 1 && !("children" in first) ? first : await transferZip(files);
  if (files.length === 1 && "children" in first)
    return { files, download: { ...download, name: `${first.name}.zip` } };
  return { files, download };
}

function createExportSession() {
  const pending = new Set<Promise<FileDragSnapshot | FileDragRefusal | null>>();
  let closing: Promise<void> | null = null;
  return {
    get closing() {
      return closing !== null;
    },
    prepare(paths: readonly string[]): Promise<FileDragSnapshot | FileDragRefusal | null> {
      if (closing) return Promise.reject(new Error("File export session has ended"));
      const result = snapshotFiles([...paths], boundFileSystem());
      pending.add(result);
      void result.then(
        () => pending.delete(result),
        () => pending.delete(result),
      );
      return result;
    },
    dispose(): Promise<void> {
      return (closing ??= Promise.resolve().then(async () => {
        const settled = await Promise.allSettled(pending);
        const errors: unknown[] = [];
        for (const result of settled) {
          if (result.status === "rejected") errors.push(result.reason);
        }
        if (errors.length === 1) throw errors[0];
        if (errors.length) throw new AggregateError(errors, "File export cleanup failed");
      }));
    },
  };
}
let exportSession = createExportSession();
export function beginFileExports(): () => Promise<void> {
  if (exportSession.closing) exportSession = createExportSession();
  const owned = exportSession;
  return () => owned.dispose();
}
export function prepareFileDragSnapshot(
  paths: readonly string[],
): Promise<FileDragSnapshot | FileDragRefusal | null> {
  return exportSession.prepare(paths);
}
