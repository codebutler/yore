/**
 * The host's file panels: where the Open, Save and Choose Folder dialogs come
 * from, and how an item is moved to the Trash.
 *
 * Every platform root binds one. YoreOS binds the Yore picker
 * (`sdk/system/dialog/internal/file-picker.ts`); a host with its own panels
 * binds those. A dialog asked for with nothing bound throws "File panels are
 * not bound": there is no silent fallback to another picker.
 */

/** What a dialog asks the panel for. */
export interface FilePanelRequest {
  /** One file, several files, a folder, or a place to save. */
  readonly mode: "file" | "files" | "directory" | "save";
  readonly title?: string;
  /** Guidance shown inside the panel. */
  readonly message?: string;
  /** The folder the panel starts in. */
  readonly startPath?: string;
  /** The name a Save panel suggests. */
  readonly defaultName?: string;
  /** The kinds of file that can be picked: extensions, MIME types or file kinds. */
  readonly types?: readonly string[];
  /** The native window the panel is a sheet on; none: a free-standing panel. */
  readonly parent?: number | null;
}

/** A host's file panels. */
export interface FilePanelHost {
  /** The paths picked, or null when the user cancelled. */
  pick(request: FilePanelRequest, signal?: AbortSignal): Promise<string[] | null>;
  /** Moves an item to the Trash; resolves with where it went. */
  trash(path: string): Promise<string>;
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
