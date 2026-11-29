import { archiveErrorText } from "./archive-error.ts";
import { itemAt } from "../../sdk/std/array.ts";
// Archiver's per-window session state — open archive, current folder,
// selection, and the preview overlay. DOM-free (webworker lib): Blob/File/
// URL.createObjectURL are all webworker-legal, and the archive engine
// (engine.js) only touches Worker/Blob, never the document. `openFileDialog`/
// `alertDialog`/`promptDialog` are UI-primitive service modules (App SDK
// surface), not DOM element construction, so they're fine to call from
// here too — same as any other `js/` service import.
//
// view.ts reads these signals and renders widgets; index.ts wires window
// lifecycle (title, instance key) on top of `loadArchive`/`openFile`.

import { signal, computed, type ReadSignal } from "../../sdk/std/signal.ts";
import { stat as vfsStat, readBlob, mkdir, uniqueName, folder } from "../../sdk/system/files.ts";
import { writeImportedRecord as vfsWrite } from "../../sdk/system/files/import.ts";
import { alertDialog, openFolderDialog } from "../../sdk/system/dialog.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { open as openArchive } from "../../sdk/lib/archive.ts";
import {
  childrenOf,
  segs,
  summarize,
  formatSize,
  formatDate,
  typeLabel,
  entryVisual,
  baseNameNoExt,
  type ArchiveEntry,
  type MacForkInfo,
} from "./tree.ts";
import {
  type ArchiveHandle,
  extractFile,
  joinPath,
  ensureDirChain,
  buildExtractRecord,
  listWithPassword,
  unlockedExtract,
} from "./extract.ts";

// A rendered glyph for one entry: a `px-*` class string, or a raster icon
// decoded from the entry's bytes ({ fileImg } — the same shape paintGlyph / the
// toolkit Glyph widget accept). Real icons (classic-Mac forks, Windows PE, …)
// come from the shared VFS detection chain — see resolveEntryIcons.
export type IconSpec = string | { fileImg: string };

// Don't pull a whole file just to read an icon: a plugin that needs the data
// fork (Windows PE) reads the entire executable, so cap what we'll extract for
// icon detection. Resource forks (classic Mac) are small and always extracted.
const MAX_ICON_DATA_BYTES = 64 * 1024 * 1024;

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "oga", "flac", "m4a", "aac"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);
const TEXT_EXTS = new Set([
  "txt",
  "md",
  "markdown",
  "json",
  "js",
  "mjs",
  "ts",
  "css",
  "html",
  "htm",
  "xml",
  "csv",
  "tsv",
  "log",
  "ini",
  "cfg",
  "conf",
  "yml",
  "yaml",
  "sh",
  "py",
  "rb",
  "c",
  "h",
  "cpp",
  "java",
  "sql",
  "svg",
  "rs",
  "go",
  "toml",
]);

function extOf(name: string): string {
  const m = /\.([^.]+)$/.exec(name || "");
  return m?.[1]?.toLowerCase() ?? "";
}

export { formatSize, formatDate, typeLabel, entryVisual };
export type { MacForkInfo };

// One entry of a folder in the archive. A folder carries its whole path
// inside the archive, so a row stays meaningful when it is chosen from a
// column deeper than the current folder.
export type ArcRow =
  | { kind: "folder"; name: string; size: number; path: string[] }
  | { kind: "file"; name: string; size: number; mtime: number; entry: ArchiveEntry };

/** How the entries are shown: Filer's three views. */
export type ArchiverViewMode = "icons" | "list" | "columns";

const VIEW_KEY = "yore.archiver.view";

/** A row's path inside the archive, as segments. */
export function rowPath(r: ArcRow): string[] {
  return r.kind === "folder" ? r.path : segs(r.entry.path);
}

/** A row's identity: its kind and its path inside the archive. */
export function rowKey(r: ArcRow): string {
  return `${r.kind}:${rowPath(r).join("/")}`;
}

export type PreviewKind = "none" | "image" | "audio" | "video" | "pdf" | "text" | "unsupported";

export interface PreviewState {
  kind: PreviewKind;
  name: string;
  url: string | null;
  text: string;
  size: number;
}

const EMPTY_PREVIEW: PreviewState = { kind: "none", name: "", url: null, text: "", size: 0 };

export interface ArchiverStore {
  archiveOpen: ReadSignal<boolean>;
  archiveName: ReadSignal<string>;
  cwd: ReadSignal<string[]>;
  selected: ReadSignal<ArcRow | null>;
  rows: ReadSignal<ArcRow[]>;
  statusText: ReadSignal<string>;
  preview: ReadSignal<PreviewState>;
  canExtract: ReadSignal<boolean>;
  canView: ReadSignal<boolean>;
  canGoUp: ReadSignal<boolean>;
  viewMode: ReadSignal<ArchiverViewMode>;
  canGoBack: ReadSignal<boolean>;
  canGoForward: ReadSignal<boolean>;
  crumbs: ReadSignal<string[]>;
  /** Bumps as real icons finish decoding, so the view can re-render the entry
   *  table and swap the placeholder glyph for the icon. */
  iconVersion: ReadSignal<number>;

  loadArchive(path: string): Promise<void>;
  /** Go to a folder, remembering where we were for Back. */
  navigate(cwd: string[]): void;
  goUp(): void;
  goBack(): void;
  goForward(): void;
  /** Whether the archive has a folder at `cwd` (the root always). */
  isFolder(cwd: string[]): boolean;
  /** The names of the folders directly inside `cwd`. */
  folderNames(cwd: string[]): string[];
  /** The rows of any folder (column view): the same list while the archive
   *  stays open. */
  rowsAt(cwd: string[]): ArcRow[];
  setViewMode(mode: ArchiverViewMode): void;
  selectRow(row: ArcRow | null): void;
  openView(entry: ArchiveEntry): Promise<void>;
  closePreview(): void;
  doExtract(): Promise<void>;
  /** The Name-column glyph for a file entry: its real embedded icon (classic-
   *  Mac fork, Windows PE, …) once resolved, else a type glyph. */
  iconSpecFor(entry: ArchiveEntry): IconSpec;
  dispose(): void;
}

// `win` is the Archiver window this store drives: its "can't read / can't
// open" alerts and the encrypted-archive password prompt are about the archive
// THIS window has open, so they show as sheets on it.
export function createArchiverStore(win: Window | null): ArchiverStore {
  let handle: ArchiveHandle | null = null;
  let entries: ArchiveEntry[] = [];

  const archiveOpen = signal(false);
  const archiveName = signal("");
  const cwd = signal<string[]>([]);
  // Folders visited before (Back) and after (Forward) the current one.
  const back = signal<string[][]>([]);
  const forward = signal<string[][]>([]);
  const selected = signal<ArcRow | null>(null);
  const rowsSig = signal<ArcRow[]>([]);
  const preview = signal<PreviewState>(EMPTY_PREVIEW);
  const transientStatus = signal<string | null>(null);
  const iconVersion = signal(0);
  const saved = storage.get(VIEW_KEY);
  const viewMode = signal<ArchiverViewMode>(
    saved === "list" || saved === "columns" ? saved : "icons",
  );
  // Each folder's rows, built once per open archive.
  const listings = new Map<string, ArcRow[]>();

  // Decoded real icons (data URLs), keyed by archive-relative path. Filled
  // lazily after an archive lists (resolveEntryIcons); `iconGen` invalidates
  // an in-flight decode pass when a new archive loads.
  const entryIcons = new Map<string, string>();
  let iconGen = 0;

  let previewUrl: string | null = null;

  function revokePreviewUrl(): void {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = null;
    }
  }

  function rowsAt(at: string[]): ArcRow[] {
    if (!archiveOpen.get()) return [];
    const key = at.join("/");
    const cached = listings.get(key);
    if (cached) return cached;
    const { folders, files } = childrenOf(entries, at);
    const rows: ArcRow[] = [];
    for (const f of folders)
      rows.push({ kind: "folder", name: f.name, size: f.size, path: [...at, f.name] });
    for (const e of files)
      rows.push({ kind: "file", name: e.name, size: e.size || 0, mtime: e.mtime || 0, entry: e });
    listings.set(key, rows);
    return rows;
  }

  function render(): void {
    rowsSig.set(rowsAt(cwd.get()));
  }

  // The Name-column glyph for one file: its real embedded icon once decoded,
  // otherwise the extension/OSType-derived type glyph (entryVisual).
  function iconSpecFor(entry: ArchiveEntry): IconSpec {
    const url = entryIcons.get(entry.path);
    if (url) return { fileImg: url };
    return entryVisual(entry).icon;
  }

  // Ask the shared VFS detection chain for one entry's REAL icon (classic-Mac
  // fork icon, Windows PE icon, or a mime-family raster) by feeding it the
  // entry's bytes: its resource fork (extracted up front — small) and a lazy
  // data-fork reader (only pulled if a plugin like pe-icons actually needs it,
  // and skipped past the size cap). Returns a data URL, or null when nothing
  // yields an embedded icon.
  async function decodeEntryIcon(entry: ArchiveEntry): Promise<string | null> {
    if (!handle) return null;
    const mac = entry.mac;
    let rsrc: Blob | null = null;
    if (mac && mac.rsrcLen) {
      const forkBytes = await handle.resourceFork(entry.path);
      if (forkBytes && forkBytes.length) rsrc = new Blob([new Uint8Array(forkBytes)]);
    }
    const { detectBytes } = await import("../../sdk/system/files/internal/type-detect.ts");
    const det = await detectBytes({
      name: entry.name,
      size: entry.size || 0,
      macType: mac?.type,
      macCreator: mac?.creator,
      finderFlags: mac?.finderFlags,
      rsrc,
      readData: async () => {
        if (!handle || (entry.size || 0) > MAX_ICON_DATA_BYTES) return null;
        return extractFile(handle, entry);
      },
    });
    const icon = det?.icon;
    return icon && typeof icon === "object" && typeof icon.fileImg === "string"
      ? icon.fileImg
      : null;
  }

  // After an archive lists, resolve the real icon for every entry an icon
  // plugin claims (Mac forks, Windows PE, …) and bump `iconVersion` so the
  // table swaps its placeholder glyph. Runs in the background (icons pop in);
  // a newer archive load cancels it via `iconGen`. Gating on `pluginsClaiming`
  // keeps this a single codepath — a future icon plugin auto-applies here with
  // no change to Archiver, and non-claimed entries keep their instant glyph.
  async function resolveEntryIcons(list: ArchiveEntry[]): Promise<void> {
    const gen = ++iconGen;
    const { pluginsClaiming } = await import("../../sdk/system/files/internal/plugins.ts");
    for (const e of list) {
      if (entryIcons.has(e.path)) continue;
      // The cheap claims gate (name/extension + macType) decides whether any
      // icon plugin wants this entry, using the SAME registry as the VFS — so
      // a future plugin auto-applies and unclaimed entries keep their glyph.
      const claimEntry = { type: "file", name: e.name, origName: e.name, macType: e.mac?.type };
      if (!pluginsClaiming(claimEntry).length) continue;
      let url: string | null = null;
      try {
        url = await decodeEntryIcon(e);
      } catch {
        url = null;
      }
      if (gen !== iconGen) return; // a different archive loaded meanwhile
      if (url) {
        entryIcons.set(e.path, url);
        iconVersion.set(iconVersion.get() + 1);
      }
    }
  }

  function computeStatus(): string {
    const override = transientStatus.get();
    if (override != null) return override;
    if (!archiveOpen.get()) return "";
    const all = summarize(entries);
    const here = childrenOf(entries, cwd.get());
    let msg = `${String(all.count)} file${all.count === 1 ? "" : "s"} · ${formatSize(all.size)} total`;
    msg += ` · ${String(here.folders.length)} folder${here.folders.length === 1 ? "" : "s"}, ${String(here.files.length)} file${here.files.length === 1 ? "" : "s"} here`;
    const sel = selected.get();
    if (sel) {
      msg += `  —  selected: ${sel.name}`;
      if (sel.kind === "file") msg += ` (${formatSize(sel.size)})`;
    }
    return msg;
  }
  const statusText = computed(computeStatus);

  function show(next: string[]): void {
    cwd.set(next);
    selected.set(null);
    render();
  }
  function navigate(next: string[]): void {
    const here = cwd.get();
    if (next.join("/") === here.join("/")) return;
    back.set([...back.get(), here]);
    forward.set([]);
    show(next);
  }
  function goUp(): void {
    if (cwd.get().length) navigate(cwd.get().slice(0, -1));
  }
  function goBack(): void {
    const stack = back.get();
    const prev = stack.at(-1);
    if (!prev) return;
    back.set(stack.slice(0, -1));
    forward.set([cwd.get(), ...forward.get()]);
    show(prev);
  }
  function goForward(): void {
    const stack = forward.get();
    const next = itemAt(stack, 0);
    const rest = stack.slice(1);
    if (!next) return;
    forward.set(rest);
    back.set([...back.get(), cwd.get()]);
    show(next);
  }
  function folderNames(at: string[]): string[] {
    return childrenOf(entries, at).folders.map((f) => f.name);
  }
  function isFolder(at: string[]): boolean {
    const name = at.at(-1);
    return name === undefined || folderNames(at.slice(0, -1)).includes(name);
  }
  function selectRow(row: ArcRow | null): void {
    selected.set(row);
  }

  async function loadArchive(path: string): Promise<void> {
    const entry = await vfsStat(path).catch(() => null);
    if (!entry) {
      await alertDialog(`Can't find "${path}".`, { parent: win, title: "Archiver" });
      return;
    }
    const name = entry.name || "archive";
    archiveName.set(name);
    transientStatus.set("Opening…");
    let blob: Blob;
    try {
      blob = await readBlob(path);
    } catch (err) {
      await alertDialog(`Can't read "${name}" — ${archiveErrorText(err, "read failed")}.`, {
        parent: win,
        title: "Archiver",
      });
      transientStatus.set(null);
      return;
    }
    closePreview();
    if (handle) handle.close();
    handle = null;
    entries = [];
    listings.clear();
    entryIcons.clear();
    iconGen++; // cancel any in-flight decode pass from the previous archive
    cwd.set([]);
    back.set([]);
    forward.set([]);
    selected.set(null);
    archiveOpen.set(false);
    try {
      handle = await openArchive(blob);
      entries = await listWithPassword(handle, win);
    } catch (err) {
      console.warn("[archiver] open failed", err);
      await alertDialog(`Can't open "${name}" — it may be corrupt or an unsupported format.`, {
        parent: win,
        title: "Archiver",
      });
      transientStatus.set(null);
      return;
    }
    archiveOpen.set(true);
    transientStatus.set(null);
    show([]);
    // Decode real classic-Mac icons in the background — rows are already up;
    // each icon swaps in as it resolves.
    void resolveEntryIcons(entries);
  }

  async function doExtract(): Promise<void> {
    if (!handle) return;
    const sel = selected.get();
    let toExtract: ArchiveEntry[];
    switch (sel?.kind) {
      case "folder": {
        const prefix = sel.path.join("/") + "/";
        toExtract = entries.filter((e) => e.path.startsWith(prefix));
        break;
      }
      case "file":
        toExtract = [sel.entry];
        break;
      default:
        toExtract = entries;
    }
    if (!toExtract.length) return;

    const dest = await openFolderDialog({
      title: "Extract to folder",
      folder: folder("documents"),
      okLabel: "Extract Here",
    });
    if (!dest) return;

    // Extract into a fresh <archive-name>/ subfolder so we never clobber
    // existing files (WinRAR's "extract to <name>\" default).
    const folderName = await uniqueName(dest, baseNameNoExt(archiveName.get()));
    const root = joinPath(dest, folderName);
    try {
      await mkdir(root);
    } catch (err) {
      await alertDialog(
        `Can't create "${folderName}" — ${archiveErrorText(err, "write failed")}.`,
        { parent: win, title: "Archiver" },
      );
      return;
    }

    let done = 0;
    let failed = 0;
    for (const e of toExtract) {
      try {
        const file = await unlockedExtract(handle, e, win);
        const dirAbs = await ensureDirChain(root, segs(e.dir));
        const record = await buildExtractRecord(handle, e, file);
        await vfsWrite(joinPath(dirAbs, e.name), record);
        done += 1;
      } catch (err) {
        console.warn("[archiver] extract failed for", e.path, err);
        failed += 1;
      }
      transientStatus.set(`Extracting… ${String(done + failed)}/${String(toExtract.length)}`);
    }
    transientStatus.set(
      `Extracted ${String(done)} file${done === 1 ? "" : "s"} to ${root}${failed ? ` (${String(failed)} failed)` : ""}`,
    );
  }

  async function openView(entry: ArchiveEntry): Promise<void> {
    if (!handle) return;
    transientStatus.set(`Reading ${entry.name}…`);
    let file: File;
    try {
      file = await unlockedExtract(handle, entry, win);
    } catch (err) {
      await alertDialog(
        `Can't read "${entry.name}" — ${archiveErrorText(err, "extract failed")}.`,
        { parent: win, title: "Archiver" },
      );
      transientStatus.set(null);
      return;
    }
    closePreview();
    const ext = extOf(entry.name);
    if (IMAGE_EXTS.has(ext) || AUDIO_EXTS.has(ext) || VIDEO_EXTS.has(ext) || ext === "pdf") {
      previewUrl = URL.createObjectURL(file);
      const kind: PreviewKind = IMAGE_EXTS.has(ext)
        ? "image"
        : AUDIO_EXTS.has(ext)
          ? "audio"
          : VIDEO_EXTS.has(ext)
            ? "video"
            : "pdf";
      preview.set({ kind, name: entry.name, url: previewUrl, text: "", size: file.size });
    } else if (TEXT_EXTS.has(ext) || file.size < 256 * 1024) {
      const text = await file.text();
      preview.set({ kind: "text", name: entry.name, url: null, text, size: file.size });
    } else {
      preview.set({ kind: "unsupported", name: entry.name, url: null, text: "", size: file.size });
    }
    transientStatus.set(null);
  }

  function closePreview(): void {
    preview.set(EMPTY_PREVIEW);
    revokePreviewUrl();
  }

  function dispose(): void {
    closePreview();
    if (handle) handle.close();
    handle = null;
  }

  render();

  return {
    archiveOpen,
    archiveName,
    cwd,
    selected,
    rows: rowsSig,
    statusText,
    preview,
    canExtract: archiveOpen,
    canView: computed(() => selected.get()?.kind === "file"),
    canGoUp: computed(() => cwd.get().length > 0),
    viewMode,
    canGoBack: computed(() => back.get().length > 0),
    canGoForward: computed(() => forward.get().length > 0),
    crumbs: cwd,
    iconVersion,
    loadArchive,
    navigate,
    goUp,
    goBack,
    goForward,
    isFolder,
    folderNames,
    rowsAt,
    setViewMode(mode) {
      viewMode.set(mode);
      storage.set(VIEW_KEY, mode);
    },
    selectRow,
    openView,
    closePreview,
    doExtract,
    iconSpecFor,
    dispose,
  };
}
