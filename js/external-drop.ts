// External file drag-and-drop import. Brings OS-dragged files into
// userFS as proper typed records (note / image / music / movie / file),
// classified by magic-byte sniff so the extension is never the source
// of truth.
//
// A drop is a FULL, one-time COPY: every dropped file's bytes are
// snapshotted into userFS (Blobs structured-clone into IDB) with no
// reference back to the original on disk, so the browser never re-prompts
// for disk access on a later read. To work against live host files
// instead, mount the host folder (js/vfs/host-mount.ts).
//
// Storage backing varies by type — apps don't see it, they go through
// vfs.readURL/readBlob:
//   text   → type='note',  body: string     (editable in Notes)
//   image  → type='image', body: data URL   (editable in Paint)
//   audio  → type='music', blob: Blob       (played by Amp)
//   video  → type='movie', blob: Blob       (played by Flick)
//   other  → type='file',  blob: Blob       (object URL in new tab)
//
// Directories are skipped — only files land. (DirectoryHandle recursion
// would be a larger feature.)

import { write as vfsWrite, uniqueName } from "./vfs/index.ts";
import { pluginsFoldClaiming, loadPlugin } from "./vfs/plugins.js";
import { sniffMagic } from "./magic.ts";
import { SNIFF_HEAD_BYTES } from "./magic-core.ts";
import type { ExternalDropFile } from "../sdk/gui/toolkit.ts";

// True iff a DataTransfer is carrying OS files (the "Files" type is
// stamped by the browser for cross-origin file drags).
export function dataTransferHasFiles(dt: { types?: ArrayLike<string> } | null | undefined) {
  if (!dt || !dt.types) return false;
  for (const t of Array.from(dt.types)) if (t === "Files") return true;
  return false;
}

// Walk a DataTransfer's items list and return the dropped File objects.
// The bytes are copied into userFS at import time, so no live OS handle
// is retained (see the module header). Returns File[].
export function extractDropFiles(dataTransfer: DataTransfer): File[] {
  if (!dataTransfer) return [];
  const out: File[] = [];
  const items = dataTransfer.items;
  if (items && items.length) {
    for (const item of items) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) out.push(file);
    }
    return out;
  }
  // Fallback for legacy DataTransfer.files.
  if (dataTransfer.files) {
    for (const file of dataTransfer.files) out.push(file);
  }
  return out;
}

// Map a magic-sniffed kind to a pixelarticon glyph class — used as a
// fallback for the catch-all `file` type where there's no per-type
// curated glyph. Image/audio/video/note get their glyphs from
// icon-glyph.js based on `type`.
const KIND_ICONS: Record<string, string> = {
  audio: "px-volume-1",
  video: "px-video",
  image: "px-image",
  doc: "px-file-text",
  archive: "px-archive",
};
function iconForKindMime(kind: string | null, mime: string) {
  if (kind && KIND_ICONS[kind]) return KIND_ICONS[kind];
  if (mime === "application/pdf") return "px-file-text";
  return "px-file";
}

// Drop the trailing extension off a filename so the entry name reads
// the way other VFS entries do. Leading dots stay (".env" → ".env"),
// and an extensionless name is returned unchanged.
function stripExt(name: string | string[]) {
  if (!name) return "untitled";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return name;
  return name.slice(0, dot);
}

// Read the first `n` bytes of a Blob/File as a Uint8Array — enough to
// run sniffMagic (real libmagic wants a deeper head than a signature
// table did; SNIFF_HEAD_BYTES covers offsets like ISO9660's 32 KB).
// Returns null on read failure or empty file.
async function readMagicBytes(file: Blob, n = SNIFF_HEAD_BYTES) {
  try {
    const slice = file.slice(0, Math.min(n, file.size));
    const buf = await slice.arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

function readAsDataURL(blob: Blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error("FileReader failed"));
    r.readAsDataURL(blob);
  });
}

// Paint's <img>.src path can decode any of these. SVG is handled by
// the text route (kept inline as a Note) since Paint doesn't render
// vector content onto its canvas.
const PAINT_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]);

function makeBlob(file: Blob, mime: string) {
  // Slice clones the bytes into a detached Blob — clipping the
  // lifetime to userFS instead of keeping the DataTransferItem alive.
  return file.slice(0, file.size, mime);
}

// Offer one incoming file to the VFS plugins' ingest fold (a container
// format — MacBinary etc. — collapsing into one record-with-xattrs; see
// js/vfs/plugins.js). Cheap name gate first; full bytes only read when a
// plugin actually claims the name. Returns the plugin's
// { nameHint, record } plan or null (→ normal classify path).
async function tryPluginFold(file: File) {
  const name = file.name || "";
  const claimants = pluginsFoldClaiming(name);
  if (!claimants.length) return null;
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
  for (const p of claimants) {
    try {
      const mod = await loadPlugin(p);
      const plan = await mod.foldIngest?.(name, bytes);
      if (plan) return plan;
    } catch (err) {
      console.warn("[external-drop] plugin fold failed:", p.id, name, err);
    }
  }
  return null;
}

// Decide what record to write for one dropped File. Magic bytes drive
// routing; the result is a proper-type record (never `blob`). Exported
// because it's the canonical "classify a File into a VFS record" helper
// — the Archiver app reuses it so extracted files land as the same
// proper types (image/music/movie/note/file) an OS drop would produce.
export async function recordForFile(file: File) {
  // VFS plugins get first claim — a container format folds into one
  // record-with-xattrs and skips the generic routing entirely.
  const folded = await tryPluginFold(file);
  if (folded) return folded;

  const sample = await readMagicBytes(file);
  const sniff = sample ? await sniffMagic(sample) : null;
  // Sniff is authoritative over the browser-supplied MIME.
  const mime = sniff?.mime || file.type || "application/octet-stream";
  const kind = sniff?.kind || null;
  const baseName = file.name || "untitled";
  const title = stripExt(baseName);

  // Text → Text app (editable). Plain-text files (and SVG, treated as
  // editable XML) become `txt` records that open in the plaintext
  // editor — Stickies is reserved for records the user creates as
  // sticky notes through its own UI. (libmagic classifies SVG under the
  // image family, so match it by mime, not kind.)
  if (mime === "image/svg+xml" || (kind === "doc" && mime.startsWith("text/"))) {
    const body = await file.text().catch(() => null);
    if (body != null) {
      return {
        nameHint: title,
        record: { type: "txt", kind, mime, creator: "text", body, origName: baseName },
      };
    }
  }

  // Raster image → Paint (editable). Data URL keeps Paint's loader path
  // (single <img>.src ingest) unchanged.
  if (kind === "image" && PAINT_MIMES.has(mime)) {
    const body = await readAsDataURL(file).catch(() => null);
    if (typeof body === "string" && body.startsWith("data:")) {
      return {
        nameHint: title,
        record: { type: "image", kind, mime, creator: "paint", body, origName: baseName },
      };
    }
  }

  // Audio → Amp (play via <audio> after vfs.readURL).
  if (kind === "audio") {
    return {
      nameHint: title,
      record: {
        type: "music",
        kind,
        mime,
        creator: "amp",
        blob: makeBlob(file, mime),
        size: file.size,
        title,
        origName: baseName,
      },
    };
  }

  // Video → Flick (play via <video> after vfs.readURL).
  if (kind === "video") {
    return {
      nameHint: title,
      record: {
        type: "movie",
        kind,
        mime,
        creator: "flick",
        blob: makeBlob(file, mime),
        size: file.size,
        title,
        origName: baseName,
      },
    };
  }

  // Catch-all for PDF / archive / unknown. PDFs route to Viewer via
  // file-opener's mime check; other file types have no structural handler
  // and open via object URL through file-opener.
  return {
    nameHint: title,
    record: {
      type: "file",
      kind,
      mime,
      blob: makeBlob(file, mime),
      size: file.size,
      origName: baseName,
      icon: iconForKindMime(kind, mime),
    },
  };
}

// Write the extracted files into destFolder as the appropriate record
// type (note / image / music / movie / file). Returns the absolute
// paths of the successful writes (in input order — gaps for failures,
// so callers shouldn't index-align with `extracted`).
export async function importDropFilesInto(files: File[], destFolder: string) {
  const paths = [];
  for (const file of files) {
    let built;
    try {
      built = await recordForFile(file);
    } catch (err) {
      console.warn("[external-drop] classify failed for", file?.name, err);
      continue;
    }
    const { nameHint, record } = built;
    const finalName = await uniqueName(destFolder, nameHint);
    const dst = destFolder === "/" ? "/" + finalName : destFolder + "/" + finalName;
    try {
      await vfsWrite(dst, record);
      paths.push(dst);
    } catch (err) {
      console.warn("[external-drop] failed to import", nameHint, err);
    }
  }
  return paths;
}

export function importExternalDropFilesInto(
  files: readonly ExternalDropFile[],
  destFolder: string,
): Promise<string[]> {
  return importDropFilesInto(
    files.map(
      (file) =>
        new File([Uint8Array.from(file.bytes)], file.name, {
          type: file.mime || "application/octet-stream",
        }),
    ),
    destFolder,
  );
}
