// basilisk-extfs-seed.ts — the Mac's ExtFS volume ("The Outside World") ↔
// Yore records, both ways. Pure leaf (no VFS import) so bun tests can feed
// synthetic trees. The Machines backend walks /Home/Documents via the VFS,
// passes the result into the worker's preRun as MEMFS files under /Shared,
// and at shutdown folds what the engine left in /Shared back into records.
//
// Basilisk II's ExtFS keeps a Mac file's Finder info and resource fork in
// helper files beside it (extfs_unix.cpp): `<dir>/.finf/<name>` (FInfo +
// FXInfo, 16 + 16 bytes) and `<dir>/.rsrc/<name>` (the fork, raw). They are
// the engine's storage, not documents, so they never become records of their
// own: on the way out each one is folded into its file's record, as the
// fields the AppleShare server and Executor already use (`macType`,
// `macCreator`, `finderFlags`, `forks.rsrc`, sdk/system/appletalk/internal/
// volumes.ts); on the way in a record's fields become the helper files
// again. A file with only a resource fork (the Finder's "Desktop") is a
// record with an empty body.
//
// A file the Mac marks invisible (Finder flag kIsInvisible), or one inside a
// folder it marks invisible, is the Mac's housekeeping (File Sharing's
// "AppleShare PDS", the Finder's "Desktop"), not the user's document: the
// Mac needs it next boot, the user should not see it. It is kept in a hidden
// folder of the volume's root (`EXTFS_HIDDEN_FOLDER`), outside Filer's and
// AppleShare's listings, and seeded back to where the Mac had it. The test
// is the Mac's own flag, read from the Finder info, never a file name. A
// user's own document the user marks invisible on the Mac follows the same
// rule: invisible is the Mac's notion of "not a document". (The AppleShare
// server keeps Finder flags only as `finderFlags` and never hides a record;
// a file a Mac makes invisible over AFP stays visible in Filer.)
//
// A folder the Mac marks invisible keeps that flag (`finderFlags` on its
// record in the hidden folder, a DInfo helper at seed), so what is inside it
// stays the Mac's across boots. Not kept: a file's icon position and
// extended Finder info (FXInfo), and visible folders' Finder info (window
// positions). A seeded item has kHasBeenInited clear and no position, so the
// Finder places it as new.
//
// A file is seeded whole or not at all: one whose data fork or resource fork
// is over the per-file cap (the worker's flush skips anything bigger), or
// whose fork cannot be read, is left out, so a flush can never write it back
// without its fork.

import { FINFO_SIZE, decodeFInfo, encodeFInfo } from "../../../system/files/mac.ts";
import {
  sidecarOwnerOf,
  sidecarPathsFor,
} from "../../../system/files/internal/plugins/classic-mac/basilisk-sidecars.ts";

export interface ExtfsSeedFile {
  /** Path relative to the ExtFS root, using `/` separators (no leading slash). */
  relPath: string;
  bytes: Uint8Array;
}

export interface ExtfsSeedOpts {
  /** Skip individual files larger than this (bytes). Default 2 MiB. */
  maxFileBytes?: number;
  /** Cap total seeded bytes. Default 16 MiB. */
  maxTotalBytes?: number;
  /** Max directory depth. Default 8. */
  maxDepth?: number;
  /** A file's resource fork, or null when it has none. Throwing leaves the
   *  file out of the seed. */
  readRsrc?: (path: string) => Promise<Uint8Array | null>;
  /** Paths under the root not to walk (the hidden folder, seeded separately). */
  skip?: (path: string) => boolean;
}

/** A Mac file's Finder info as Yore keeps it on the record. */
export interface MacFinderInfo {
  macType: string;
  macCreator: string;
  finderFlags: number;
}

export interface ExtfsSeedEntry {
  path: string;
  type: string;
  /** Present for files when the walker could read them. */
  bytes?: Uint8Array;
  name?: string;
  /** The record's Mac fields, when it has them. */
  finder?: MacFinderInfo | null;
}

/** Finder flag: the item is invisible (Inside Macintosh: Toolbox Essentials 7-47). */
export const FINDER_INVISIBLE = 0x4000;
/** Finder flag: the Finder has placed the item. Not kept on records (like AFP). */
export const FINDER_HAS_BEEN_INITED = 0x0100;
/** The engine's Finder info helper: FInfo then FXInfo. */
const FINF_BYTES = 32;
/** The hidden folder of the volume's root that keeps the Mac's invisible
 *  files. Its leading dot keeps it off the Mac too (ExtFS hides dot names). */
export const EXTFS_HIDDEN_FOLDER = ".Mac Invisible Items";

/** True for a printable four-character code (not the zeros the Finder writes
 *  for a file it has no type for). */
function isCode(code: string): boolean {
  return code.length === 4 && /^[\x20-\x7e]{4}$/.test(code) && code !== "    ";
}

/** Finder info → the 32-byte helper file: no position, not yet placed. */
export function finfHelperBytes(info: MacFinderInfo): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(FINF_BYTES);
  out.set(encodeFInfo({ ...info, finderFlags: info.finderFlags & ~FINDER_HAS_BEEN_INITED }));
  out.fill(0xff, 10, 14); // fdLocation (-1, -1): the Finder places it
  return out;
}

/** A folder's flags → its 32-byte helper (DInfo then DXInfo): no window
 *  rectangle, flags at the same offset as a file's, no position. */
export function folderFinfHelperBytes(finderFlags: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(FINF_BYTES);
  const flags = finderFlags & ~FINDER_HAS_BEEN_INITED;
  out[8] = (flags >> 8) & 0xff;
  out[9] = flags & 0xff;
  out.fill(0xff, 10, 14); // frLocation (-1, -1)
  return out;
}

/**
 * Walk a synthetic tree (or a vfs-shaped list callback result) into seed
 * files: each file's data, plus the `.finf`/`.rsrc` helpers its Mac fields
 * call for. `list(path)` returns immediate children; `read(path)` returns
 * file bytes or null to skip.
 */
export async function collectExtfsSeed(
  rootPath: string,
  list: (path: string) => Promise<ExtfsSeedEntry[]>,
  read: (path: string) => Promise<Uint8Array | null>,
  opts: ExtfsSeedOpts = {},
): Promise<ExtfsSeedFile[]> {
  const maxFile = opts.maxFileBytes ?? 2 * 1024 * 1024;
  const maxTotal = opts.maxTotalBytes ?? 16 * 1024 * 1024;
  const maxDepth = opts.maxDepth ?? 8;
  const out: ExtfsSeedFile[] = [];
  let total = 0;

  async function walk(path: string, prefix: string, depth: number): Promise<void> {
    if (depth > maxDepth || total >= maxTotal) return;
    let entries: ExtfsSeedEntry[];
    try {
      entries = await list(path);
    } catch {
      return;
    }
    for (const e of entries) {
      if (total >= maxTotal) return;
      if (opts.skip?.(e.path)) continue;
      const name = e.name ?? e.path.split("/").pop() ?? "file";
      const relPath = prefix ? `${prefix}/${name}` : name;
      if (e.type === "folder") {
        const flags = (e.finder?.finderFlags ?? 0) & ~FINDER_HAS_BEEN_INITED;
        if (flags)
          made.push({
            relPath: sidecarPathsFor(relPath).finf,
            bytes: folderFinfHelperBytes(flags),
          });
        await walk(e.path, relPath, depth + 1);
        continue;
      }
      if (e.type !== "file") continue;
      try {
        const bytes = e.bytes ?? (await read(e.path));
        if (!bytes || bytes.byteLength > maxFile) continue;
        const rsrc = opts.readRsrc ? await opts.readRsrc(e.path) : null;
        if (rsrc && rsrc.byteLength > maxFile) continue;
        const size = bytes.byteLength + (rsrc?.byteLength ?? 0);
        if (total + size > maxTotal) return;
        total += size;
        out.push({ relPath, bytes });
        const helpers = sidecarPathsFor(relPath);
        const finder = e.finder;
        if (
          finder &&
          ((isCode(finder.macType) && isCode(finder.macCreator)) ||
            finder.finderFlags & ~FINDER_HAS_BEEN_INITED)
        )
          made.push({ relPath: helpers.finf, bytes: finfHelperBytes(finder) });
        if (rsrc && rsrc.byteLength) made.push({ relPath: helpers.rsrc, bytes: rsrc });
      } catch {
        /* skip unreadable (a fork that cannot be read included) */
      }
    }
  }

  // Helpers made from a record replace loose `.finf`/`.rsrc` records of the
  // same path, which earlier runs flushed as files and are left in place: a
  // loose one still seeds a file whose record has no Mac fields yet (so its
  // Finder info reaches the Mac, and the next flush moves it onto the record).
  const made: ExtfsSeedFile[] = [];
  await walk(rootPath, "", 0);
  const byPath = new Map<string, ExtfsSeedFile>();
  for (const f of [...out, ...made]) byPath.set(f.relPath, f);
  return [...byPath.values()];
}

/**
 * Seed files from the volume's documents and its hidden folder: each
 * hidden file goes back to its place on the volume. Where both name one
 * path, the hidden folder's wins: it is the copy the Mac last wrote, and a
 * visible one there is an older run's (left in place, never deleted).
 */
export function mergeExtfsSeeds(
  visible: ExtfsSeedFile[],
  hidden: ExtfsSeedFile[],
): ExtfsSeedFile[] {
  const byPath = new Map<string, ExtfsSeedFile>();
  for (const f of visible) byPath.set(f.relPath, f);
  // A hidden file's own helpers replace a visible file's of the same name,
  // and so does its absence of them (no stale .finf/.rsrc riding along).
  for (const f of hidden) {
    if (sidecarOwnerOf(f.relPath)) continue;
    const helpers = sidecarPathsFor(f.relPath);
    byPath.delete(helpers.finf);
    byPath.delete(helpers.rsrc);
  }
  for (const f of hidden) byPath.set(f.relPath, f);
  return [...byPath.values()];
}

/** One file of the ExtFS volume, as Yore keeps it. */
export interface ExtfsDocument {
  /** Path relative to the volume root, `/` separated. */
  relPath: string;
  /** The data fork (empty for a resource-only file). */
  data: Uint8Array;
  /** The resource fork, or null when it is empty or absent. */
  rsrc: Uint8Array | null;
  /** Finder info, when the engine kept any (type and creator may be blank). */
  finder: MacFinderInfo | null;
  /** The Mac marks it, or a folder it is in, invisible. */
  invisible: boolean;
}

/**
 * What the engine left in /Shared, folded into documents. `files` is every
 * regular file under /Shared (helpers included, empty ones too); `dirs` is
 * every directory, relative, so a folder's own Finder info is told from a
 * file's. Helper directories never become documents, and a helper whose
 * host file is gone is dropped. A resource-only file is an empty host file
 * with a .rsrc helper (the worker once skipped empty files, and the Finder's
 * "Desktop" arrived as a loose helper with no owner).
 */
export function foldExtfsFiles(files: ExtfsSeedFile[], dirs: string[]): ExtfsDocument[] {
  const tree = parseExtfs(files, dirs);
  // Every ExtFS file is a host file, a resource-only one an empty host file;
  // a helper with no host file beside it is an orphan and goes.
  const out: ExtfsDocument[] = [];
  for (const rel of [...tree.data.keys()].sort()) {
    if (insideHelper(rel)) continue;
    const rawInfo = tree.finf.get(rel);
    const info = rawInfo !== undefined ? decodeFInfo(rawInfo) : null;
    const fork = tree.rsrc.get(rel);
    out.push({
      relPath: rel,
      data: tree.data.get(rel) ?? new Uint8Array(0),
      rsrc: fork && fork.byteLength ? fork : null,
      finder: info,
      invisible: !!(info && info.finderFlags & FINDER_INVISIBLE) || tree.inHiddenFolder(rel),
    });
  }
  return out;
}

/** A folder of the volume's hidden part and the Finder flags it keeps. */
export interface ExtfsHiddenFolder {
  relPath: string;
  finderFlags: number;
}

/**
 * The folders whose Finder flags the hidden folder keeps: every folder the
 * Mac marks invisible or that is inside one, with flags beyond
 * kHasBeenInited. Seeded back as DInfo helpers, they keep what is inside
 * them the Mac's.
 */
export function foldExtfsFolders(files: ExtfsSeedFile[], dirs: string[]): ExtfsHiddenFolder[] {
  const tree = parseExtfs(files, dirs);
  const out: ExtfsHiddenFolder[] = [];
  for (const rel of [...dirs].sort()) {
    if (insideHelper(rel)) continue;
    const flags = tree.flagsOf(rel) & ~FINDER_HAS_BEEN_INITED;
    if (flags && (flags & FINDER_INVISIBLE || tree.inHiddenFolder(rel)))
      out.push({ relPath: rel, finderFlags: flags });
  }
  return out;
}

/** Anything inside a helper directory (`.rsrc/x/y` included) is the engine's. */
function insideHelper(rel: string): boolean {
  return rel.split("/").some((part) => part === ".rsrc" || part === ".finf");
}

/** The engine's /Shared split into data files and helpers by owner. */
function parseExtfs(files: ExtfsSeedFile[], dirs: string[]) {
  const folders = new Set(dirs);
  const data = new Map<string, Uint8Array>();
  const rsrc = new Map<string, Uint8Array>();
  const finf = new Map<string, Uint8Array>();
  for (const f of files) {
    const owner = sidecarOwnerOf(f.relPath);
    if (!owner) data.set(f.relPath, f.bytes);
    else if (owner.kind === "rsrc") rsrc.set(owner.owner, f.bytes);
    else if (owner.kind === "finf") finf.set(owner.owner, f.bytes);
  }
  const flagsOf = (rel: string) => {
    const bytes = finf.get(rel);
    return bytes && bytes.length >= FINFO_SIZE ? (decodeFInfo(bytes)?.finderFlags ?? 0) : 0;
  };
  /** An ancestor folder of `rel` is invisible. */
  const inHiddenFolder = (rel: string) => {
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (folders.has(dir) && flagsOf(dir) & FINDER_INVISIBLE) return true;
    }
    return false;
  };
  return { data, rsrc, finf, flagsOf, inHiddenFolder };
}

/** The record fields a document's Finder info becomes: blank codes are left
 *  out (the extension decides them next time), kHasBeenInited is dropped,
 *  and no flags field is written for flags that say nothing. */
export function finderFields(finder: MacFinderInfo | null): Partial<MacFinderInfo> {
  if (!finder) return {};
  const fields: Partial<MacFinderInfo> = {};
  const flags = finder.finderFlags & ~FINDER_HAS_BEEN_INITED;
  if (isCode(finder.macType) && isCode(finder.macCreator)) {
    fields.macType = finder.macType;
    fields.macCreator = finder.macCreator;
    fields.finderFlags = flags;
  } else if (flags) {
    fields.finderFlags = flags;
  }
  return fields;
}

/** What a flushed document's record was before the flush. */
export interface ExtfsRecordBefore {
  /** A record was at the document's path. */
  exists: boolean;
  /** It carried Mac fields (a type and creator). */
  macFields: boolean;
}

/**
 * Whether a flushed document keeps its Finder info as Mac fields. A file the
 * Mac made, one with a resource fork, an invisible one, or a record that
 * already had Mac fields does. A host file the Mac only looked at does not:
 * the Finder stamps every file it shows with the type its extension maps to
 * (a PDF becomes PDF /CARO), and Mac fields would make Yore treat that PDF as
 * a classic Mac document (the classic-mac plugin claims any record with a
 * type, opening it with Executor).
 */
export function keepsFinderInfo(doc: ExtfsDocument, before: ExtfsRecordBefore): boolean {
  return !before.exists || before.macFields || doc.rsrc !== null || doc.invisible;
}
