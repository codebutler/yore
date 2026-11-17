// Archiver extraction — the shared write path plus the headless
// "smart Extract" used by the Filer/Desktop context-menu plugin action
// (manifest `fileActions` → runFileAction; see sdk/system/files/internal/file-actions.js).
//
// DOM-free (same posture as store.ts): the engine touches only Worker/
// Blob, and the file pickers/alertDialog/promptDialog are UI-primitive services,
// not element construction. The pure top-level heuristic lives in tree.ts
// (topLevelNames) so it stays bun-testable; everything here needs the
// Worker-backed engine, so it can't run headless.
//
// store.ts (the interactive window) shares buildExtractRecord / the dir
// helpers / the password prompts from here rather than keeping its own
// copy — one extraction implementation, two entry points.

import { mkdir, readBlob, stat as vfsStat, uniqueName } from "../../sdk/system/files.ts";
import {
  writeImportedRecord as vfsWrite,
  type WriteRecord,
} from "../../sdk/system/files/import.ts";
import { progressDialog, alertDialog, promptDialog } from "../../sdk/system/dialog.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { recordForFile } from "../../shell/file-manager/external-drop.ts";
import { open as openArchive, type ArchiveReader } from "../../sdk/lib/archive.ts";
import { segs, topLevelNames, baseNameNoExt, isRealOsType, type ArchiveEntry } from "./tree.ts";

// An open archive (sdk/lib/archive.ts: libarchive or StuffIt behind it).
export type ArchiveHandle = ArchiveReader;

/** One entry's data fork as a File named after it. */
export async function extractFile(handle: ArchiveHandle, entry: ArchiveEntry): Promise<File> {
  return new File([new Uint8Array(await handle.read(entry.path))], entry.name || "file");
}

export function joinPath(base: string, name: string): string {
  return base === "/" ? "/" + name : base + "/" + name;
}

function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

// mkdir each segment of `segments` under `rootAbs`, returning the deepest
// path. mkdir is idempotent for folders, so a pre-existing chain is fine.
export async function ensureDirChain(rootAbs: string, segments: string[]): Promise<string> {
  let cur = rootAbs;
  for (const seg of segments) {
    cur = joinPath(cur, seg);
    try {
      await mkdir(cur);
    } catch {
      /* already exists / race — mkdir is idempotent for folders */
    }
  }
  return cur;
}

// Turn one extracted entry into the VFS record to write. A StuffIt entry
// carrying a resource fork becomes a single classic-Mac record (blob = data
// fork, forks.rsrc = resource fork, macType/macCreator/finderFlags) — the
// PR #648 xattr model, so the fork survives into the VFS and the file opens
// in Executor. Everything else classifies exactly like an OS drop
// (recordForFile → image/text/audio/…), with Finder type/creator stamped on
// when the archive supplied them.
export async function buildExtractRecord(
  handle: ArchiveHandle,
  e: ArchiveEntry,
  file: File,
): Promise<WriteRecord> {
  const mac = e.mac;
  if (mac?.rsrcLen) {
    const rsrc = await handle.resourceFork(e.path);
    if (rsrc && rsrc.length) {
      const record: WriteRecord = {
        type: "file",
        kind: null,
        mime: "application/octet-stream",
        blob: file,
        size: file.size,
        origName: e.name,
        creator: "executor",
        forks: { rsrc: new Blob([new Uint8Array(rsrc)]) },
      };
      if (isRealOsType(mac.type)) record.macType = mac.type;
      if (isRealOsType(mac.creator)) record.macCreator = mac.creator;
      if (mac.finderFlags) record.finderFlags = mac.finderFlags;
      if (mac.type === "APPL") record.icon = "px-apple";
      return record;
    }
  }
  const { record } = await recordForFile(file);
  if (mac) {
    if (isRealOsType(mac.type)) record.macType = mac.type;
    if (isRealOsType(mac.creator)) record.macCreator = mac.creator;
    if (mac.finderFlags) record.finderFlags = mac.finderFlags;
  }
  return record;
}

// List an archive's entries, prompting for a password when even the
// headers are encrypted (so the listing itself is locked).
export async function listWithPassword(
  handle: ArchiveHandle,
  parent: Window | null,
): Promise<ArchiveEntry[]> {
  try {
    return await handle.entries();
  } catch (err) {
    if (await handle.isEncrypted()) {
      if (await promptForPassword(handle, parent)) return handle.entries();
    }
    throw err;
  }
}

// Loop a password prompt until the archive unlocks or the user cancels.
// `parent` is the Archiver window the archive is open in, so the prompt is a
// sheet on it; the Filer "Extract Here" path (no window at all) passes null and
// gets the centered screen modal.
export async function promptForPassword(
  handle: ArchiveHandle,
  parent: Window | null,
): Promise<boolean> {
  for (;;) {
    const pw = await promptDialog("This archive is password-protected. Enter password:", {
      parent,
      title: "Encrypted archive",
      okLabel: "Unlock",
    });
    if (pw == null) return false;
    try {
      await handle.unlock(pw);
      await handle.entries();
      return true;
    } catch {
      await alertDialog("Wrong password — try again.", {
        parent,
        title: "Encrypted archive",
      });
    }
  }
}

// Extract one entry, prompting for a password if the bytes are encrypted
// and we haven't unlocked yet.
export async function unlockedExtract(
  handle: ArchiveHandle,
  entry: ArchiveEntry,
  parent: Window | null,
): Promise<File> {
  try {
    return await extractFile(handle, entry);
  } catch (err) {
    if (await handle.isEncrypted()) {
      if (await promptForPassword(handle, parent)) return extractFile(handle, entry);
    }
    throw err;
  }
}

// Where each entry lands, relative to the extraction root.
// When `topRename` is set, the top-level path segment is swapped for it
// (collision-safe alongside-extraction — see extractArchiveInPlace).
function targetFor(e: ArchiveEntry, topRename: string | null) {
  const dirSegs = segs(e.dir);
  let name = e.name;
  if (topRename) {
    if (dirSegs.length) dirSegs[0] = topRename;
    else name = topRename; // the lone root-level file itself
  }
  return { dirSegs, name };
}

// Result of a headless extraction — surfaced by extractArchiveInPlace's
// caller (the context-menu action) for a completion status if it wants.
export interface ExtractResult {
  destPath: string; // folder the contents landed in (parent, or the new wrap dir)
  wrapped: boolean; // true when a new <name>/ folder was created
  extracted: number;
  failed: number;
  cancelled: boolean; // true when the user cancelled mid-extraction
}

function errorMessage(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("message" in error)) return undefined;
  return typeof error.message === "string" ? error.message : undefined;
}

// Smart "Extract" for the shell context menu: open the archive at `path`
// and extract it into the archive's own folder.
//   • more than one top-level item → create a fresh folder named after the
//     archive (uniquified) and extract into it, so nothing scatters loose.
//   • exactly one top-level item (a lone file, or one wrapping folder) →
//     extract alongside the archive, uniquifying that top-level name so an
//     existing file/folder is never clobbered.
// Reads/writes go through the VFS, whose change notifications refresh Filer
// and the Desktop automatically — no explicit re-render needed.
// Filer's "Extract Here" file action: no Archiver window is involved, so every
// dialog below is deliberately a centered screen modal (no `parent`).
export async function extractArchiveInPlace(path: string): Promise<ExtractResult | null> {
  const entry = await vfsStat(path).catch(() => null);
  if (!entry) {
    await alertDialog(`Can't find "${path}".`, { title: "Extract" });
    return null;
  }
  const name = entry.name || "archive";
  const parent = dirname(path);

  let blob: Blob;
  try {
    blob = await readBlob(path);
  } catch (err) {
    await alertDialog(`Can't read "${name}" — ${errorMessage(err) || "read failed"}.`, {
      title: "Extract",
    });
    return null;
  }

  let handle: ArchiveHandle;
  let entries: ArchiveEntry[];
  try {
    handle = await openArchive(blob);
  } catch (err) {
    console.warn("[archiver] extract: open failed", err);
    await alertDialog(`Can't open "${name}" — it may be corrupt or an unsupported format.`, {
      title: "Extract",
    });
    return null;
  }

  try {
    try {
      entries = await listWithPassword(handle, null);
    } catch (err) {
      console.warn("[archiver] extract: list failed", err);
      await alertDialog(`Can't read the contents of "${name}".`, { title: "Extract" });
      return null;
    }
    if (!entries.length) {
      await alertDialog(`"${name}" is empty — nothing to extract.`, { title: "Extract" });
      return null;
    }

    const tops = topLevelNames(entries);
    const wrapped = tops.length > 1;

    let root: string;
    let topRename: string | null = null;
    if (wrapped) {
      const folderName = await uniqueName(parent, baseNameNoExt(name));
      root = joinPath(parent, folderName);
      try {
        await mkdir(root);
      } catch (err) {
        await alertDialog(
          `Can't create "${folderName}" — ${errorMessage(err) || "write failed"}.`,
          { title: "Extract" },
        );
        return null;
      }
    } else {
      // Single top-level item extracted alongside the archive — uniquify
      // its name so we never overwrite an existing file/folder.
      root = parent;
      const top = tops[0];
      if (top === undefined) throw new Error("Archive has no top-level item to extract");
      topRename = await uniqueName(parent, top);
    }

    // Progress dialog: a determinate n/total bar that auto-closes when the
    // extraction finishes, with a Cancel that stops mid-run. Non-modal, so
    // the desktop stays usable. For a tiny/instant archive the async mount
    // may resolve after close() has already fired — the dialog then never
    // paints (its own settled-teardown), so small extracts don't flash.
    let cancelled = false;
    const readCancelled = () => cancelled;
    const total = entries.length;
    const prog = progressDialog({ title: "Extract", message: `Extracting “${name}”…` }, () => {
      cancelled = true;
    });
    prog.setProgress(0);

    let done = 0;
    let failed = 0;
    try {
      for (const e of entries) {
        if (readCancelled()) break;
        try {
          const file = await unlockedExtract(handle, e, null);
          const { dirSegs, name: outName } = targetFor(e, topRename);
          const dirAbs = await ensureDirChain(root, dirSegs);
          const record = await buildExtractRecord(handle, e, file);
          await vfsWrite(joinPath(dirAbs, outName), record);
          done += 1;
        } catch (err) {
          console.warn("[archiver] extract failed for", e.path, err);
          failed += 1;
        }
        prog.setMessage(`Extracting “${name}”…  ${String(done + failed)}/${String(total)}`);
        prog.setProgress((done + failed) / total);
      }
    } finally {
      prog.close();
    }

    const hasNoSuccessfulFiles = () => done === 0;
    const hasFailures = () => failed > 0;
    if (!readCancelled() && hasFailures() && hasNoSuccessfulFiles()) {
      await alertDialog(`Couldn't extract "${name}".`, { title: "Extract" });
    }
    return { destPath: root, wrapped, extracted: done, failed, cancelled };
  } finally {
    handle.close();
  }
}
