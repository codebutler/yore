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

export interface FileDragSource {
  readonly paths: () => readonly string[];
  /** Stable payload identity for movable items that have no filesystem path. */
  readonly itemId?: string;
  readonly prepareExport?: () => Promise<FileDragExport | null>;
  readonly onStart?: (paths: readonly string[]) => void;
  readonly onEnd?: () => void;
}

export interface ExternalDropFile {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

/** Where a drop landed, in the same client coordinates as pointer events
 *  (compare with `Widget.measure()`). */
export interface FileDropPoint {
  readonly x: number;
  readonly y: number;
}

export interface FileDropTarget {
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
