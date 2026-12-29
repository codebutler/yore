import type { Window } from "../../../gui/toolkit.ts";
// The file picker's browse view, as the picker sees it: a rail of locations,
// a path field and a folder listing that the picker frames with its own dialog,
// Save As field and OK button. The picker is a system dialog; the browse view
// is the file manager's (Filer and the desktop share the same folder view),
// and the file manager is desktop-shell chrome. So the picker does not import
// it: the shell provides it at boot (shell/main.ts → shell/file-manager/file-browse-view.ts), the
// same inversion the app registry uses for the app table.
//
// Tree reorganization: this file becomes
// sdk/system/dialog/internal/file-picker-browse.ts, and the view it loads
// shell/file-manager/file-browse-view.ts (plan § 4.1 (7), decision 6).

import type { IconGridKeyInput, Widget } from "../../../gui/toolkit.ts";

/** A folder-listing row the picker is told about. */
export interface PickerEntry {
  readonly path: string;
  readonly type: string;
  readonly mime?: string;
}

export interface PickerBrowseOptions {
  /** The folder the view opens on. */
  startPath: string;
  /** Several rows may be selected at once. */
  multi: boolean;
  /** Only rows of these types can be selected; null: no positive filter. */
  selectableTypes: readonly string[] | null;
  /** Folders can be selected (false in the picker's `file` mode). */
  acceptFolders: boolean;
  fileAccept?: string;
  /** A row that is not a folder was opened (double-click). Opening a folder
   *  navigates into it and is reported through `onNavigate`. */
  onOpenFile(entry: PickerEntry): void;
  /** The selected rows changed. */
  onSelectionChange(paths: ReadonlySet<string>): void;
  /** The view moved to another folder; nothing is selected there yet. */
  onNavigate(path: string): void;
  /** The picker's own window, once it is open: what a sheet opened from the
   *  view (a neighbor's sign-in) hangs from. */
  dialogParent?(): Window | null;
}

export interface PickerBrowseView {
  /** The rail, path field and listing, to place in the picker's body. */
  readonly root: Widget;
  /** Select these rows (reported back through `onSelectionChange`). */
  setSelection(paths: ReadonlySet<string>): void;
  /** The files that can be picked from now on (`fileAccept`). */
  setFileAccept(accept: string | undefined): void;
  /** The type of the listed row at `path`, if it is listed. */
  entryType(path: string): string | undefined;
  /** The folder a save lands in (the deepest open column in column view). */
  browsedFolder(): string;
  /** Arrow-key navigation in the listing; true when the key was used. */
  handleArrowKey(key: IconGridKeyInput): boolean;
  destroy(): void;
}

export type PickerBrowseViewFactory = (options: PickerBrowseOptions) => PickerBrowseView;

let provider: (() => Promise<PickerBrowseViewFactory>) | null = null;

/** Install the browse view the file picker shows. The shell calls this once
 *  at boot; `load` runs the first time a picker opens. */
export function providePickerBrowseView(load: () => Promise<PickerBrowseViewFactory>): () => void {
  provider = load;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (provider === load) provider = null;
  };
}

/** The installed browse view. Throws when the shell never installed one. */
export function loadPickerBrowseView(): Promise<PickerBrowseViewFactory> {
  if (!provider) {
    return Promise.reject(
      new Error("file picker: no browse view installed (the shell provides it)"),
    );
  }
  return provider();
}
