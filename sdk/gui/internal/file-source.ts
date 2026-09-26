// The seam a FileList or FolderList reads folders through. The lists live in
// sdk/gui, which cannot reach the file system (sdk/system's); the file system
// installs itself here when it loads (sdk/system/files.ts), the way the window
// system installs the window presenter. With none installed (a headless
// test), a folder lists nothing.

import type { FileEntry } from "./file-rows.ts";

export interface FileSource {
  /** The entries in a folder; a folder that is gone lists nothing. */
  list(path: string): Promise<readonly FileEntry[]>;
}

let source: FileSource | null = null;

/** Install the file system's listing (the file system does, once). */
export function setFileSource(value: FileSource | null): void {
  source = value;
}

/** The entries in a folder, or none when there is no file system. */
export async function listFolder(path: string): Promise<readonly FileEntry[]> {
  if (!source) return [];
  try {
    return await source.list(path);
  } catch {
    return [];
  }
}
