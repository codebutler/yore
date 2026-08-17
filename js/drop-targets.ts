// HTML5 drag-and-drop helpers shared by the desktop and Filer.
//
// The browser renders the drag image at the OS layer (always above
// every DOM element, including windows), and natively handles cross-
// element delivery — we don't need to track pointer events or build
// ghost clones ourselves.
//
// One MIME type carries the source path(s) inside this app; the same
// channel is used whether the source is a desktop icon or a Filer tile,
// and whether the target is a folder tile or the Trash.
//
// Drag-out to the host OS: makeDraggable also writes a Chromium
// `DownloadURL` entry on the DataTransfer so files can be dragged out
// to the desktop / a Finder/Explorer window. The entry is per-file
// (multi-select carries the first path); folders are skipped. Only
// Chromium honors `DownloadURL` — Firefox/Safari silently ignore it.

import * as vfs from "./vfs/index.ts";
import { onElementDragDelegated } from "../sdk/platform/dom.ts";

function basename(path: string) {
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1);
}

// `DownloadURL` requires an absolute URL. blob: URLs already are;
// relative file paths (static `file:` mounts) need to be resolved
// against the current origin.
function absoluteURL(url: string) {
  try {
    return new URL(url, location.href).href;
  } catch {
    return url;
  }
}

// Escape the two characters that act as separators in the DownloadURL
// payload (`<mime>:<filename>:<url>`). A filename containing `:` would
// otherwise break parsing on the host side.
function safeName(name: string) {
  return name.replace(/:/g, "_");
}

// VFS records frequently lack a file extension on the name (e.g.
// `/Home/Library/Cards/Address Book` is JSON). When the host receives
// such a drag, macOS/Windows can't open it because the extension is
// the primary file-type signal. Fall back to this small mime → ext
// map when a name has no extension; unknown mimes get left alone.
const MIME_EXT: Record<string, string> = {
  "application/json": "json",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/html": "html",
  "text/csv": "csv",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "audio/midi": "mid",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "application/pdf": "pdf",
  "application/zip": "zip",
};
function ensureExtension(name: string, mime: string) {
  if (/\.[A-Za-z0-9]+$/.test(name)) return name;
  const ext = MIME_EXT[mime];
  return ext ? name + "." + ext : name;
}

// File drag — carries one source VFS path per line. Multi-select drags
// emit multiple lines; single drags emit one. Receivers should use
// readDragPaths() to parse.
export const DRAG_TYPE = "application/x-grid-path";
// Reposition-only drag — used for built-in desktop icons (PC, Network,
// Trash) so they can be repositioned without folder/trash drop targets
// trying to consume them as files. Carries no payload.
export const DRAG_TYPE_ICON = "application/x-grid-icon";

function isGridDrag(dt: DataTransfer | null) {
  if (!dt || !dt.types) return false;
  return dt.types.includes(DRAG_TYPE) || dt.types.includes(DRAG_TYPE_ICON);
}

// Set by document-level dragover/drop handlers (installed below) so the
// SOURCE can tell whether the drop landed on a "real" drop target
// (folder / trash → flag stays false because those handlers
// stopPropagation) or on bare desktop (→ flag flips to true). Without
// this, dataTransfer.dropEffect alone is ambiguous: the document-level
// handlers exist purely to suppress the browser's snapback animation
// of the drag image, and they accept every drop with `dropEffect`
// matching whatever was on dragover.
let lastDropWasUncaught = false;
export function consumeUncaughtDropFlag() {
  const wasUncaught = lastDropWasUncaught;
  lastDropWasUncaught = false;
  return wasUncaught;
}

// Anything in this list is chrome (window/taskbar/menu/etc.), not bare
// desktop. A drop that lands on chrome shouldn't reposition the source
// icon — the user dragged into UI that didn't accept the drag, so the
// drag is effectively cancelled. (Mirrors the chrome guards used in
// window-manager and desktop file-drop handling.)
const NON_DESKTOP_GUARD =
  ".yore-window, yore-taskbar, yore-start-menu, yore-start-button, yore-task-button, yore-tray, yore-tray-icon, yore-surface, .yore-context-menu, .yore-popup";

// Install the suppression handlers once at module load. Without them
// the browser plays a "snap back to source" animation on every drop
// that isn't preventDefault'd somewhere, which manifests as the icon
// flying back to its old spot before our dragend handler runs.
function installSuppressors() {
  document.addEventListener("dragover", (ev) => {
    if (!isGridDrag(ev.dataTransfer)) return;
    ev.preventDefault();
  });
  document.addEventListener("drop", (ev) => {
    if (!isGridDrag(ev.dataTransfer)) return;
    // Folder/trash drop handlers stopPropagation, so we only see drops
    // that nothing claimed. Flag for the source's dragend — but only
    // when the drop actually landed on bare desktop. Drops on chrome
    // (windows, taskbar, etc.) leave the flag false so the source
    // stays put instead of teleporting under the window.
    ev.preventDefault();
    const target = ev.target as HTMLElement | null;
    if (target && target.closest && target.closest(NON_DESKTOP_GUARD)) return;
    lastDropWasUncaught = true;
  });
}
if (typeof document !== "undefined") installSuppressors();

// Wire `el` as a drag source. The `dragging` class is added for the
// duration so CSS can dim the source. onDragEnd fires with
// `{ uncaught, clientX, clientY }` — `uncaught` is true iff the drop
// landed on bare body (no folder/trash consumed it), which is the
// signal that the source should reposition.
//
// If `srcPath` is provided, this is a FILE drag and folder/trash drop
// targets will accept it. If `srcPath` is null, this is a reposition-
// only drag (used for built-in icons like PC / Trash / Network) — no
// drop target will accept it, but the document-level suppressor still
// preventDefaults so the snapback animation doesn't play.
//
// `getDragPaths()` (optional) returns the full list of paths to carry
// when the drag starts on a multi-selection. The default ([srcPath])
// matches legacy single-drag behavior. `onDragStart({ paths })` runs
// after the DataTransfer is populated, so callers can dim siblings.
//
// Read-only sources (e.g. /Home/Library/Cards/* — owned by an app)
// are still wired here; the source-side stays permissive and the
// drop targets reject as needed (dropOnFolder falls back to copy on
// EROFS; trash shows a toast).
export function makeDraggable(
  el: HTMLElement,
  srcPath: string | null,
  {
    onDragStart = null,
    onDragEnd = null,
    getDragPaths = null,
  }: {
    onDragStart?: ((info: { paths: string[] }) => void) | null;
    onDragEnd?: ((info: { uncaught: boolean; clientX: number; clientY: number }) => void) | null;
    getDragPaths?: (() => string[] | null | undefined) | null;
  } = {},
) {
  const item = el;
  item.setAttribute("draggable", "true");
  // Pre-fetch the file's bytes on pointerdown so dragstart (sync) can
  // attach a DownloadURL entry. The IDB read is sub-ms in practice, so
  // by the time the user actually moves the pointer enough to trigger
  // a drag, the resolved entry string is already sitting in
  // `dragOutEntry`. Folders / aliases / missing records leave it null
  // → drag still works internally, just no host-OS download.
  let dragOutEntry: string | null = null;
  let dragOutBlobUrl: string | null = null;
  if (srcPath) {
    const src = srcPath; // narrowed copy for the async closure below
    let prepInFlight = false;
    async function prepareDragOut() {
      // Skip if we already have an entry or a read is in flight. The
      // entry is invalidated only on dragend (or on a fresh entry-after-
      // revoke cycle).
      if (dragOutEntry || prepInFlight) return;
      prepInFlight = true;
      try {
        const s = await vfs.stat(src);
        if (!s || s.type === "folder" || s.type === "alias") return;
        const blob = await vfs.readBlob(src);
        if (!blob || blob.size === 0) return;
        const url = URL.createObjectURL(blob);
        dragOutBlobUrl = url;
        const mime = blob.type || "application/octet-stream";
        const name = safeName(ensureExtension(basename(src) || "file", mime));
        dragOutEntry = `${mime}:${name}:${absoluteURL(url)}`;
      } catch (err) {
        console.warn("[drop-targets] drag-out prep failed for", src, err);
      } finally {
        prepInFlight = false;
      }
    }
    // Hover gives us the most lead time before the user clicks and
    // drags. pointerdown is a fallback for users who click without
    // hovering first (keyboard nav + drag, for instance — rare, but
    // still want the entry ready).
    (() => {
      const controller = new AbortController();
      item.addEventListener("pointerenter", prepareDragOut, { signal: controller.signal });
      return () => controller.abort();
    })();
    (() => {
      const controller = new AbortController();
      item.addEventListener("pointerdown", prepareDragOut, { signal: controller.signal });
      return () => controller.abort();
    })();
  }
  onElementDragDelegated(item, "dragstart", (_t, e) => {
    // Reset the uncaught flag so a leftover from a previous drag (e.g.
    // a Filer-tile drag with no onDragEnd) doesn't bleed into this
    // drag's dragend reading.
    lastDropWasUncaught = false;
    item.classList.add("dragging");
    let paths: string[] = [];
    if (srcPath) {
      paths = getDragPaths ? getDragPaths() || [] : [];
      if (!paths.length) paths = [srcPath];
      e.data.setEffectAllowed("copyMove");
      e.data.setData(DRAG_TYPE, paths.join("\n"));
      // The string fallback lets other surfaces (e.g. browser address
      // bar) see something legible if they accept text drops.
      e.data.setData("text/plain", paths.join("\n"));
      // Drag-out to host OS (Chromium-only): if hover/pointerdown's
      // prep resolved before the user started dragging, attach the
      // entry. If the read hadn't finished (fast drag), drag-out just
      // doesn't engage this one time — internal drag still works.
      if (dragOutEntry) e.data.setData("DownloadURL", dragOutEntry);
    } else {
      e.data.setEffectAllowed("move");
      e.data.setData(DRAG_TYPE_ICON, "1");
    }
    if (onDragStart) onDragStart({ paths });
  });
  onElementDragDelegated(item, "dragend", (_t, e) => {
    item.classList.remove("dragging");
    if (onDragEnd) {
      const uncaught = consumeUncaughtDropFlag();
      onDragEnd({ uncaught, clientX: e.x, clientY: e.y });
    }
    // Hand the host browser time to fetch the blob URL before we drop
    // it. 60s comfortably covers even a slow Finder write of a large
    // file; the URL is unique-per-press so leaking it briefly is fine.
    if (dragOutBlobUrl) {
      const url = dragOutBlobUrl;
      dragOutBlobUrl = null;
      dragOutEntry = null;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  });
}

// Parse the multi-path payload written by makeDraggable. Returns an
// array (possibly empty). Always use this rather than getData(DRAG_TYPE)
// directly so legacy single-path callers handle multi transparently.
export function readDragPaths(dt: DataTransfer | null) {
  if (!dt) return [];
  const data = dt.getData(DRAG_TYPE);
  if (!data) return [];
  return data.split("\n").filter(Boolean);
}

// Wire `el` as a folder drop target. On a valid app-drag-over, prevent
// default (required to allow drop) and add a highlight class. On drop,
// call `onDrop(srcPaths)` with an array of source paths (a single-drag
// passes a one-element array).
//
// The `accept` predicate (optional) lets the target reject specific
// source paths (e.g. dropping a folder onto itself).
//
// `onExternalDrop` (optional) opts the target in to OS file drags
// (DataTransfer.types includes 'Files'). It receives the raw
// DataTransfer so the handler can do async work like
// getAsFileSystemHandle. When omitted, external drags are ignored —
// e.g. Trash doesn't want OS files dropped onto it.
export function makeFolderDropTarget(
  el: HTMLElement,
  onDrop: (srcPaths: string[]) => void | Promise<void>,
  {
    accept = null,
    dropEffect = "copy",
    onExternalDrop = null,
  }: {
    accept?: ((srcPaths: string[]) => boolean) | null;
    dropEffect?: "copy" | "move" | "link" | "none";
    onExternalDrop?: ((dt: DataTransfer) => void | Promise<void>) | null;
  } = {},
) {
  const zone = el;
  onElementDragDelegated(zone, "dragover", (_t, e) => {
    const internal = e.data.hasType(DRAG_TYPE);
    const external = onExternalDrop && e.data.hasType("Files");
    if (!internal && !external) return;
    e.preventDefault();
    e.data.setDropEffect(dropEffect);
    zone.classList.add("drop-target");
  });
  onElementDragDelegated(zone, "dragleave", (_t, e) => {
    // dragleave fires when leaving a child too — only clear when the
    // pointer actually leaves the target (relatedInside() is the shared
    // "is the pointer still within me" test).
    if (e.relatedInside()) return;
    zone.classList.remove("drop-target");
  });
  onElementDragDelegated(zone, "drop", (_t, e) => {
    zone.classList.remove("drop-target");
    if (e.data.hasType(DRAG_TYPE)) {
      const paths = (e.data.getData(DRAG_TYPE) || "").split("\n").filter(Boolean);
      if (!paths.length) return;
      if (accept && !accept(paths)) return;
      e.preventDefault();
      e.stopPropagation();
      onDrop(paths);
      return;
    }
    // OS-file ingest is the one boundary that needs the real DataTransfer
    // (getAsFileSystemHandle / items) — reach it through the escape hatch.
    if (onExternalDrop && e.data.hasType("Files")) {
      const dt = e.data.raw();
      if (!dt) return;
      e.preventDefault();
      e.stopPropagation();
      onExternalDrop(dt);
    }
  });
}
