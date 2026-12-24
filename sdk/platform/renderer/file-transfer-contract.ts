// Value-only file transfer contract for semantic widgets.
//
// The browser's drag-and-drop objects, MIME registry, and host download
// protocol stay in the platform renderer. Toolkit callers see paths and
// copied file bytes only.

export interface FileDragExport {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export type FileDragEntry =
  | FileDragExport
  | {
      readonly name: string;
      readonly children: readonly FileDragEntry[];
    };

export interface FileDragSnapshot {
  readonly files: readonly FileDragEntry[];
  /** Portable single-download representation for hosts with one download slot. */
  readonly download: FileDragExport;
}

/** An export the source declines. The drag still moves the items within
 *  Yore; leaving the desktop reports `refused` through `onExportError`. */
export interface FileDragRefusal {
  readonly refused: string;
}

export interface FileDragSource {
  readonly paths: () => readonly string[];
  /** Stable payload identity for movable items that have no filesystem path. */
  readonly itemId?: string;
  readonly prepareExport?: (
    paths: readonly string[],
  ) => Promise<FileDragSnapshot | FileDragRefusal | null>;
  readonly onExportError?: (error: unknown) => void;
  readonly onStart?: (paths: readonly string[]) => void;
  readonly onEnd?: () => void;
}

export type ExternalDropFile =
  | ExternalDropLeaf
  | {
      readonly name: string;
      readonly children: readonly ExternalDropFile[];
      /** Where the folder is on the host's own file system (see the leaf's). */
      readonly path?: string;
    };

export interface ExternalDropLeaf {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  /** Where the file is on the host's own file system, when the host drops a
   *  file that stays there (a Finder drop of a file, not the temporary copy
   *  of a promise drop). A host whose files are the OS's own (a standalone
   *  app) takes the path instead of copying the bytes. */
  readonly path?: string;
}

/** Where a drop landed, in the same client coordinates as pointer events
 *  (compare with `Widget.measure()`). */
export interface FileDropPoint {
  readonly x: number;
  readonly y: number;
  /** The keys held as it dropped (absent where the host cannot tell): Alt
   *  (Option on a Mac) asks for a copy where the target would move. */
  readonly modifiers?: { readonly alt: boolean };
}

/** What was under the pointer when a host's files were let go, for files that
 *  are known only later. */
export interface HeldFileDrop {
  /** Whether it still is what it was then: nothing else gets the files. */
  isThere(): boolean;
  /** Drops the machine's own files on what takes them by path, as if they were
   *  dragged from inside Yore; `copy` leaves them where they were. False when
   *  it does not. */
  dropPaths(paths: readonly string[], copy: boolean): boolean;
  /** Takes it for files that are read first: once, and by this drop alone.
   *  Null when it takes none. */
  accept(): ((files: readonly ExternalDropFile[]) => boolean) | null;
}

export interface FileDropTarget {
  /** What gets the files, as a folder's path. Files may be on their way when a
   *  view is drawn anew: they go to the target into the same then. */
  readonly into?: string;
  readonly onExternalDropError?: (error: unknown) => void;
  readonly accepts?: (paths: readonly string[], itemId?: string) => boolean;
  readonly dropEffect?: "copy" | "move" | "link";
  readonly onDrop: (
    paths: readonly string[],
    point: FileDropPoint,
    itemId?: string,
  ) => void | Promise<void>;
  readonly onOver?: (paths: readonly string[], point: FileDropPoint, itemId?: string) => void;
  readonly onLeave?: () => void;
  readonly onExternalDrop?: (
    files: readonly ExternalDropFile[],
    point: FileDropPoint,
  ) => void | Promise<void>;
}
