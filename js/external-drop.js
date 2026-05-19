// External file drag-and-drop import. Brings files from the OS into
// userFS as `blob`-type records.
//
// Hybrid persistence: we always keep a snapshot Blob (works in every
// browser), and additionally store the FileSystemFileHandle when the
// browser exposes one (Chromium today, via
// DataTransferItem.getAsFileSystemHandle()). The handle survives an
// IDB round-trip because handles are structured-cloneable, but reads
// through it require a fresh permission grant in each session — that's
// why the snapshot is the always-on fallback.
//
// Directories are skipped for now — only files land. (The handle for a
// directory would be a FileSystemDirectoryHandle; recursing into one
// would be a larger feature.)

import { write as vfsWrite, uniqueName } from './vfs/index.js';

// True iff a DataTransfer is carrying OS files (the "Files" type is
// stamped by the browser for cross-origin file drags).
export function dataTransferHasFiles(dt) {
  if (!dt || !dt.types) return false;
  for (const t of dt.types) if (t === 'Files') return true;
  return false;
}

// Walk a DataTransfer's items list, pairing each file with an optional
// FileSystemFileHandle. Async because getAsFileSystemHandle is async.
// Returns [{ file: File, handle: FileSystemFileHandle|null }, ...].
export async function extractDropFiles(dataTransfer) {
  if (!dataTransfer) return [];
  const out = [];
  const items = dataTransfer.items;
  if (items && items.length) {
    for (const item of items) {
      if (item.kind !== 'file') continue;
      let handle = null;
      try {
        if (typeof item.getAsFileSystemHandle === 'function') {
          handle = await item.getAsFileSystemHandle();
          if (handle && handle.kind !== 'file') continue;
        }
      } catch { handle = null; }
      const file = item.getAsFile();
      if (!file) continue;
      out.push({ file, handle });
    }
    return out;
  }
  // Fallback for legacy DataTransfer.files (no handles available here).
  if (dataTransfer.files) {
    for (const file of dataTransfer.files) out.push({ file, handle: null });
  }
  return out;
}

// Map a MIME type to one of our pixelarticon glyph classes. Falls back
// to a generic file glyph. The result is stamped into entry.icon at
// import time so glyphForEntry returns the right thing everywhere.
const MIME_ICON_RULES = [
  [/^image\//,                                'px-image'],
  [/^audio\//,                                'px-volume-1'],
  [/^video\//,                                'px-video'],
  [/^application\/pdf$/,                      'px-file-text'],
  [/^application\/(zip|x-tar|x-7z|x-rar|gzip)/, 'px-archive'],
  [/^text\//,                                 'px-file-text'],
  [/^application\/(json|javascript|xml|x-sh|x-yaml)/, 'px-file-text'],
];
function iconForMime(mime) {
  if (mime) {
    for (const [re, ic] of MIME_ICON_RULES) if (re.test(mime)) return ic;
  }
  return 'px-file-text';
}

// Write the extracted files into destFolder as blob records. Returns
// the absolute paths of the successful writes (in input order — gaps
// for failures, so callers shouldn't index-align with `extracted`).
export async function importDropFilesInto(extracted, destFolder) {
  const paths = [];
  for (const { file, handle } of extracted) {
    const baseName = file.name || (handle && handle.name) || 'untitled';
    const finalName = await uniqueName(destFolder, baseName);
    const dst = destFolder === '/' ? '/' + finalName : destFolder + '/' + finalName;
    const mime = file.type || 'application/octet-stream';
    // Slice produces a detached Blob — clipping the lifetime to userFS
    // rather than keeping the underlying DataTransferItem alive.
    const blob = file.slice(0, file.size, mime);
    const record = {
      type: 'blob',
      mime,
      size: file.size,
      blob,
      origName: baseName,
      icon: iconForMime(mime),
    };
    if (handle) record.handle = handle;
    try {
      await vfsWrite(dst, record);
      paths.push(dst);
    } catch (err) {
      console.warn('[external-drop] failed to import', baseName, err);
    }
  }
  return paths;
}

// Read the freshest bytes available for a blob entry. Prefers the live
// FileSystemFileHandle (with permission), falls back to the stored
// snapshot Blob. Returns a Blob/File either way.
export async function readBlobEntry(entry) {
  if (!entry || entry.type !== 'blob') throw new Error('not a blob entry');
  if (entry.handle && typeof entry.handle.queryPermission === 'function') {
    try {
      let state = await entry.handle.queryPermission({ mode: 'read' });
      if (state === 'prompt' && typeof entry.handle.requestPermission === 'function') {
        state = await entry.handle.requestPermission({ mode: 'read' });
      }
      if (state === 'granted') return await entry.handle.getFile();
    } catch (err) {
      console.warn('[external-drop] live handle read failed, using snapshot:', err);
    }
  }
  return entry.blob;
}
