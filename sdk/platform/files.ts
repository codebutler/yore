// File ingress and export are capabilities of the selected host. Shared apps
// and the filesystem ask for semantic operations without loading a browser
// element or download implementation.

export interface FileHost {
  pickLocalFile(accept: string, onFile: (file: File) => void): void;
  /** Absent where a program's files are the computer's own already. */
  downloadUrl?(url: string, filename: string): void;
}

let current: FileHost | null = null;

export function bindFileHost(host: FileHost): () => void {
  if (current) throw new Error("File host is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}

/** Pick a local file during a user gesture. */
export function pickLocalFile(accept: string, onFile: (file: File) => void): void {
  if (!current) throw new Error("Local file selection is unavailable on this host");
  current.pickLocalFile(accept, onFile);
}

/** Folder grants use the same capability in the file manager and shell. */
export { canPickHostDirectory } from "./host-directory.ts";

/** Whether a file can be saved outside this desktop. Not where the desktop's
 *  files are the computer's own: they are there already. */
export function canDownload(): boolean {
  return current?.downloadUrl !== undefined;
}

/** Save an already-readable URL under a suggested filename. */
export function downloadUrl(url: string, filename: string): void {
  if (!current?.downloadUrl) throw new Error("File download is unavailable on this host");
  current.downloadUrl(url, filename);
}
