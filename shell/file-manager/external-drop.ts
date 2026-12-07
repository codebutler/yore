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

import { boundFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import type { AppVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { reportFileOperation } from "./file-operations.ts";
import { notify } from "../../sdk/system/notify.ts";
import type { ExternalDropFile } from "../../sdk/gui/toolkit.ts";
import { recordForFile } from "../../sdk/system/files/ingest.ts";
export { recordForFile };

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
