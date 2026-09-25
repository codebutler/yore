// Value-only adapters between the VFS and the GUI file-transfer contract.
// Browser DataTransfer and object-URL details belong to the platform renderer.

import { readBlob, stat } from "../../files.ts";
import type { FileDragExport } from "../../../gui/toolkit.ts";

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

export async function prepareFileDragExport(path: string): Promise<FileDragExport | null> {
  try {
    const entry = await stat(path);
    if (!entry || entry.type === "folder" || entry.type === "alias") return null;
    const blob = await readBlob(path);
    if (!blob || blob.size === 0) return null;
    const mime = blob.type || "application/octet-stream";
    return {
      name: downloadName(path, mime),
      mime,
      bytes: new Uint8Array(await blob.arrayBuffer()),
    };
  } catch (error) {
    console.warn("[file-transfer] drag export failed for", path, error);
    return null;
  }
}
