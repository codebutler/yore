// pc-os/vfs — the curated VFS surface exposed to app compartments via the SES
// module map. A THIN curated re-export over the carried v1 filesystem
// (js/vfs/index.js + js/follow-by-id.js); it exposes ONLY the documented app
// API and hides the rest (init/mount internals).
//
// Host-instantiated (browser-only): the v1 VFS chain touches window/indexedDB
// through its mount table + backends, so this module is NOT headless-importable
// — its correctness is verified in the browser (the FolderView / Filer e2e),
// not a bun unit test. App code runs in-compartment and `require("pc-os/vfs")`
// resolves to this host namespace; the functions execute host-side (IDB/network
// stay out of the sandbox) and return data/promises across the membrane.
//
// The bare `pc-os/vfs` specifier type-resolves through the `pc-os/*` paths
// wildcard straight to THIS module, so re-exporting an op is sufficient for an
// app's `import { rename } from "pc-os/vfs"` to type-check — no separate
// ambient .d.ts is needed (unlike pc-os/storage, whose specifier had to be
// redirected because it bound an instance, not the exported factory).
//
// Surface (spec §pc-os/vfs): stat, list, read, readBlob, readURL, readBytes,
// write, mkdir, rename, move, renameById, copy, moveToTrash, pathFor, statById,
// readById, patchById, subscribe, followById, patch, remove, emptyTrash, mkAlias,
// resolveAlias, isSharedPath, isWritablePath, isUserReadOnly.
//
// `read(path)` returns the full record as PLAIN DATA (`body` is an inert string —
// JSON for typed records like calendar events / notes); SES-safe, the record sibling
// of readBytes/readBlob, used to load a typed record's body inside a compartment.
//
// The last group (patch through isUserReadOnly) is widened for the desktop
// chrome compartment, which needs the full VFS mutation + query surface.
// All functions return plain data / promises — SES-safe across the membrane.
export {
  stat,
  list,
  read,
  readBlob,
  readURL,
  moveToTrash,
  pathFor,
  statById,
  // Inode-keyed read — the operational handle for app-managed records (a sticky
  // note, a calendar event) whose path may change under them. readById returns the
  // full record as plain data (no host object crosses). The write side (write /
  // mkdir / patch / patchById) is wrapped below to strip host-privileged backings.
  readById,
  subscribe,
  rename,
  move,
  renameById,
  copy,
  remove,
  emptyTrash,
  mkAlias,
  resolveAlias,
  isSharedPath,
  isWritablePath,
  isUserReadOnly,
} from "/legacy/vfs/index.js";

import {
  write as _write,
  mkdir as _mkdir,
  patch as _patch,
  patchById as _patchById,
} from "/legacy/vfs/index.js";

// ── Host-privileged record backings (SES) ────────────────────────────────────
// A VFS record's bytes can be backed by `blob:`/`body:` (inert, app-supplied) OR
// by `file:` (readBlob does `fetch(record.file)`) / `handle:` (a host
// FileSystemFileHandle). The latter two perform HOST I/O against a path the
// record names — the HOST seeds them on trusted bundled assets (seedMovies →
// `file:"movies/starwars"`), but a COMPARTMENT must NEVER set them: a forged
// `write({ file: "js/runtime/boot/boot.ts" })` + `readBytes` would make the host
// fetch an arbitrary same-origin path on the app's behalf — host I/O it was never
// granted. So every compartment-facing write/patch/mkdir strips `file` + `handle`;
// host seeds call `/legacy/vfs` directly and are unaffected. (Escape-e2e #15.)
function withoutPrivilegedBackings(record: object): object {
  if (!("file" in record) && !("handle" in record)) return record;
  const clone: Record<string, unknown> = { ...record };
  delete clone.file;
  delete clone.handle;
  return clone;
}

/** Write a record (insert/replace by path). Host-privileged `file:`/`handle:`
 *  backings are stripped — only inert `blob:`/`body:` data may back app writes. */
export function write(path: string, record: object): Promise<unknown> {
  return _write(path, withoutPrivilegedBackings(record));
}
/** Create a folder. Strips any smuggled `file:`/`handle:` from the init record. */
export function mkdir(path: string, init?: object): Promise<unknown> {
  return _mkdir(path, init == null ? init : withoutPrivilegedBackings(init));
}
/** Merge a partial into the record at `path` (host-privileged backings stripped). */
export function patch(path: string, partial: object): Promise<unknown> {
  return _patch(path, withoutPrivilegedBackings(partial));
}
/** Inode-keyed merge (host-privileged backings stripped). */
export function patchById(id: string, partial: object): Promise<unknown> {
  return _patchById(id, withoutPrivilegedBackings(partial));
}

// Inode-keyed rename/move/delete tracking lives in its own v1 module.
export { followById } from "/legacy/follow-by-id.js";
// Pure entry → glyph-descriptor resolver (entry.iconImg / entry.icon / the
// app-registry type→icon fallback). SES-safe: inert FolderEntry in, inert glyph
// descriptor out — no host object crosses. Exposed so a compartment (Filer) can
// resolve each listed entry's glyph and hand it to the INERT FolderView as data,
// rather than the widget reaching into the legacy registry itself.
export { glyphForEntry } from "/legacy/icon-glyph.js";

// ── Native drag-OUT descriptor ────────────────────────────────────────────────
// Imported (not just re-exported) so downloadDescriptor + readBytes can read a
// file's bytes.
import { stat as _stat, readBlob as _readBlob } from "/legacy/vfs/index.js";

/**
 * Read a file's raw bytes as an inert `Uint8Array` — the binary sibling of
 * `readBlob` (host `Blob`) and `readURL` (object-URL). The
 * `Blob`→`ArrayBuffer`→`Uint8Array` conversion runs HOST-side; the returned
 * typed array is structured data carrying no host reference, so it is safe to
 * hand straight to a compartment app that forwards it to a host-realm widget
 * whose `load()` takes bytes (PdfView, image decoders). This is the documented
 * binary-read seam, so an app never bakes VFS I/O into a widget (the inert-widget
 * rule from [[v2-host-widget-and-e2e-patterns]]).
 */
export async function readBytes(path: string): Promise<Uint8Array> {
  const blob = await _readBlob(path);
  const buf = await blob.arrayBuffer();
  return new Uint8Array(buf);
}

// mime → extension fallback for VFS records that store no extension on the name
// (e.g. an Address Book stored as JSON) — the OS needs an extension to pick an
// opener. Unknown mimes are left unchanged. (Port of v1 drop-targets.js.)
const MIME_EXT: Record<string, string> = {
  "application/json": "json", "text/plain": "txt", "text/markdown": "md",
  "text/html": "html", "text/csv": "csv", "image/png": "png", "image/jpeg": "jpg",
  "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg",
  "audio/midi": "mid", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg",
  "video/mp4": "mp4", "video/webm": "webm", "application/pdf": "pdf", "application/zip": "zip",
};

function descriptorName(path: string, mime: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1) || "file";
  const safe = base.replace(/:/g, "_"); // ':' separates the DownloadURL fields
  if (/\.[A-Za-z0-9]+$/.test(safe)) return safe;
  const ext = MIME_EXT[mime];
  return ext ? safe + "." + ext : safe;
}

/**
 * Build a native `DownloadURL` descriptor (`"<mime>:<filename>:<absolute-url>"`)
 * for dragging a VFS FILE out of the browser to the OS file system. The file's
 * bytes are read HOST-side into a `blob:` URL (revoked after 60s); the returned
 * descriptor is a plain STRING, so no host object crosses into the compartment —
 * the app sets it via `payload.setData("DownloadURL", …)` on dragstart. Returns
 * null for folders / aliases / empty files (nothing to export). Chromium-only
 * (other engines ignore the DownloadURL type, leaving the internal drag intact).
 */
export async function downloadDescriptor(path: string): Promise<string | null> {
  const s = await _stat(path);
  if (!s || s.type === "folder" || s.type === "alias") return null;
  const blob = await _readBlob(path);
  if (!blob || blob.size === 0) return null;
  const url = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  const mime = blob.type || "application/octet-stream";
  let abs = url;
  try { abs = new URL(url, location.href).href; } catch { /* blob: is already absolute */ }
  return `${mime}:${descriptorName(path, mime)}:${abs}`;
}
