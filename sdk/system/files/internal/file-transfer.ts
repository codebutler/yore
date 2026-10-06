// Value-only adapters between the VFS and the GUI file-transfer contract.
// Browser DataTransfer and object-URL details belong to the platform renderer.

import { boundFileSystem } from "./files-binding.ts";
import type { AppVfs } from "./vfs-instance.ts";
import { transferZip } from "./transfer-zip.ts";
import type { FileDragExport, FileDragSnapshot } from "../../../gui/toolkit.ts";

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
  if (!blob) throw new Error(`Cannot read export bytes: ${path}`);
  const mime = blob.type || "application/octet-stream";
  return { name: downloadName(path, mime), mime, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

async function snapshotFiles(
  paths: readonly string[],
  owner: AppVfs,
): Promise<FileDragSnapshot | null> {
  if (!paths.length) return null;
  const files: FileDragExport[] = [];
  const names = new Set<string>();
  for (const path of paths) {
    const file = await prepareFileDragExport(path, owner);
    if (!file) return null;
    let name = file.name;
    for (let suffix = 2; names.has(name); suffix++) {
      const dot = file.name.lastIndexOf(".");
      name =
        dot > 0
          ? `${file.name.slice(0, dot)} (${suffix})${file.name.slice(dot)}`
          : `${file.name} (${suffix})`;
    }
    names.add(name);
    files.push({ ...file, name });
  }
  return { files, download: files.length === 1 ? files[0] : await transferZip(files) };
}

function createExportSession() {
  const pending = new Set<Promise<FileDragSnapshot | null>>();
  let closing: Promise<void> | null = null;
  return {
    get closing() {
      return closing !== null;
    },
    prepare(paths: readonly string[]): Promise<FileDragSnapshot | null> {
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
        const errors = settled.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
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
): Promise<FileDragSnapshot | null> {
  return exportSession.prepare(paths);
}
