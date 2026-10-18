// File ingress and export are capabilities of the selected host. Shared apps
// and the filesystem ask for semantic operations without loading a browser
// element or download implementation.

export interface FileHost {
  pickLocalFile(accept: string, onFile: (file: File) => void): void;
  canPickHostDirectory(): boolean;
  downloadUrl(url: string, filename: string): void;
  openFileChangeChannel(): FileChangeChannel | null;
}

/** The message transport used for file-change notifications. */
export interface FileChangeChannel {
  postMessage(value: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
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

/** Whether this host can grant access to an outside directory. */
export function canPickHostDirectory(): boolean {
  return current?.canPickHostDirectory() ?? false;
}

/** Save an already-readable URL under a suggested filename. */
export function downloadUrl(url: string, filename: string): void {
  if (!current) throw new Error("File download is unavailable on this host");
  current.downloadUrl(url, filename);
}

/** Open a channel for changes to the host's file store, if supported. */
export function openFileChangeChannel(): FileChangeChannel | null {
  return current?.openFileChangeChannel() ?? null;
}
