/**
 * The host's file panels: where the Open, Save and Choose Folder dialogs come
 * from, and how an item is moved to the Trash.
 *
 * Every platform root binds one. YoreOS binds the Yore picker
 * (`sdk/system/dialog/internal/file-picker.ts`); a host with its own panels
 * binds those. A dialog asked for with nothing bound throws "File panels are
 * not bound": there is no silent fallback to another picker.
 */

import type { Window } from "../gui/toolkit.ts";

/** What a dialog asks the panel for. */
export interface FilePanelRequest {
  /** A file, a folder, either one, or a place to save. */
  readonly mode: "file" | "directory" | "any" | "save";
  /** Several items can be picked (never for "save"). */
  readonly multiple?: boolean;
  readonly title?: string;
  /** Guidance shown inside the panel. */
  readonly message?: string;
  /** The OK button's label; none: the host's own. */
  readonly okLabel?: string;
  /** The folder the panel starts in. */
  readonly startPath?: string;
  /** The name a Save panel suggests. */
  readonly defaultName?: string;
  /** The kinds of file that can be picked: extensions (".png"), MIME types
   *  ("image/png", "image/*") or Yore file kinds ("note", "image", "music",
   *  "movie", "file"). */
  readonly types?: readonly string[];
  /** Named choices of `types`, for the user to switch between; the first is
   *  what `types` says. A host without them offers `types` alone. */
  readonly filters?: readonly { readonly label: string; readonly types: readonly string[] }[];
  /** The window the panel belongs to, as a sheet; none: a free-standing
   *  panel. A host that cannot hang a panel from this window opens it
   *  free-standing. */
  readonly parent?: Window | null;
}

/** A host's file panels. */
export interface FilePanelHost {
  /** Whether a dialog may show this host's file browser inside itself, as
   *  the document dialog's Existing tab does: true for the Yore picker, whose
   *  browse view the shell installs. False for panels that only stand alone
   *  (the Mac's NSOpenPanel), which a dialog opens with `pick` instead. */
  readonly embeddable: boolean;
  /** The paths picked, or null when the user cancelled. */
  pick(request: FilePanelRequest, signal?: AbortSignal): Promise<string[] | null>;
  /** Moves an item to the Trash; resolves with where it went. `at` leads to
   *  the same item through the open folder it is in, for a host that can use
   *  it: what gets the name `path` meanwhile is not taken. (The caller looks at
   *  what went, and takes back another item.) */
  trash(path: string, at?: string): Promise<string>;
}

let current: FilePanelHost | null = null;

export function bindFilePanelHost(host: FilePanelHost): () => void {
  if (current) throw new Error("File panels are already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}

/** The bound file panels, or null when the host has bound none. */
export function filePanelHost(): FilePanelHost | null {
  return current;
}
