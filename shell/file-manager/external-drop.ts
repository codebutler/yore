// External file drag-and-drop import. Brings OS-dragged files into
// userFS as proper typed records (note / image / music / movie / file),
// classified by magic-byte sniff so the extension is never the source
// of truth.
//
// A drop is a FULL, one-time COPY: every dropped file's bytes are
// snapshotted into userFS (Blobs structured-clone into IDB) with no
// reference back to the original on disk, so the browser never re-prompts
// for disk access on a later read. To work against live host files
// instead, mount the host folder (sdk/system/files/internal/host-mount.ts).
//
// Storage backing varies by type — apps don't see it, they go through
// vfs.readURL/readBlob:
//   text   → type='note',  body: string     (editable in Notes)
//   image  → type='image', body: data URL   (editable in Paint)
//   audio  → type='music', blob: Blob       (played by Amp)
//   video  → type='movie', blob: Blob
//   other  → type='file',  blob: Blob       (object URL in new tab)
//
// Directories arrive as value-only trees, including empty folders.

import type { FileIcon } from "../../sdk/system/files/internal/entries.ts";
import type { IngestPlan } from "../../sdk/system/files/internal/plugins.ts";
import { boundFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import type { AppVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { reportFileOperation } from "./file-operations.ts";
import { notify } from "../../sdk/system/notify.ts";
import { pluginsFoldClaiming, loadPlugin } from "../../sdk/system/files/internal/plugins.ts";
import { sniffMagic } from "../../sdk/system/files/internal/magic.ts";
import { SNIFF_HEAD_BYTES } from "../../sdk/system/files/internal/magic-contract.ts";
import type { ExternalDropFile } from "../../sdk/gui/toolkit.ts";

// Map a magic-sniffed kind to a pixelarticon glyph class — used as a
// fallback for the catch-all `file` type where there's no per-type
// curated glyph. Image/audio/video/note get their glyphs from
// icon-glyph.js based on `type`.
const KIND_ICONS: Partial<Record<string, string>> = {
  audio: "px-volume-1",
  video: "px-video",
  image: "px-image",
  doc: "px-file-text",
  archive: "px-archive",
};
function iconForKindMime(kind: string | null, mime: string): FileIcon {
  if (kind && KIND_ICONS[kind]) return { base: KIND_ICONS[kind] };
  if (mime === "application/pdf") return { base: "px-file-text" };
  return { base: "px-file" };
}

// Drop the trailing extension off a filename so the entry name reads
// the way other VFS entries do. Leading dots stay (".env" → ".env"),
// and an extensionless name is returned unchanged.
function stripExt(name: string) {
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

async function readAsDataURL(blob: Blob): Promise<string> {
  // FileReader is a browser peer, not a document encoding requirement. Encode
  // the original bytes on either host; do not decode/recompress imported PNGs.
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunks: string[] = [];
  const step = 3 * 8192; // Full base64 groups; only the last chunk needs padding.
  for (let offset = 0; offset < bytes.length; offset += step) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + step))));
    if (offset && offset % (step * 32) === 0)
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return `data:${blob.type || "application/octet-stream"};base64,${chunks.join("")}`;
}

// Paint's <img>.src path can decode any of these. SVG is handled by
// the text route (kept inline as a Note) since Paint doesn't render
// vector content onto its canvas.
const BRUSH_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]);

function makeBlob(file: Blob, mime: string) {
  // Slice clones the bytes into a detached Blob — clipping the
  // lifetime to userFS instead of keeping the DataTransferItem alive.
  return file.slice(0, file.size, mime);
}

// Offer one incoming file to the VFS plugins' ingest fold (a container
// format — MacBinary etc. — collapsing into one record-with-xattrs; see
// sdk/system/files/internal/plugins.ts). Cheap name gate first; full bytes only read when a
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
      const plan = mod.foldIngest?.(name, bytes);
      // Pinned fold plugins are synchronous; retain the original await's yield.
      await Promise.resolve();
      if (plan) return await plan;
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
export async function recordForFile(file: File): Promise<IngestPlan> {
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
        record: {
          type: "txt",
          ...(kind ? { kind } : {}),
          mime,
          creator: "text",
          body,
          origName: baseName,
        },
      };
    }
  }

  // Raster image → Brush (editable). Data URL keeps Brush's loader path
  // (single <img>.src ingest) unchanged.
  if (kind === "image" && BRUSH_MIMES.has(mime)) {
    const body = await readAsDataURL(file).catch(() => null);
    if (typeof body === "string" && body.startsWith("data:")) {
      return {
        nameHint: title,
        record: { type: "image", kind, mime, creator: "brush", body, origName: baseName },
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

  // Keep imported videos as movie records.
  if (kind === "video") {
    return {
      nameHint: title,
      record: {
        type: "movie",
        kind,
        mime,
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
      ...(kind ? { kind } : {}),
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
function createImportSession() {
  const imports = new Set<Promise<string[]>>();
  let closing: Promise<void> | null = null;
  return {
    get closing() {
      return closing !== null;
    },
    dispose(): Promise<void> {
      return (closing ??= Promise.resolve().then(async () => {
        const results = await Promise.allSettled(imports);
        const failures = results.flatMap((result): unknown[] =>
          result.status === "rejected" ? [result.reason] : [],
        );
        if (failures.length === 1) throw failures[0];
        if (failures.length)
          throw new AggregateError(failures, "External file import cleanup failed");
      }));
    },
    import(
      files: readonly ExternalDropFile[] | readonly File[],
      destFolder: string,
    ): Promise<string[]> {
      if (closing) return Promise.reject(new Error("External file import session has ended"));
      const owner = boundFileSystem();
      const imported = reportFileOperation("Couldn’t import files", async () => {
        const snapshots = await Promise.allSettled(
          files.map(async (file) =>
            file instanceof File
              ? {
                  name: file.name,
                  mime: file.type,
                  bytes: new Uint8Array(await file.arrayBuffer()),
                }
              : file,
          ),
        );
        const failures = snapshots.flatMap((result): unknown[] =>
          result.status === "rejected" ? [result.reason] : [],
        );
        if (failures.length === 1) throw failures[0];
        if (failures.length)
          throw new AggregateError(failures, "Could not snapshot imported files");
        return importFiles(
          snapshots.map((result) => (result as PromiseFulfilledResult<ExternalDropFile>).value),
          destFolder,
          owner,
        );
      });
      imports.add(imported);
      void imported.then(
        () => imports.delete(imported),
        () => imports.delete(imported),
      );
      return imported;
    },
  };
}
let importSession = createImportSession();
/** Where files dropped from outside on a window (not on a folder) land: the
 *  Desktop, as when they are dropped on the desktop itself. */
export function outsideDropFolder(): string {
  return boundFileSystem().folder("desktop");
}

export function beginExternalDropImports(): () => Promise<void> {
  if (importSession.closing) importSession = createImportSession();
  const owned = importSession;
  return () => owned.dispose();
}

/** Files dropped from outside Yore on a widget that takes file drops (not on
 *  a folder): imported to the Desktop, their paths for the widget. The
 *  desktop's `externalFiles` host service (shell/desktop-host-services.ts).
 *  Once the desktop has ended nothing is imported, and that is reported. */
export function importOutsideDrop(files: readonly ExternalDropFile[]): Promise<string[]> {
  const session = importSession;
  if (session.closing) {
    reportEndedDrop(files.length);
    return Promise.resolve([]);
  }
  // A failed import is reported where it fails (reportFileOperation); the
  // widget is given no paths.
  return session.import(files, outsideDropFolder()).catch(() => []);
}

/** A drop that arrived after the desktop ended: said in the console always,
 *  and as a notification where one can still be shown. */
function reportEndedDrop(count: number): void {
  const message = `the desktop has ended: ${String(count)} dropped file${count === 1 ? " was" : "s were"} not imported`;
  console.warn(`[external-drop] ${message}`);
  try {
    reportOutsideDropError(new Error(message));
  } catch {
    // No desktop to notify on any more; the console line stands.
  }
}

/** The dropped files could not be read at all. */
export function reportOutsideDropError(error: unknown): void {
  notify(`Couldn’t read dropped files: ${error instanceof Error ? error.message : String(error)}`);
}

export function importDropFilesInto(files: File[], destFolder: string): Promise<string[]> {
  return importSession.import(files, destFolder);
}

function validateEntries(entries: readonly ExternalDropFile[], unique = false): void {
  const names = new Set<string>();
  for (const entry of entries) {
    if (
      !entry.name ||
      entry.name === "." ||
      entry.name === ".." ||
      entry.name.includes("/") ||
      entry.name.includes("\\") ||
      entry.name.includes("\0")
    )
      throw new Error(`Invalid dropped filename: ${entry.name}`);
    if (unique && names.has(entry.name))
      throw new Error(`Duplicate dropped filename: ${entry.name}`);
    names.add(entry.name);
    if ("children" in entry) validateEntries(entry.children, true);
  }
}

async function importFiles(
  entries: readonly ExternalDropFile[],
  destination: string,
  files: AppVfs,
) {
  validateEntries(entries);
  const paths: string[] = [];
  for (const entry of entries) {
    const staging = `${destination === "/" ? "" : destination}/.import-${crypto.randomUUID()}`;
    let ownedId: string | undefined;
    try {
      async function writeEntry(item: ExternalDropFile, path: string): Promise<string> {
        if ("children" in item) {
          const folder = await files.mkdir(path);
          if (path === staging) ownedId = folder.id;
          for (const child of item.children) await writeEntry(child, `${path}/${child.name}`);
          return item.name;
        }
        const built = await recordForFile(
          new File([Uint8Array.from(item.bytes)], item.name, { type: item.mime }),
        );
        const written = await files.write(path, built.record);
        if (path === staging) ownedId = written.id;
        return built.nameHint;
      }
      const preferred = await writeEntry(entry, staging);
      const name = await files.uniqueName(destination, preferred);
      if (ownedId === undefined) throw new Error("Imported staging entry has no file id");
      const published = await files.renameById(ownedId, { name, overwrite: false });
      if (published.path == null) throw new Error("Imported file has no published path");
      paths.push(published.path);
    } catch (error) {
      try {
        if (ownedId && (await files.pathFor(ownedId)) === staging) await files.remove(staging);
      } catch (cleanup) {
        throw new AggregateError(
          [error, cleanup],
          `Import failed; cleanup also failed for ${staging}. Imported: ${paths.join(", ") || "none"}`,
        );
      }
      throw new Error(
        `Could not import ${entry.name}: ${error instanceof Error ? error.message : String(error)}. Imported: ${paths.join(", ") || "none"}`,
        { cause: error },
      );
    }
  }
  return paths;
}

export function importExternalDropFilesInto(
  files: readonly ExternalDropFile[],
  destFolder: string,
): Promise<string[]> {
  return importSession.import(files, destFolder);
}
