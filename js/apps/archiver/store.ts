// Archiver's per-window session state — open archive, current folder,
// selection, and the preview overlay. DOM-free (webworker lib): Blob/File/
// URL.createObjectURL are all webworker-legal, and the archive engine
// (engine.js) only touches Worker/Blob, never the document. `pickPath`/
// `alertDialog`/`promptDialog` are UI-primitive service modules (App SDK
// surface), not DOM element construction, so they're fine to call from
// here too — same as any other `js/` service import.
//
// view.ts reads these signals and renders widgets; index.ts wires window
// lifecycle (title, instance key) on top of `loadArchive`/`openFile`.

import { signal, computed, type ReadSignal } from "../../../sdk/gui/toolkit.ts";
import {
  stat as vfsStat,
  readBlob,
  mkdir,
  write as vfsWrite,
  uniqueName,
} from "../../vfs/index.ts";
import { pickPath } from "../../file-picker.ts";
import { alertDialog, promptDialog } from "../../dialog.ts";
import { recordForFile } from "../../external-drop.ts";
import { openArchive } from "./engine.ts";
import { childrenOf, segs, summarize, formatSize, typeLabel, type ArchiveEntry } from "./tree.ts";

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
  return m ? m[1].toLowerCase() : "";
}

function baseNameNoExt(name: string): string {
  return String(name || "archive").replace(/\.[^.]+$/, "") || "archive";
}

export function formatDate(ms: number | undefined): string {
  if (!ms) return "";
  const d = new Date(ms);
  if (isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export { formatSize, typeLabel };

export type ArcRow =
  | { kind: "up"; name: ".." }
  | { kind: "folder"; name: string; size: number }
  | { kind: "file"; name: string; size: number; mtime: number; entry: ArchiveEntry };

export function rowKey(r: ArcRow): string {
  return `${r.kind}:${r.name}`;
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

interface ArchiveHandle {
  list(): Promise<ArchiveEntry[]>;
  extractFile(entry: ArchiveEntry): Promise<File>;
  hasEncryptedData(): Promise<boolean>;
  usePassword(pw: string): Promise<void>;
  close(): void;
  // StuffIt only: the entry's raw resource-fork bytes (null when none).
  extractResourceFork?(entry: ArchiveEntry): Promise<Uint8Array<ArrayBuffer> | null>;
}

// Real OSType? "" (unset) and "????" (Finder placeholder) don't count.
function isRealOsType(code: string | undefined): boolean {
  return !!code && code !== "????" && code.trim() !== "";
}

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
  crumbs: ReadSignal<string[]>;

  loadArchive(path: string): Promise<void>;
  navigate(cwd: string[]): void;
  goUp(): void;
  selectRow(row: ArcRow | null): void;
  openView(entry: ArchiveEntry): Promise<void>;
  closePreview(): void;
  openViaPicker(): Promise<void>;
  doExtract(): Promise<void>;
  dispose(): void;

  /** Register a callback so the loaded archive's name reaches the window
   *  titlebar without store.ts touching a window itself (index.ts wires
   *  this to `chrome.setTitle`). */
  setOnTitle(fn: (name: string) => void): void;
}

export function createArchiverStore(): ArchiverStore {
  let handle: ArchiveHandle | null = null;
  let entries: ArchiveEntry[] = [];

  const archiveOpen = signal(false);
  const archiveName = signal("");
  const cwd = signal<string[]>([]);
  const selected = signal<ArcRow | null>(null);
  const rowsSig = signal<ArcRow[]>([]);
  const preview = signal<PreviewState>(EMPTY_PREVIEW);
  const transientStatus = signal<string | null>(null);

  let previewUrl: string | null = null;
  let onTitle: ((name: string) => void) | null = null;

  function revokePreviewUrl(): void {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = null;
    }
  }

  function render(): void {
    if (!archiveOpen.get()) {
      rowsSig.set([]);
      return;
    }
    const { folders, files } = childrenOf(entries, cwd.get());
    const rows: ArcRow[] = [];
    if (cwd.get().length) rows.push({ kind: "up", name: ".." });
    for (const f of folders) rows.push({ kind: "folder", name: f.name, size: f.size });
    for (const e of files)
      rows.push({ kind: "file", name: e.name, size: e.size || 0, mtime: e.mtime || 0, entry: e });
    rowsSig.set(rows);
  }

  function computeStatus(): string {
    const override = transientStatus.get();
    if (override != null) return override;
    if (!archiveOpen.get()) return "";
    const all = summarize(entries);
    const here = childrenOf(entries, cwd.get());
    let msg = `${all.count} file${all.count === 1 ? "" : "s"} · ${formatSize(all.size)} total`;
    msg += ` · ${here.folders.length} folder${here.folders.length === 1 ? "" : "s"}, ${here.files.length} file${here.files.length === 1 ? "" : "s"} here`;
    const sel = selected.get();
    if (sel && sel.kind !== "up") {
      msg += `  —  selected: ${sel.name}`;
      if (sel.kind === "file") msg += ` (${formatSize(sel.size)})`;
    }
    return msg;
  }
  const statusText = computed(computeStatus);

  function navigate(next: string[]): void {
    cwd.set(next);
    selected.set(null);
    render();
  }
  function goUp(): void {
    if (cwd.get().length) navigate(cwd.get().slice(0, -1));
  }
  function selectRow(row: ArcRow | null): void {
    selected.set(row);
  }

  // List entries, prompting for a password if the archive's headers are
  // encrypted (so even the file list is locked).
  async function listWithPassword(h: ArchiveHandle): Promise<ArchiveEntry[]> {
    try {
      return await h.list();
    } catch (err) {
      if (await h.hasEncryptedData()) {
        if (await promptForPassword(h)) return h.list();
      }
      throw err;
    }
  }

  async function promptForPassword(h: ArchiveHandle): Promise<boolean> {
    for (;;) {
      const pw = await promptDialog("This archive is password-protected. Enter password:", {
        title: "Encrypted archive",
        okLabel: "Unlock",
      });
      if (pw == null) return false;
      try {
        await h.usePassword(pw);
        await h.list();
        return true;
      } catch {
        await alertDialog("Wrong password — try again.", { title: "Encrypted archive" });
      }
    }
  }

  async function loadArchive(path: string): Promise<void> {
    const entry = await vfsStat(path).catch(() => null);
    if (!entry) {
      await alertDialog(`Can't find "${path}".`, { title: "Archiver" });
      return;
    }
    const name = entry.name || "archive";
    archiveName.set(name);
    onTitle?.(name);
    transientStatus.set("Opening…");
    let blob: Blob;
    try {
      blob = await readBlob(path);
    } catch (err) {
      await alertDialog(`Can't read "${name}" — ${(err as Error)?.message || "read failed"}.`, {
        title: "Archiver",
      });
      transientStatus.set(null);
      return;
    }
    closePreview();
    if (handle) handle.close();
    handle = null;
    entries = [];
    cwd.set([]);
    selected.set(null);
    archiveOpen.set(false);
    try {
      handle = (await openArchive(blob)) as unknown as ArchiveHandle;
      entries = await listWithPassword(handle);
    } catch (err) {
      console.warn("[archiver] open failed", err);
      await alertDialog(`Can't open "${name}" — it may be corrupt or an unsupported format.`, {
        title: "Archiver",
      });
      transientStatus.set(null);
      return;
    }
    archiveOpen.set(true);
    transientStatus.set(null);
    navigate([]);
  }

  async function openViaPicker(): Promise<void> {
    const path = await pickPath({
      title: "Open Archive",
      mode: "file",
      startPath: "/Home",
      okLabel: "Open",
    });
    if (path) await loadArchive(path as string);
  }

  // Extract one entry, prompting for a password if the bytes are encrypted
  // and we haven't unlocked yet.
  async function unlockedExtract(entry: ArchiveEntry): Promise<File> {
    if (!handle) throw new Error("No archive open");
    try {
      return await handle.extractFile(entry);
    } catch (err) {
      if (await handle.hasEncryptedData()) {
        if (await promptForPassword(handle)) return handle.extractFile(entry);
      }
      throw err;
    }
  }

  function joinPath(base: string, name: string): string {
    return base === "/" ? "/" + name : base + "/" + name;
  }
  async function ensureDirChain(rootAbs: string, segments: string[]): Promise<string> {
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
  async function buildExtractRecord(e: ArchiveEntry, file: File): Promise<object> {
    const mac = e.mac;
    if (mac?.rsrcLen && handle?.extractResourceFork) {
      const rsrc = await handle.extractResourceFork(e);
      if (rsrc && rsrc.length) {
        const record: Record<string, unknown> = {
          type: "file",
          kind: null,
          mime: "application/octet-stream",
          blob: file,
          size: file.size,
          origName: e.name,
          creator: "executor",
          forks: { rsrc: new Blob([rsrc]) },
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
      const r = record as Record<string, unknown>;
      if (isRealOsType(mac.type)) r.macType = mac.type;
      if (isRealOsType(mac.creator)) r.macCreator = mac.creator;
      if (mac.finderFlags) r.finderFlags = mac.finderFlags;
    }
    return record;
  }

  async function doExtract(): Promise<void> {
    if (!handle) return;
    const sel = selected.get();
    let toExtract: ArchiveEntry[];
    if (sel && sel.kind === "folder") {
      const prefix = [...cwd.get(), sel.name].join("/") + "/";
      toExtract = entries.filter((e) => e.path.startsWith(prefix));
    } else if (sel && sel.kind === "file") {
      toExtract = [sel.entry];
    } else {
      toExtract = entries;
    }
    if (!toExtract.length) return;

    const dest = await pickPath({
      title: "Extract to folder",
      mode: "directory",
      startPath: "/Home/Documents",
      okLabel: "Extract Here",
    });
    if (!dest) return;

    // Extract into a fresh <archive-name>/ subfolder so we never clobber
    // existing files (WinRAR's "extract to <name>\" default).
    const folderName = (await uniqueName(
      dest as string,
      baseNameNoExt(archiveName.get()),
    )) as string;
    const root = joinPath(dest as string, folderName);
    try {
      await mkdir(root);
    } catch (err) {
      await alertDialog(
        `Can't create "${folderName}" — ${(err as Error)?.message || "write failed"}.`,
        {
          title: "Archiver",
        },
      );
      return;
    }

    let done = 0;
    let failed = 0;
    for (const e of toExtract) {
      try {
        const file = await unlockedExtract(e);
        const dirAbs = await ensureDirChain(root, segs(e.dir));
        const record = await buildExtractRecord(e, file);
        await vfsWrite(joinPath(dirAbs, e.name), record);
        done += 1;
      } catch (err) {
        console.warn("[archiver] extract failed for", e.path, err);
        failed += 1;
      }
      transientStatus.set(`Extracting… ${done + failed}/${toExtract.length}`);
    }
    transientStatus.set(
      `Extracted ${done} file${done === 1 ? "" : "s"} to ${root}${failed ? ` (${failed} failed)` : ""}`,
    );
  }

  async function openView(entry: ArchiveEntry): Promise<void> {
    transientStatus.set(`Reading ${entry.name}…`);
    let file: File;
    try {
      file = await unlockedExtract(entry);
    } catch (err) {
      await alertDialog(
        `Can't read "${entry.name}" — ${(err as Error)?.message || "extract failed"}.`,
        {
          title: "Archiver",
        },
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
    crumbs: cwd,
    loadArchive,
    navigate,
    goUp,
    selectRow,
    openView,
    closePreview,
    openViaPicker,
    doExtract,
    dispose,
    setOnTitle(fn) {
      onTitle = fn;
    },
  };
}
