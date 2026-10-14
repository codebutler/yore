// Files dragged in from outside Yore (the browser's own drag from the host
// OS, a Finder drop on the native desktop) become VFS files before a widget
// hears them: a widget that allows file drops takes them like Filer's, as
// paths. `sdk/gui` cannot write files, so the desktop runtime installs the
// importer (shell/file-manager/external-drop.ts's beginExternalDropImports),
// the way the window system installs the float host. None in a test, where
// a widget takes only VFS files.

import type { ExternalDropFile } from "../../platform/renderer/file-transfer-contract.ts";

/** What the desktop does with files dropped from outside on a widget. */
export interface ExternalFileHost {
  /** Bring the files into the VFS and return their paths (empty when the
   *  import failed, which the host has already reported). */
  import(files: readonly ExternalDropFile[]): Promise<readonly string[]>;
  /** The host could not read the dropped files at all. */
  reportError(error: unknown): void;
}

let host: ExternalFileHost | null = null;

/** Install the desktop's importer (the desktop runtime does, once). */
export function setExternalFileHost(value: ExternalFileHost | null): void {
  host = value;
}

/** The desktop's importer, or null where there is no desktop. */
export function externalFileHost(): ExternalFileHost | null {
  return host;
}
