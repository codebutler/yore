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
    };

export interface ExternalDropLeaf {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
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

export interface FileDropTarget {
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
