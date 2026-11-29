import type { ExternalDropFile, GlyphSpec } from "./types.ts";
import type { FileDragRefusal, FileDragSnapshot, FileDropPoint } from "./file-transfer-contract.ts";

export interface DesktopArea {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface DesktopIconPosition {
  readonly x: number;
  readonly y: number;
}

export interface DesktopIconModel {
  readonly id: string;
  readonly name: string;
  readonly glyph: GlyphSpec | null;
  readonly isAlias: boolean;
  readonly isShared?: boolean;
  readonly isBuiltin: boolean;
  readonly position: DesktopIconPosition;
  readonly fixed?: boolean;
  readonly srcPath?: string | null;
  readonly prepareExport?: (
    paths: readonly string[],
  ) => Promise<FileDragSnapshot | FileDragRefusal | null>;
  readonly onExportError?: (error: unknown) => void;
  readonly folderDropPath?: string | null;
  readonly onOpen: () => unknown;
  readonly onContextMenu: (point: { readonly x: number; readonly y: number }) => unknown;
  readonly onReposition?: (position: DesktopIconPosition) => unknown;
  /** Files dropped on the icon, and where (the keys held included). */
  readonly onDrop?: (paths: readonly string[], point: FileDropPoint) => void | Promise<void>;
  readonly onExternalDrop?: (files: readonly ExternalDropFile[]) => void | Promise<void>;
  readonly onGlyphUpgrade?: (apply: (spec: GlyphSpec) => void) => void;
}

export interface DesktopIconSurfaceOptions {
  readonly workingArea: () => DesktopArea;
  readonly clampPosition: (position: DesktopIconPosition, area: DesktopArea) => DesktopIconPosition;
  readonly snapPosition?: (position: DesktopIconPosition, area: DesktopArea) => DesktopIconPosition;
  readonly slotSize?: { readonly width: number; readonly height: number };
  readonly onDesktopDrop?: (paths: readonly string[], point: FileDropPoint) => void | Promise<void>;
  readonly onExternalDrop?: (
    files: readonly ExternalDropFile[],
    point: { readonly x: number; readonly y: number },
  ) => void | Promise<void>;
  readonly onResize?: () => void;
  /** The desktop took the keyboard focus (a press on it or an icon). */
  readonly onFocusGained?: () => void;
}
