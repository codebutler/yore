import { archiveErrorText } from "./archive-error.ts";
import { itemAt } from "../../sdk/std/array.ts";
// Archiver's per-window session state — open archive, current folder,
// selection, and the preview overlay. sdk/lib/archive.ts opens, reads and
// extracts the archive; this decides what is shown and what the user is told.
//
// view.ts reads these signals and renders widgets; index.ts wires window
// lifecycle (title, instance key) on top of `loadArchive`/`openFile`.

import { signal, computed, type ReadSignal } from "../../sdk/std/signal.ts";
import { stat as vfsStat, mkdir, uniqueName, folder } from "../../sdk/system/files.ts";
import { alertDialog, openFolderDialog } from "../../sdk/system/dialog.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { openFile, type ArchiveReader } from "../../sdk/lib/archive.ts";
import {
  childrenOf,
  segs,
  summarize,
  formatSize,
  baseNameNoExt,
  type ArchiveEntry,
} from "./tree.ts";
import { withPassword } from "./extract.ts";

// A rendered glyph for one entry: a `px-*` class string, or a raster icon
// decoded from the entry's bytes ({ fileImg } — the same shape paintGlyph / the
// toolkit Glyph widget accept). Real icons (classic-Mac forks, Windows PE, …)
// come from the archive library — see resolveEntryIcons.
export type IconSpec = string | { fileImg: string };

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
  /** A PDF's contents. */
  bytes?: Uint8Array;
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
  let handle: ArchiveReader | null = null;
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
  // otherwise the glyph for its kind of file.
  function iconSpecFor(entry: ArchiveEntry): IconSpec {
    const url = entryIcons.get(entry.path);
    if (url) return { fileImg: url };
    return entry.glyph ?? "file";
  }

  // After an archive lists, find each entry's real icon and bump `iconVersion`
  // so the table swaps its placeholder glyph. Runs in the background (icons pop
  // in); a newer archive load cancels it via `iconGen`.
  async function resolveEntryIcons(archive: ArchiveReader, list: ArchiveEntry[]): Promise<void> {
    const gen = ++iconGen;
    for (const e of list) {
      if (entryIcons.has(e.path)) continue;
      const url = await archive.icon(e.path).catch(() => null);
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
      const archive = await openFile(path);
      handle = archive;
      entries = await withPassword(archive, win, () => archive.entries());
      void resolveEntryIcons(archive, entries);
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
  }

  async function doExtract(): Promise<void> {
    const archive = handle;
    if (!archive || !entries.length) return;
    const sel = selected.get();
    // The selected file or folder, or everything.
    const paths =
      sel?.kind === "folder"
        ? [sel.path.join("/")]
        : sel?.kind === "file"
          ? [sel.entry.path]
          : undefined;

    const dest = await openFolderDialog({
      title: "Extract to folder",
      folder: folder("documents"),
      okLabel: "Extract Here",
    });
    if (!dest) return;

    // Extract into a fresh <archive-name>/ subfolder so we never clobber
    // existing files (WinRAR's "extract to <name>\" default).
    const folderName = await uniqueName(dest, baseNameNoExt(archiveName.get()));
    const root = `${dest === "/" ? "" : dest}/${folderName}`;
    try {
      await mkdir(root);
    } catch (err) {
      await alertDialog(
        `Can't create "${folderName}" — ${archiveErrorText(err, "write failed")}.`,
        { parent: win, title: "Archiver" },
      );
      return;
    }

    let done: number;
    let failed: number;
    try {
      ({ extracted: done, failed } = await withPassword(archive, win, () =>
        archive.extract(root, paths ? { paths } : {}, (progress) => {
          transientStatus.set(`Extracting… ${String(progress.done)}/${String(progress.total)}`);
        }),
      ));
    } catch (err) {
      await alertDialog(
        `Can't extract "${archiveName.get()}" — ${archiveErrorText(err, "write failed")}`,
        { parent: win, title: "Archiver" },
      );
      transientStatus.set(null);
      return;
    }
    transientStatus.set(
      `Extracted ${String(done)} file${done === 1 ? "" : "s"} to ${root}${failed ? ` (${String(failed)} failed)` : ""}`,
    );
  }

  async function openView(entry: ArchiveEntry): Promise<void> {
    const archive = handle;
    if (!archive) return;
    transientStatus.set(`Reading ${entry.name}…`);
    const ext = extOf(entry.name);
    const media: PreviewKind | null = IMAGE_EXTS.has(ext)
      ? "image"
      : AUDIO_EXTS.has(ext)
        ? "audio"
        : VIDEO_EXTS.has(ext)
          ? "video"
          : null;
    const { name, path } = entry;
    const size = entry.size ?? 0;
    let next: PreviewState;
    try {
      if (media) {
        const url = await withPassword(archive, win, () => archive.url(path));
        next = { kind: media, name, url, text: "", size };
      } else {
        const bytes = await withPassword(archive, win, () => archive.read(path));
        if (ext === "pdf") next = { kind: "pdf", name, url: null, text: "", size, bytes };
        else
          next =
            TEXT_EXTS.has(ext) || bytes.length < 256 * 1024
              ? { kind: "text", name, url: null, text: new TextDecoder().decode(bytes), size }
              : { kind: "unsupported", name, url: null, text: "", size: bytes.length };
      }
    } catch (err) {
      await alertDialog(`Can't read "${name}" — ${archiveErrorText(err, "extract failed")}`, {
        parent: win,
        title: "Archiver",
      });
      transientStatus.set(null);
      return;
    }
    preview.set(next);
    transientStatus.set(null);
  }

  function closePreview(): void {
    preview.set(EMPTY_PREVIEW);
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
