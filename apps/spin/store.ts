// Spin store — the DOM-free data model behind the view: the preview-store
// observer map, site seeding, the page tree walk, publish/mirror, and the
// page/folder/rename/duplicate/delete/move VFS operations. The view (view.ts)
// owns ONLY widget construction, tree/editor/dialog orchestration, and the
// actual DOM writes (CodeMirror, iframe) — see .claude/rules/gui-apps.md
// "Views are UI-only" (issue #438 W2).
//
// Operations that the classic code sequenced around a mid-flight editor flush
// (rename/duplicate/move all called doSave() after validating but before the
// VFS mutation) accept a small optional callback so the view can reproduce
// the exact original ordering without this module owning the editor.

import {
  list as vfsList,
  readBlob as vfsReadBlob,
  stat as vfsStat,
  write as vfsWrite,
  patch as vfsPatch,
  mkdir,
  rename as vfsRename,
  move as vfsMove,
  copy as vfsCopy,
  moveToTrash,
  remove as vfsRemove,
  appFolderIcon,
  type FileIcon,
  folder,
} from "../../sdk/system/files.ts";
import { getIdentity } from "../../sdk/system/neighbors/identity.ts";
import { siteRoot, publicRoot } from "../../sdk/system/web/config.ts";
import { isPage } from "../../sdk/system/web/pages.ts";
import { registerPageVmFactory, renderPage } from "../../sdk/system/web/render.ts";
import { PAGE_FAILED } from "../../sdk/system/web/protocol.ts";
import { timedPageVm } from "../../sdk/wren/page-vm.ts";

registerPageVmFactory(timedPageVm());
import { kvSnapshot } from "../../sdk/system/web/storage.ts";
import { type TreeNode } from "../../sdk/gui/toolkit.ts";

// Legacy form and error values use JavaScript String coercion, including
// user-defined conversion hooks and the ordinary object fallback.
function spinText(value: unknown): string {
  return String(value);
}

export function starterIndex(hostname: string): string {
  return `# Welcome to ${hostname}

This is the home page of my site. Edit it in Spin — it's plain Markdown.

<?wren
var n = (Store.get("hits") || 0) + 1
Store.set("hits", n)
?>**You are visitor number <?= n ?>.**

The counter above is a \`<?wren ?>\` script. It runs on this machine every
time the page is served, and keeps its tally in a sandboxed store.
`;
}

export interface PageRef {
  path: string;
  name: string;
}
export interface ConsoleEntry {
  kind: "log" | "error";
  message: string;
  type?: number;
  line?: number;
}
export interface FileEntry {
  type?: string;
  name: string;
  path: string;
  icon?: FileIcon | null;
  body?: unknown;
  /** Where a symbolic link leads. */
  linkTarget?: unknown;
}

// Map that fires a "change" event after every set/delete/clear. Backs
// Spin's preview store so the Store tab + any future observer refresh
// without the writer (render.js's storeOverlay path, the Store tab's own
// handlers) having to know who's watching. Reads pass through unchanged.
export class EventMap extends Map<string, unknown> {
  // Whether ensurePreviewStore has already seeded this instance from the
  // real IDB — owned here (not a view closure var) since it's this store's
  // own bookkeeping, not UI state.
  seeded = false;
  private _target = new EventTarget();
  override set(k: string, v: unknown): this {
    super.set(k, v);
    this._target.dispatchEvent(new Event("change"));
    return this;
  }
  override delete(k: string): boolean {
    const r = super.delete(k);
    this._target.dispatchEvent(new Event("change"));
    return r;
  }
  override clear(): void {
    super.clear();
    this._target.dispatchEvent(new Event("change"));
  }
  // Subscribe to "change" events. Returns an unsubscribe function. Fires
  // synchronously after each mutation; if a mutation burst could cause N
  // redundant renders, coalesce on the subscriber side (queueMicrotask).
  subscribe(fn: () => void): () => void {
    const h = () => {
      fn();
    };
    this._target.addEventListener("change", h);
    return () => {
      this._target.removeEventListener("change", h);
    };
  }
}

// Seed the preview store from the real IDB the first time it's read.
// Idempotent — subsequent renders read + write the accumulated overlay.
export async function ensurePreviewStore(store: EventMap): Promise<void> {
  if (store.seeded) return;
  store.seeded = true;
  try {
    const real = await kvSnapshot();
    for (const [k, v] of Object.entries(real)) store.set(k, v);
  } catch (e) {
    console.warn("[spin] preview store seed failed:", e);
  }
}

// mkdir each segment of a deep path so the leaf exists.
// Skip the home folder — userFS mount root; its icon is mount xattrs, and
// mkdir of it with an icon historically backfilled via write("/") into a
// phantom empty-named ROOT child (blank Filer row / Home>Home tree).
async function mkdirp(path: string, leafIcon: string): Promise<void> {
  const parts = path.split("/").filter(Boolean);
  const home = folder("home");
  let acc = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined) throw new RangeError(`Path component ${String(i)} is missing`);
    acc += "/" + part;
    if (acc === home) continue;
    const icon = i === parts.length - 1 ? leafIcon : "px-folder";
    try {
      await mkdir(acc, { icon: appFolderIcon(icon) });
    } catch (e) {
      // EEXIST is fine — anything else is real.
      const message =
        e !== null && (typeof e === "object" || typeof e === "function") && "message" in e
          ? e.message
          : undefined;
      if (!spinText(message || "").includes("EEXIST")) {
        console.warn("[spin] mkdirp failed at", acc, e);
      }
    }
  }
}

// The one site is auto-created if missing — no UI, no "create" step.
// Seeds BOTH the authoring tree (siteRoot()) and the deployed tree
// (publicRoot()) with the same starter index.md.
export async function ensureSite(): Promise<void> {
  await mkdirp(siteRoot(), "px-globe");
  await mkdirp(publicRoot(), "px-globe");
  const indexPath = siteRoot() + "/index.md";
  const publicIndexPath = publicRoot() + "/index.md";
  if (!(await vfsStat(indexPath).catch(() => null))) {
    let hostname = "MY-COMPUTER";
    try {
      hostname = ((await getIdentity()) as { hostname?: string }).hostname || hostname;
    } catch {
      /* keep default */
    }
    const body = starterIndex(hostname);
    const rec = { type: "webpage", icon: { base: "px-file-text" }, title: "Home", body };
    try {
      await vfsWrite(indexPath, rec);
    } catch (e) {
      console.warn("[spin] index seed failed:", e);
    }
  }
  // Seed the deployed copy if it's missing — one-off bootstrap so peers
  // see the starter without a manual Publish.
  if (!(await vfsStat(publicIndexPath).catch(() => null))) {
    const src = (await vfsStat(indexPath).catch(() => null)) as Record<string, unknown> | null;
    if (src) {
      const payload: Record<string, unknown> = { ...src };
      for (const k of ["id", "path", "parent", "parentId", "writable", "modifiedAt", "name"]) {
        Reflect.deleteProperty(payload, k);
      }
      try {
        await vfsWrite(publicIndexPath, payload);
      } catch (e) {
        console.warn("[spin] public seed failed:", e);
      }
    }
  }
}

export interface TreeBuildResult {
  nodes: TreeNode[];
  pages: PageRef[];
}

// Build the yore-tree data from the site's folder structure: folders are
// branches (recursing), pages are leaves. `pages` is a flat list in the same
// order the classic loop discovered them (depth-first per folder, then this
// dir's own files).
export async function buildSiteTree(dir: string): Promise<TreeBuildResult> {
  let entries: FileEntry[] = [];
  try {
    entries = (await vfsList(dir)) as FileEntry[];
  } catch {
    /* unreadable dir → empty */
  }
  const folders = entries
    .filter((e) => e.type === "folder")
    .sort((a, b) => a.name.localeCompare(b.name));
  const files = entries.filter(isPage).sort((a, b) => a.name.localeCompare(b.name));
  const nodes: TreeNode[] = [];
  const pages: PageRef[] = [];
  for (const f of folders) {
    const child = await buildSiteTree(f.path);
    nodes.push({ id: f.path, label: f.name, icon: "px-folder", children: child.nodes });
    pages.push(...child.pages);
  }
  for (const p of files) {
    nodes.push({ id: p.path, label: p.name, icon: "px-file-text" });
    pages.push({ path: p.path, name: p.name });
  }
  return { nodes, pages };
}

/** The page's record with its text as `body`, for the editor to load; null if
 *  it is missing. One with no `body` is not text
 *  (a picture, a page in an old encoding): an editor over it would save it
 *  away. */
export async function loadPageRecord(path: string): Promise<FileEntry | null> {
  try {
    const record = (await vfsStat(path)) as FileEntry;
    if (typeof record.body === "string") return record;
    const bytes = await (await vfsReadBlob(path)).arrayBuffer();
    return { ...record, body: utf8Text(bytes) };
  } catch {
    return null;
  }
}

function utf8Text(bytes: ArrayBuffer): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}

// Save a page's body (the editor flush that backs autosave).
export async function savePage(path: string, body: string): Promise<boolean> {
  try {
    await vfsPatch(path, { body });
    return true;
  } catch (e) {
    console.warn("[spin] save failed:", e);
    return false;
  }
}

export function pageNameFromPath(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.\w+$/, "");
}

export function newPageStarter(name: string, ext: ".md" | ".html"): string {
  return ext === ".html"
    ? "<h1>" + (name || "New Page") + "</h1>\n<p></p>\n"
    : "# " + (name || "New Page") + "\n\n";
}

export async function uniquePagePath(dir: string, title: unknown, ext = ".md"): Promise<string> {
  const cleaned =
    spinText(title || "")
      .replace(/[/\\]/g, "-")
      .trim() || "Untitled";
  // Strip a known page extension the user may have typed; the format
  // dropdown owns the real extension. (Leaves names like "v1.2" intact.)
  const stem = cleaned.replace(/\.(md|html?|markdown)$/i, "");
  let name = stem + ext;
  let path = dir + "/" + name;
  let n = 2;
  while (await vfsStat(path).catch(() => null)) {
    name = stem + " " + String(n) + ext;
    path = dir + "/" + name;
    n++;
  }
  return path;
}

// Create a new page: unique path, starter content, write. Returns null on
// write failure.
export async function createPage(
  dir: string,
  title: string,
  ext: ".md" | ".html",
): Promise<{ path: string; name: string } | null> {
  const path = await uniquePagePath(dir, title, ext);
  const name = pageNameFromPath(path);
  const starter = newPageStarter(name, ext);
  try {
    await vfsWrite(path, {
      type: "webpage",
      icon: { base: "px-file-text" },
      title: name,
      body: starter,
    });
  } catch (e) {
    console.warn("[spin] new page failed:", e);
    return null;
  }
  return { path, name };
}

export async function uniqueFolderPath(dir: string, rawName: string): Promise<string> {
  const clean = rawName.replace(/[/\\]/g, "-").trim() || "Folder";
  let path = dir + "/" + clean;
  let n = 2;
  while (await vfsStat(path).catch(() => null)) path = dir + "/" + clean + " " + String(n++);
  return path;
}

export async function createFolder(dir: string, rawName: string): Promise<string | null> {
  const path = await uniqueFolderPath(dir, rawName);
  try {
    await mkdir(path, { icon: appFolderIcon("px-folder") });
  } catch (e) {
    console.warn("[spin] new folder failed:", e);
    return null;
  }
  return path;
}

export type RenameResult =
  | { kind: "no-op" }
  | { kind: "conflict"; to: string }
  | { kind: "error" }
  | { kind: "done"; from: string; to: string };

// Re-parent a path after a rename/move: `current` itself, or any descendant
// of `from`, follows to the corresponding path under `to`; anything else is
// returned unchanged. The one recipe the rename/move (and delete, with
// to=null semantics inlined) handlers share.
export function reparentPath(current: string | null, from: string, to: string): string | null {
  if (current === from) return to;
  if (current && current.startsWith(from + "/")) return to + current.slice(from.length);
  return current;
}

// Rename a page or folder in place (within its parent). `beforeRename` fires
// exactly where the classic code called doSave() — after the conflict check
// passes, before the actual rename — so a caller can flush pending editor
// state at the right point without this module owning the editor.
export async function renamePath(
  path: string,
  rawNext: string,
  beforeRename?: () => Promise<void>,
): Promise<RenameResult> {
  const slash = path.lastIndexOf("/");
  const parent = path.slice(0, slash);
  const oldName = path.slice(slash + 1);
  const clean = rawNext.replace(/[/\\]/g, "-").trim();
  if (!clean || clean === oldName) return { kind: "no-op" };
  const dst = parent + "/" + clean;
  if (await vfsStat(dst).catch(() => null)) return { kind: "conflict", to: dst };
  await beforeRename?.();
  try {
    await vfsRename(path, dst);
  } catch (e) {
    console.warn("[spin] rename failed:", e);
    return { kind: "error" };
  }
  return { kind: "done", from: path, to: dst };
}

async function uniqueCopyPath(path: string): Promise<string> {
  const slash = path.lastIndexOf("/");
  const parent = path.slice(0, slash);
  const base = path.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  let dst = parent + "/" + stem + " copy" + ext;
  let n = 2;
  while (await vfsStat(dst).catch(() => null))
    dst = parent + "/" + stem + " copy " + String(n++) + ext;
  return dst;
}

// Duplicate a page. `beforeCopy` fires right before the vfsCopy call, same
// mid-flight-flush contract as renamePath.
export async function duplicatePath(
  path: string,
  beforeCopy?: () => Promise<void>,
): Promise<string | null> {
  const dst = await uniqueCopyPath(path);
  await beforeCopy?.();
  try {
    await vfsCopy(path, dst);
  } catch (e) {
    console.warn("[spin] duplicate failed:", e);
    return null;
  }
  return dst;
}

export async function deletePath(path: string): Promise<boolean> {
  try {
    await moveToTrash(path);
    return true;
  } catch (e) {
    console.warn("[spin] delete failed:", e);
    return false;
  }
}

export type MoveResult =
  | { kind: "no-op" }
  | { kind: "conflict"; to: string }
  | { kind: "error" }
  | { kind: "done"; from: string; to: string };

// Drag-drop move: source page/folder → target folder (null = site root).
// `beforeMove` is the same mid-flight-flush hook as renamePath/duplicatePath.
export async function movePath(
  sourceId: string,
  targetId: string | null,
  beforeMove?: () => Promise<void>,
): Promise<MoveResult> {
  const destDir = targetId || siteRoot();
  const base = sourceId.slice(sourceId.lastIndexOf("/") + 1);
  if (sourceId.slice(0, sourceId.lastIndexOf("/")) === destDir) return { kind: "no-op" }; // already here
  const dst = destDir + "/" + base;
  if (await vfsStat(dst).catch(() => null)) return { kind: "conflict", to: dst };
  await beforeMove?.();
  try {
    await vfsMove(sourceId, dst);
  } catch (e) {
    console.warn("[spin] move failed:", e);
    return { kind: "error" };
  }
  return { kind: "done", from: sourceId, to: dst };
}

// Walk a tree, returning Map<relPath, entry>. Relative paths start with "/".
export async function collectTree(rootDir: string): Promise<Map<string, FileEntry>> {
  const out = new Map<string, FileEntry>();
  async function walk(dir: string): Promise<void> {
    let entries: FileEntry[] = [];
    try {
      entries = (await vfsList(dir)) as FileEntry[];
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = e.path.slice(rootDir.length);
      out.set(rel, e);
      if (e.type === "folder" && !e.linkTarget) await walk(e.path);
    }
  }
  await walk(rootDir);
  return out;
}

// Full sync — copy every page from srcRoot to dstRoot, recurse into
// folders, remove anything in dstRoot that isn't in srcRoot.
export async function mirrorTree(
  srcRoot: string,
  dstRoot: string,
): Promise<{ written: number; removed: number }> {
  const srcMap = await collectTree(srcRoot);
  // What a link leads to is not published.
  for (const [rel, entry] of srcMap) if (entry.linkTarget) srcMap.delete(rel);
  const dstMap = await collectTree(dstRoot);

  let written = 0;
  const srcEntries = Array.from(srcMap.entries()).sort(
    ([a], [b]) => a.split("/").length - b.split("/").length,
  );
  for (const [rel, entry] of srcEntries) {
    const dstPath = dstRoot + rel;
    if (entry.type === "folder") {
      if (!dstMap.has(rel)) {
        await mkdir(dstPath, { icon: entry.icon || { base: "px-folder" } }).catch(() => {});
      }
      continue;
    }
    const srcRec = (await vfsStat(srcRoot + rel)) as Record<string, unknown> | null;
    if (!srcRec) continue;
    const payload: Record<string, unknown> = { ...srcRec };
    for (const k of ["id", "path", "parent", "parentId", "writable", "modifiedAt", "name"]) {
      Reflect.deleteProperty(payload, k);
    }
    await vfsWrite(dstPath, payload);
    written++;
  }

  let removed = 0;
  const stale = Array.from(dstMap.keys())
    .filter((rel) => !srcMap.has(rel))
    .sort((a, b) => b.length - a.length);
  for (const rel of stale) {
    try {
      await vfsRemove(dstRoot + rel);
      removed++;
    } catch (e) {
      console.warn("[spin] publish: remove failed", rel, e);
    }
  }
  return { written, removed };
}

// Publish: mirror siteRoot() → publicRoot() so net-web serves the latest
// edits to peers. Always a full reset. The KV store is unaffected.
export async function publishToLive(): Promise<{ written: number; removed: number }> {
  await mkdir(publicRoot(), { icon: appFolderIcon("px-globe") }).catch(() => {});
  return mirrorTree(siteRoot(), publicRoot());
}

// The page Open in Surf shows: the page selected in the tree, else the open
// one. A click or right-click on a page sets the tree selection at once, while
// the page itself is still loading, so the command never waits on `open`.
export function surfTargetPage(
  selected: string | null,
  pages: readonly PageRef[],
  open: string | null,
): string | null {
  return selected !== null && pages.some((page) => page.path === selected) ? selected : open;
}

// The folder New Page and New Folder create in: an explicitly selected folder,
// else the open page's folder, else the site root.
export function newItemDir(selectedFolder: string | null, open: string | null): string {
  if (selectedFolder) return selectedFolder;
  if (open) {
    const slash = open.lastIndexOf("/");
    return slash > 0 ? open.slice(0, slash) : siteRoot();
  }
  return siteRoot();
}

// The Surf address for a page: relative to the site root, else just its
// filename (mirrors the classic viewInSurf's rel computation).
export function surfPathFor(path: string): string {
  return path.startsWith(siteRoot())
    ? path.slice(siteRoot().length)
    : "/" + path.slice(path.lastIndexOf("/") + 1);
}

// Parse "key=value" pairs separated by newlines or "&" into an object.
export function parsePairs(str: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of spinText(str || "").split(/[\n&]+/)) {
    const t = part.trim();
    if (!t) continue;
    const eq = t.indexOf("=");
    if (eq < 0) out[t] = "";
    else out[t.slice(0, eq).trim()] = t.slice(eq + 1);
  }
  return out;
}

export interface RequestContext {
  method: string;
  path: string;
  query: Record<string, string>;
  post: Record<string, string>;
}

// Build the request context from the Request-simulator field values.
export function buildRequestContext(
  rawMethod: string,
  rawPath: string,
  rawQuery: string,
  rawPost: string,
  rel: string,
): RequestContext {
  const method = (rawMethod || "GET").toUpperCase();
  const path = rawPath.trim() || rel;
  return {
    method,
    path,
    query: method === "POST" ? {} : parsePairs(rawQuery),
    post: method === "POST" ? parsePairs(rawPost) : {},
  };
}

// Mirror render.js's read-back coercion: a clean integer string round-trips
// as a number, everything else stays a string.
export function coerceValue(raw: string): string | number {
  const n = Number(raw);
  return raw !== "" && !Number.isNaN(n) && String(n) === raw ? n : raw;
}

export interface RenderPreviewResult {
  html: string;
  entries: ConsoleEntry[];
}

// The preview runs the page through the SAME renderer the host uses —
// always against the sandbox overlay. Errors and Console.log calls are
// collected for the Console tab.
export async function renderPreviewSource(
  source: string,
  sim: RequestContext,
  storeOverlay: EventMap,
): Promise<RenderPreviewResult> {
  const entries: ConsoleEntry[] = [];
  let out = source;
  try {
    out = await renderPage(source, {
      path: sim.path,
      query: sim.query,
      method: sim.method,
      post: sim.post,
      preview: true,
      storeOverlay,
      onError: (e: { type?: number; line?: number; message: string }) =>
        entries.push({ kind: "error", ...e }),
      onLog: (msg: string) => entries.push({ kind: "log", message: msg }),
    });
  } catch (e) {
    // What a visitor gets, never the source. A mistake found before the scripts
    // ran has been reported already, with its line.
    out = PAGE_FAILED;
    const why = e instanceof Error ? e.message : String(e);
    if (!entries.some((entry) => entry.kind === "error" && why.endsWith(entry.message)))
      entries.push({ kind: "error", message: why });
  }
  return { html: out, entries };
}
