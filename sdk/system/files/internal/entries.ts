// Shared record and entry vocabulary for mounted filesystems.

// ── Shared record/entry vocabulary ───────────────────────────────────
// One structural type for the records that flow through the VFS seam:
// userFS rows, staticFs/read-only listings, and the dispatcher-reshaped
// entries apps see. The payload vocabulary (folder/alias/note/image/
// music/movie/file) is documented at the top of sdk/system/files/internal/user-fs.ts; the
// index signature carries per-type payload fields not named here.
/**
 * A file's or folder's icon: a glyph, with an optional second glyph inside it.
 *
 * `{"base": "px-folder", "inside": "px-mail"}` is a folder with a letter
 * in it, the icon Mail's folder wears; `{"base": "px-file-text"}` is one
 * glyph. Glyph names are the `px-*` icon names.
 */
export interface FileIcon {
  /** The glyph ("px-folder"). */
  readonly base: string;
  /** A glyph drawn inside base ("px-mail"), if any. */
  readonly inside?: string;
}

// Deliberately a type alias (not an interface) so anonymous backend
// records get an implicit index signature and stay assignable.
/**
 * A file or folder on the desktop's filesystem, as VFS reports it.
 *
 * Every field may be absent (a read-only listing has no id to write back).
 * The bytes are not here: read them with Files.readBlob or Files.readText.
 */
export type FileEntry = FileRecord & { [key: string]: unknown };

/**
 * The fields of a file or folder: what Files.write and Files.patch take.
 */
export interface FileRecord {
  /** Its id: it survives renames and moves (Files.statById). */
  id?: string;
  /** Its folder's id. */
  parentId?: string | null;
  /** Its name, with any extension. */
  name?: string;
  /** Its kind: "folder", "note", "image", "music", "movie", "file", "alias", "app"… */
  type?: string;
  /** Its full path. */
  path?: string | null;
  /** Its folder's path. */
  parent?: string | null;
  /** When it last changed, in milliseconds since 1970. */
  modifiedAt?: number;
  /** Whether it can be changed. */
  writable?: boolean;
  /** Whether overwriting it keeps a version (false: no history). */
  versioning?: boolean;
  /** Its icon, when it has its own (a folder an app made, a shortcut). */
  icon?: FileIcon | null;
  /** An alias's target path. */
  target?: string;
  /** A note's text, or an image inline as a data URL. */
  body?: string;
  /** A seeded file's static asset URL. */
  file?: string;
  /** Its media type ("image/png"). */
  mime?: string;
  /** Its size in bytes. */
  size?: number;
  /** Which of the files that had its place it is (see FileBase). */
  generation?: number;
  /** An app entry's kind ("app", "wallpaper", "saver"), or null for
   * imported files without an application kind. */
  kind?: string | null;
  /** The name it arrived with (a dropped file). */
  origName?: string;
  /** In the Trash: where it came from. */
  originalPath?: string | null;
  /** Its position on the desktop, left. */
  x?: number;
  /** Its position on the desktop, top. */
  y?: number;
  /** Omitted from directory listings but still accessible by path. */
  hidden?: boolean;
  /** The app that made it ("script" for a script's). */
  creator?: string;
}

import type { LinuxPosixMeta } from "./linux-posix.ts";

/** Native ingestion payload before VFS icon projection. Imported files retain
 * their bytes, resource forks and legacy metadata. */
export type WriteRecord = Omit<FileRecord, "icon"> & {
  icon?: FileIcon | string | null;
  blob?: Blob;
  forks?: Record<string, Blob>;
  macType?: string;
  macCreator?: string;
  finderFlags?: number;
  title?: string;
  /** Optional Linux POSIX metadata for entries under the Linux guest root (#2562). */
  posix?: LinuxPosixMeta;
};
