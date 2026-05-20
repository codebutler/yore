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

// File drag — carries one source VFS path per line. Multi-select drags
// emit multiple lines; single drags emit one. Receivers should use
// readDragPaths() to parse.
export const DRAG_TYPE = 'application/x-grid-path';
// Reposition-only drag — used for built-in desktop icons (PC, Network,
// Trash) so they can be repositioned without folder/trash drop targets
// trying to consume them as files. Carries no payload.
export const DRAG_TYPE_ICON = 'application/x-grid-icon';

function isGridDrag(dt) {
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
const NON_DESKTOP_GUARD = 'cb-window, cb-taskbar, cb-start-menu, cb-start-button, cb-task-button, cb-tray, cb-tray-icon, .cb-context-menu, .cb-popup';

// Install the suppression handlers once at module load. Without them
// the browser plays a "snap back to source" animation on every drop
// that isn't preventDefault'd somewhere, which manifests as the icon
// flying back to its old spot before our dragend handler runs.
function installSuppressors() {
  document.addEventListener('dragover', (ev) => {
    if (!isGridDrag(ev.dataTransfer)) return;
    ev.preventDefault();
  });
  document.addEventListener('drop', (ev) => {
    if (!isGridDrag(ev.dataTransfer)) return;
    // Folder/trash drop handlers stopPropagation, so we only see drops
    // that nothing claimed. Flag for the source's dragend — but only
    // when the drop actually landed on bare desktop. Drops on chrome
    // (windows, taskbar, etc.) leave the flag false so the source
    // stays put instead of teleporting under the window.
    ev.preventDefault();
    const target = /** @type {HTMLElement} */ (ev.target);
    if (target && target.closest && target.closest(NON_DESKTOP_GUARD)) return;
    lastDropWasUncaught = true;
  });
}
if (typeof document !== 'undefined') installSuppressors();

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
export function makeDraggable(el, srcPath, { onDragStart = null, onDragEnd = null, getDragPaths = null } = {}) {
  el.draggable = true;
  el.addEventListener('dragstart', (ev) => {
    // Reset the uncaught flag so a leftover from a previous drag (e.g.
    // a Filer-tile drag with no onDragEnd) doesn't bleed into this
    // drag's dragend reading.
    lastDropWasUncaught = false;
    el.classList.add('dragging');
    let paths = [];
    if (srcPath) {
      paths = getDragPaths ? (getDragPaths() || []) : [];
      if (!paths.length) paths = [srcPath];
      ev.dataTransfer.effectAllowed = 'copyMove';
      ev.dataTransfer.setData(DRAG_TYPE, paths.join('\n'));
      // The string fallback lets other surfaces (e.g. browser address
      // bar) see something legible if they accept text drops.
      ev.dataTransfer.setData('text/plain', paths.join('\n'));
    } else {
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData(DRAG_TYPE_ICON, '1');
    }
    if (onDragStart) onDragStart({ paths });
  });
  el.addEventListener('dragend', (ev) => {
    el.classList.remove('dragging');
    if (onDragEnd) {
      const uncaught = consumeUncaughtDropFlag();
      onDragEnd({ uncaught, clientX: ev.clientX, clientY: ev.clientY });
    }
  });
}

// Parse the multi-path payload written by makeDraggable. Returns an
// array (possibly empty). Always use this rather than getData(DRAG_TYPE)
// directly so legacy single-path callers handle multi transparently.
export function readDragPaths(dt) {
  if (!dt) return [];
  const data = dt.getData(DRAG_TYPE);
  if (!data) return [];
  return data.split('\n').filter(Boolean);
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
export function makeFolderDropTarget(el, onDrop, { accept = null, dropEffect = 'copy', onExternalDrop = null } = {}) {
  el.addEventListener('dragover', (ev) => {
    const types = ev.dataTransfer && ev.dataTransfer.types;
    if (!types) return;
    const internal = types.includes(DRAG_TYPE);
    const external = onExternalDrop && types.includes('Files');
    if (!internal && !external) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = dropEffect;
    el.classList.add('drop-target');
  });
  el.addEventListener('dragleave', (ev) => {
    // dragleave fires when leaving a child too — only clear when the
    // pointer actually leaves the target. relatedTarget is the element
    // we're entering; if it's still inside `el`, ignore.
    if (ev.relatedTarget && el.contains(ev.relatedTarget)) return;
    el.classList.remove('drop-target');
  });
  el.addEventListener('drop', (ev) => {
    el.classList.remove('drop-target');
    const types = ev.dataTransfer ? [...ev.dataTransfer.types] : [];
    if (types.includes(DRAG_TYPE)) {
      const paths = readDragPaths(ev.dataTransfer);
      if (!paths.length) return;
      if (accept && !accept(paths)) return;
      ev.preventDefault();
      ev.stopPropagation();
      onDrop(paths);
      return;
    }
    if (onExternalDrop && types.includes('Files')) {
      ev.preventDefault();
      ev.stopPropagation();
      onExternalDrop(ev.dataTransfer);
    }
  });
}
