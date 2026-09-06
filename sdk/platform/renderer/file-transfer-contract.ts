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
  readonly prepareExport?: () => Promise<FileDragExport | null>;
  readonly onStart?: (paths: readonly string[]) => void;
  readonly onEnd?: () => void;
}

export interface ExternalDropFile {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface FileDropTarget {
  readonly accepts?: (paths: readonly string[]) => boolean;
  readonly dropEffect?: "copy" | "move" | "link";
  readonly onDrop: (paths: readonly string[]) => void | Promise<void>;
  readonly onExternalDrop?: (files: readonly ExternalDropFile[]) => void | Promise<void>;
}
