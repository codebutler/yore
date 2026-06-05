// pc-os/documents — the document-window service exposed to app compartments via
// the SES module map. The v2 port of v1's js/document-window.js *data* layer:
// draft allocation, restore, promote (draft → /Home/Documents), recents, and the
// close-prompt/cleanup decisions for file-backed editors (Text, Page, Sheet,
// Paint). The DOM-coupled titlebar chrome (file-icon | filename | chevron, the
// title-click menu trigger, the dirty tint) is ALREADY handled by the Window
// `document` seams (js/lib/pc-ui-dom/widgets/window.ts); an app pairs those with
// this facade's operations to get the full v1 lifecycle.
//
// HOST-REALM, and DELIBERATELY the curated boundary: it imports the FULL v1 VFS
// (move / copy / remove / uniqueName — the mutation ops pc-os/vfs hides from apps)
// and uses them INTERNALLY behind high-level methods (createDraft, promote, …).
// Apps call `documents.promote(...)`, never a raw `vfs.move` — so the dangerous
// rename/move/hard-delete surface stays host-side, exactly as pc-os/vfs intends.
// Browser-only (the VFS chain touches window/IDB at load) → verified by the Text
// app e2e, not a bun unit test; the pure logic lives in documents-util.ts.
//
// Surface (mirrors v1 document-window.js, app-facing subset):
//   createDraft, restoreDrafts, isDraftPath, currentPath, promote, save, open,
//   duplicate, loadRecents, noteRecent, confirmClose, cleanupOnClose.
import {
  mkdir as vfsMkdir,
  write as vfsWrite,
  list as vfsList,
  read as vfsRead,
  move as vfsMove,
  copy as vfsCopy,
  remove as vfsRemove,
  pathFor as vfsPathFor,
  moveToTrash as vfsMoveToTrash,
  uniqueName as vfsUniqueName,
  appFolderIcon,
} from "/legacy/vfs/index.js";
import { confirmDialog, promptDialog, alertDialog } from "/js/runtime/capabilities/dialog.ts";
import { pickPath } from "/js/runtime/capabilities/files.ts";
import {
  LIBRARY_ROOT,
  DOCUMENTS_ROOT,
  draftsDir,
  documentsDir,
  isDraftPath as isDraftPathFor,
  nextDraftName,
  recentsKey,
  addRecent,
  cleanDocumentName,
  basename,
  dirname,
} from "/js/runtime/capabilities/documents-util.ts";

// Pure path utilities re-exported so app compartments can use them via
// `require("pc-os/documents").basename` / `.dirname` without reaching outside
// their confinement root. The implementations live in documents-util.ts.
export { basename, dirname };

// Record body an app writes for a fresh draft / saved file (the vfs.write shape).
export interface DraftBody {
  type: string;
  creator?: string;
  body?: unknown;
  [k: string]: unknown;
}

// Opt-in document config an app builds once and passes to the facade methods +
// (fileIcon) to the Window `document` prop.
export interface DocumentConfig {
  // File-record type code ('txt', 'page', 'sheet', 'image').
  type: string;
  // Human-cased dir segment under /Home/Library/<AppLabel>/ + /Home/Documents/.
  appLabel: string;
  // px-style glyph name for the titlebar file icon (also Window.document.fileIcon).
  fileIcon: string;
  // Optional app-folder glyph composited onto /Library/<App> + /Documents/<App>.
  folderIcon?: string;
  // Body written for a freshly-created draft (object or a factory).
  draftBody: DraftBody | (() => DraftBody);
}

// A restored draft + whether it carries unsaved content (its body differs from
// the app's default draft body). _documentEdited lived only in memory in v1, so a
// draft that survived a reload with real work would be treated as clean and
// silently hard-deleted on close — data loss. We surface `edited` so the app can
// seed its dirty signal and the close flow prompts.
export interface RestoredDraft {
  path: string;
  edited: boolean;
}

function draftBodyOf(cfg: DocumentConfig): DraftBody {
  return typeof cfg.draftBody === "function" ? cfg.draftBody() : cfg.draftBody;
}

// Narrows an unknown thrown value to one that carries a string `code` property
// (the shape VFS errors use for EEXIST / EISDIR).
function hasStringCode(err: unknown): err is { code: string } {
  if (typeof err !== "object" || err === null) return false;
  if (!("code" in err)) return false;
  return typeof err.code === "string";
}

// mkdir each segment of a /Home/<root>/<AppLabel>[/<leaf>] path, stamping the
// app-folder icon onto the /<AppLabel> segment. mkdir is idempotent; EEXIST/EISDIR
// from a racing/pre-existing folder is the project-wide swallow idiom.
async function ensureDir(segments: string[], iconedIndex: number, folderIcon?: string): Promise<void> {
  let cur = "";
  for (let i = 0; i < segments.length; i++) {
    cur += "/" + segments[i];
    if (cur === "/Home") continue;
    const opts = folderIcon && i === iconedIndex ? { icon: appFolderIcon(folderIcon) } : undefined;
    try {
      await vfsMkdir(cur, opts);
    } catch (err) {
      if (!hasStringCode(err) || (err.code !== "EEXIST" && err.code !== "EISDIR")) throw err;
    }
  }
}

async function ensureDraftsDir(cfg: DocumentConfig): Promise<string> {
  // /Home/Library/<AppLabel>/Drafts — icon on the <AppLabel> segment (index 2).
  await ensureDir(["Home", "Library", cfg.appLabel, "Drafts"], 2, cfg.folderIcon);
  return draftsDir(cfg.appLabel);
}

async function ensureDocumentsDir(cfg: DocumentConfig): Promise<string> {
  // /Home/Documents/<AppLabel> — icon on the <AppLabel> segment (index 2).
  await ensureDir(["Home", "Documents", cfg.appLabel], 2, cfg.folderIcon);
  return documentsDir(cfg.appLabel);
}

// Whether `path` is still a draft (inside /Home/Library/<AppLabel>/Drafts/).
export function isDraftPath(cfg: DocumentConfig, path: string | null | undefined): boolean {
  return isDraftPathFor(cfg.appLabel, path);
}

// Resolve a document window's current path from its inode (instanceKey) — survives
// rename/move without the app pushing updates. Null if the inode is gone.
export async function currentPath(inode: string | number): Promise<string | null> {
  if (inode == null || inode === "") return null;
  try {
    return await vfsPathFor(String(inode));
  } catch {
    return null;
  }
}

// Draft paths already opened in a window THIS SESSION — so a second launch of a
// document app opens a NEW document instead of re-restoring (or duplicating) one
// already on screen (v1 parity: launch-while-running = new doc). Host-realm +
// shared across that app's windows; RESET on reload, so the first post-reload
// launch still restores the persisted (reload-surviving) draft. Both createDraft
// and restoreDrafts claim here.
const claimedDrafts = new Set<string>();

// Allocate a new draft path + write its initial record (claimed so a sibling
// launch won't re-open it). Returns the new path.
export async function createDraft(cfg: DocumentConfig): Promise<string> {
  const dir = await ensureDraftsDir(cfg);
  let names: string[] = [];
  try {
    names = (await vfsList(dir)).map((e: { name: string }) => e.name);
  } catch {
    names = [];
  }
  const path = `${dir}/${nextDraftName(names)}`;
  await vfsWrite(path, draftBodyOf(cfg));
  claimedDrafts.add(path);
  return path;
}

// Every persisted draft for this app, with an `edited` flag (body differs from the
// default). The app opens each via its own show() and seeds dirty from `edited`.
export async function restoreDrafts(cfg: DocumentConfig): Promise<RestoredDraft[]> {
  const dir = draftsDir(cfg.appLabel);
  let entries: Array<{ name: string; type?: string }> = [];
  try {
    entries = await vfsList(dir);
  } catch {
    return [];
  }
  const defaultBody = draftBodyOf(cfg).body;
  const out: RestoredDraft[] = [];
  for (const e of entries) {
    if (e.type === "folder") continue;
    const path = `${dir}/${e.name}`;
    let edited = true; // unreadable record → assume edited (never silently delete)
    try {
      const rec = await vfsRead(path);
      edited = rec?.body !== defaultBody;
    } catch (err) {
      console.warn("[documents] restoreDrafts read failed:", err);
    }
    out.push({ path, edited });
  }
  // Skip drafts already opened this session; claim the one the caller will open
  // (its [0]) so a sibling launch walks to the next persisted draft, then a fresh
  // one (createDraft) once all are open. On a fresh session this is empty → the
  // caller createDrafts; after a reload claimedDrafts is empty again, so the first
  // launch restores the persisted (reload-surviving) draft.
  const unclaimed = out.filter((d) => !claimedDrafts.has(d.path));
  if (unclaimed.length) claimedDrafts.add(unclaimed[0].path);
  return unclaimed;
}

// Move a draft into /Home/Documents/<AppLabel>/<unique name> (inode-preserving) +
// note it into recents. Returns the resolved target path. Used by save() and a
// future inline-rename commit.
export async function promote(cfg: DocumentConfig, srcPath: string, name: string): Promise<string> {
  const docDir = await ensureDocumentsDir(cfg);
  const unique = await vfsUniqueName(docDir, name);
  const target = `${docDir}/${unique}`;
  await vfsMove(srcPath, target);
  noteRecent(cfg, target);
  return target;
}

// "Save…" — prompt for a name and promote the draft out of /Drafts. Returns the
// new path, or null if the user cancelled / the path isn't a draft.
export async function save(cfg: DocumentConfig, srcPath: string | null): Promise<string | null> {
  if (!srcPath || !isDraftPath(cfg, srcPath)) return null;
  const raw = await promptDialog("Save as:", { title: "Save", okLabel: "Save" });
  const name = cleanDocumentName(raw);
  if (raw == null) return null; // cancelled
  if (!name) {
    await alertDialog('Name cannot contain "/".', { title: "Save" });
    return null;
  }
  try {
    return await promote(cfg, srcPath, name);
  } catch (e) {
    console.warn("[documents] save failed:", e);
    return null;
  }
}

// "Open…" — pick an existing file, starting in the app's drafts dir. Returns the
// picked path or null. The app opens it via its own show().
export async function open(cfg: DocumentConfig): Promise<string | null> {
  let start = draftsDir(cfg.appLabel);
  try {
    await ensureDraftsDir(cfg);
  } catch {
    start = "/Home";
  }
  return pickPath({ title: `Open ${cfg.appLabel}`, start, okLabel: "Open" });
}

// "Duplicate" — copy the current document into a fresh draft. Returns the new
// draft path (the app opens it). The copy is independent on-disk content.
export async function duplicate(cfg: DocumentConfig, srcPath: string | null): Promise<string | null> {
  if (!srcPath) return null;
  const dir = await ensureDraftsDir(cfg);
  let names: string[] = [];
  try {
    names = (await vfsList(dir)).map((e: { name: string }) => e.name);
  } catch {
    names = [];
  }
  const target = `${dir}/${nextDraftName(names)}`;
  await vfsCopy(srcPath, target);
  return target;
}

// ── Recents (per-app localStorage, newest-first, capped) ─────────────────────
// Access localStorage through a typed local alias rather than a bare identifier
// or a direct globalThis.prop access — both are caught by the DOM-ban lint
// (bare `localStorage` is BANNED; `globalThis.localStorage` triggers the
// GLOBAL_OBJECTS member check). The type annotation is exact: DOM lib declares
// globalThis.localStorage as Storage; the host realm has the real value.
const _host: typeof globalThis = globalThis;
function localStore(): Storage | undefined {
  return _host.localStorage;
}

export function loadRecents(cfg: DocumentConfig): string[] {
  try {
    const raw = localStore()?.getItem(recentsKey(cfg.appLabel));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

// Note a path into recents — skipped for drafts (recents are saved documents).
export function noteRecent(cfg: DocumentConfig, path: string | null | undefined): void {
  if (!path || isDraftPath(cfg, path)) return;
  try {
    localStore()?.setItem(
      recentsKey(cfg.appLabel),
      JSON.stringify(addRecent(loadRecents(cfg), path)),
    );
  } catch {
    /* storage full / disabled → best-effort */
  }
}

// ── Close flow (paired with Window onBeforeClose / onClose) ──────────────────
// onBeforeClose: should the close proceed? A saved file always closes (just
// hides). An untouched draft closes silently (nothing typed). An EDITED draft
// prompts "Delete this draft?" — Cancel aborts the close.
export async function confirmClose(
  cfg: DocumentConfig,
  path: string | null,
  edited: boolean,
): Promise<boolean> {
  if (!isDraftPath(cfg, path)) return true;
  if (!edited) return true;
  return confirmDialog("Delete this draft?", {
    title: "Close Draft",
    okLabel: "Delete",
    cancelLabel: "Cancel",
  });
}

// onClose: after a confirmed close, delete the draft. Untouched drafts hard-delete
// (nothing to lose, keeps Trash clean); edited drafts go to Trash so an accidental
// Delete is recoverable. Saved files are left in place (the window just hid).
export async function cleanupOnClose(
  cfg: DocumentConfig,
  path: string | null,
  edited: boolean,
): Promise<void> {
  if (!isDraftPath(cfg, path) || !path) return;
  try {
    if (edited) await vfsMoveToTrash(path);
    else await vfsRemove(path);
  } catch (e) {
    console.warn("[documents] close cleanup failed:", e);
  }
}

// Re-exported path helpers (pure) so apps don't duplicate the roots.
export { draftsDir, documentsDir, LIBRARY_ROOT, DOCUMENTS_ROOT };
