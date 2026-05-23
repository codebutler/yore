// Desktop icon renderer. Reads /Home/Desktop entries from the VFS,
// stamps a <cb-desktop-icon> for each at its saved {x, y}, and re-renders
// on any change under that prefix. Subscribes once at init.
//
// Every icon — VFS entries and built-ins (PC, Trash) — runs through the
// same renderDesktopIcon() so display/drag/clamp behave identically.
// The two sources differ only in how they produce an IconSpec (where the
// glyph comes from, what double-click does, what context-menu shows,
// where the dragged position persists to).
//
// Double-click goes through js/file-opener.js — see openEntry there
// for the full resolution order (alias → launch types → shortcut →
// creator → opens lookup).

import {
  list as vfsList,
  stat as vfsStat,
  patch as vfsPatch,
  resolveAlias,
  subscribe as vfsSubscribe,
  remove as vfsRemove,
  moveToTrash as vfsMoveToTrash,
  emptyTrash,
  isWritablePath,
  isSharedPath,
  isUserReadOnly,
} from '../vfs/index.js';
import { openEntry as openFileEntry } from '../file-opener.js';
import { isGameActive } from '../app-registry.js';
import { createGlyph, glyphForEntry, glyphForPath } from '../icon-glyph.js';
import { wireDesktopIconDrag } from './icon-drag.js';
import { makeFolderDropTarget, DRAG_TYPE, readDragPaths } from '../drop-targets.js';
import { wireTileBehaviors, wireGridDeselect, wireMarquee, arrowKeyTileNav } from '../icon-tile.js';
import { pushHandler, isTextInput } from '../keyboard.js';
import { restoreWallpaper } from './wallpaper.js';
import { openIconMenu } from '../icon-menu.js';
import { openContextMenu } from '../context-menu.js';
import { alertDialog } from '../dialog.js';
import { workingArea } from '../window-manager/index.js';
import { dropOnFolder } from '../drop-action.js';
import { dataTransferHasFiles, extractDropFiles, importDropFilesInto } from '../external-drop.js';
import { openQuickLook, closeQuickLook, isQuickLookOpen } from '../quick-look.js';

// Icon footprint (matches cb-desktop-icon.css). Used to clamp positions
// so a shrunken viewport doesn't strand icons off-screen. Approximate
// is fine — the clamp keeps the icon visible; the persisted {x, y}
// stays untouched so growing the viewport back restores the original.
const ICON_W = 80;
const ICON_H = 80;

// Auto-placement grid for newly-arrived files. {x, y} are right/top
// offsets from the working area's right/top edges (icons stack from
// the right). The grid is column-major from the top-right corner —
// fill column 0 top-to-bottom, then column 1, etc.
const SLOT_W = 96;
const SLOT_H = 96;
const SLOT_ORIGIN_X = 40;
const SLOT_ORIGIN_Y = 40;

function clampPosition(right, top) {
  const wa = workingArea();
  return {
    right: Math.max(0, Math.min(right, Math.max(0, wa.width - ICON_W))),
    top:   Math.max(0, Math.min(top,   Math.max(0, wa.height - ICON_H))),
  };
}

function posToSlotKey(pos) {
  const col = Math.max(0, Math.round((pos.x - SLOT_ORIGIN_X) / SLOT_W));
  const row = Math.max(0, Math.round((pos.y - SLOT_ORIGIN_Y) / SLOT_H));
  return col + ',' + row;
}

function findFreeSlot(occupied) {
  const wa = workingArea();
  const maxCols = Math.max(1, Math.floor((wa.width  - SLOT_ORIGIN_X) / SLOT_W));
  const maxRows = Math.max(1, Math.floor((wa.height - SLOT_ORIGIN_Y) / SLOT_H));
  for (let col = 0; col < maxCols; col++) {
    for (let row = 0; row < maxRows; row++) {
      if (!occupied.has(col + ',' + row)) {
        return { x: SLOT_ORIGIN_X + col * SLOT_W, y: SLOT_ORIGIN_Y + row * SLOT_H };
      }
    }
  }
  return { x: SLOT_ORIGIN_X, y: SLOT_ORIGIN_Y }; // overflow — accept overlap
}


// ── Built-in icon positions ──────────────────────────────────────────
// PC and Trash live in the DOM only, never in the VFS. Position lives
// in localStorage.

const BUILTIN_POS_KEY = 'cb.desktop-builtin-positions';
function loadBuiltinPositions() {
  try { return JSON.parse(localStorage.getItem(BUILTIN_POS_KEY)) || {}; }
  catch { return {}; }
}
export function saveBuiltinPosition(id, pos) {
  const all = loadBuiltinPositions();
  all[id] = pos;
  try { localStorage.setItem(BUILTIN_POS_KEY, JSON.stringify(all)); }
  catch { /* private mode */ }
}

let desktopEl = null;

function nameOf(entry) {
  return entry.label || entry.name || '';
}

// ── IconSpec adapters ────────────────────────────────────────────────
// A normalized shape so the renderer doesn't have to care where the
// icon came from. Shape:
//   id                stable selector value (path for VFS, 'pc'/'trash' for builtins)
//   name              user-visible label
//   glyph             Pixelarticon class or null (null → mini-window fallback)
//   isAlias        true → arrow-overlay badge
//   isBuiltin        true → 'is-builtin' class + dataset.builtin
//   position          { x, y } as stored (pre-clamp)
//   open()            double-click handler
//   contextMenu(x,y)  right-click handler
//   persistPosition({x, y})  drag-drop persistence
//   onTrash           optional — fires when dropped on the Trash icon
//   isTrashItself     bool — if true, no trash-self hit-testing

async function vfsEntryToSpec(entry) {
  // Aliases: chase the chain so the desktop tile shows the target's
  // glyph (Filer pin → folder, app pin → launcher icon, etc.). The
  // Trash gets a content-aware override since the icon flips when
  // there's something inside.
  let glyph = null;
  let isTrash = false;
  let resolvedTarget = null;
  if (entry.type === 'alias') {
    resolvedTarget = await resolveAlias(entry.path).catch(() => null);
    if (entry.target === '/Home/Trash') {
      const items = await vfsList('/Home/Trash').catch(() => []);
      glyph = items.length > 0 ? 'px-trash-filled' : 'px-trash';
      isTrash = true;
    } else {
      glyph = entry.icon || await glyphForPath(entry.target);
    }
  } else {
    glyph = glyphForEntry(entry);
  }
  // Folder drop target: a desktop icon can accept dropped files when it
  // represents a folder, the underlying folder is writable, and it's not
  // the Trash (Trash has its own onTrash path with distinct semantics).
  let folderDropPath = null;
  if (!isTrash) {
    if (entry.type === 'folder' && isWritablePath(entry.path) && !isUserReadOnly(entry.path)) {
      folderDropPath = entry.path;
    } else if (entry.type === 'alias' && resolvedTarget?.type === 'folder' && isWritablePath(resolvedTarget.path) && !isUserReadOnly(resolvedTarget.path)) {
      folderDropPath = resolvedTarget.path;
    }
  }
  return {
    id: entry.path,
    name: nameOf(entry),
    glyph,
    isAlias: entry.type === 'alias' || entry.type === 'shortcut',
    isShared: entry.type === 'folder' && isSharedPath(entry.path),
    isBuiltin: false,
    position: { x: entry.x ?? 40, y: entry.y ?? 40 },
    folderDropPath,
    open: () => openEntry(entry),
    contextMenu: (cx, cy) =>
      openIconMenu(cx, cy, entry, { onOpen: () => openEntry(entry) }),
    persistPosition: ({ x, y }) => vfsPatch(entry.path, { x, y }).catch((err) => {
      console.error('[desktop] persist position failed:', err);
    }),
    isTrashItself: isTrash,
  };
}

function showAboutPC() {
  alertDialog(
    'PC\n\n© 2026 Eric Butler',
    { title: 'About PC' },
  );
}

async function pcSpec() {
  const positions = loadBuiltinPositions();
  const pos = positions.pc || { x: 40, y: 40 };
  return {
    id: 'pc',
    name: 'PC',
    glyph: 'px-computer',
    isAlias: false,
    isBuiltin: true,
    position: pos,
    open: () => openFileEntry({ type: 'folder', path: '/' }),
    contextMenu: (cx, cy) =>
      openContextMenu(cx, cy, [
        { label: 'Open',  action: () => openFileEntry({ type: 'folder', path: '/' }) },
        { separator: true },
        { label: 'About', action: () => showAboutPC() },
      ]),
    persistPosition: ({ x, y }) => saveBuiltinPosition('pc', { x, y }),
    onTrash: null,
    isTrashItself: false,
  };
}

async function trashSpec() {
  const positions = loadBuiltinPositions();
  const vh = window.innerHeight || 800;
  const pos = positions.trash || { x: 40, y: Math.max(360, vh - 120) };
  const items = await vfsList('/Home/Trash').catch(() => []);
  const isEmpty = items.length === 0;
  const glyph = isEmpty ? 'px-trash' : 'px-trash-filled';
  return {
    id: 'trash',
    name: 'Trash',
    glyph,
    isAlias: false,
    isBuiltin: true,
    position: pos,
    open: () => openFileEntry({ type: 'folder', path: '/Home/Trash' }),
    contextMenu: (cx, cy) =>
      openContextMenu(cx, cy, [
        { label: 'Open',        action: () => openFileEntry({ type: 'folder', path: '/Home/Trash' }) },
        { separator: true },
        { label: 'Empty Trash', action: () => emptyTrash(), disabled: isEmpty },
      ]),
    persistPosition: ({ x, y }) => saveBuiltinPosition('trash', { x, y }),
    onAcceptDrop: (srcPath) => vfsMoveToTrash(srcPath).catch((err) => {
      // Read-only source (e.g. /Home/Library/Cards/Address Book —
      // owned by an app) can't be removed from its mount. Surface a
      // toast rather than silently failing.
      const name = srcPath.slice(srcPath.lastIndexOf('/') + 1) || srcPath;
      const msg = err?.code === 'EROFS'
        ? `Can't trash "${name}" — it's owned by an app.`
        : `Couldn't trash "${name}": ${err?.message || err}`;
      showDropToast(msg);
      console.error('[desktop] moveToTrash failed:', err);
    }),
    isTrashItself: true,
  };
}

async function networkSpec() {
  const positions = loadBuiltinPositions();
  // Default: just below PC (which is at y=40), above the Home alias.
  const pos = positions.network || { x: 40, y: 120 };
  // Lazily ask the network service to come online when the user opens
  // /Network — without this they'd see an empty folder and have no way
  // to know they need to dial via the tray.
  const openNetwork = async () => {
    try {
      const m = await import('../net-fs/bootstrap.js');
      m.ensureNetworkForBrowse();
    } catch (e) {
      console.warn('[desktop] net-fs ensure failed:', e);
    }
    openFileEntry({ type: 'folder', path: '/Network' });
  };
  return {
    id: 'network',
    name: 'Network',
    glyph: 'px-server',
    isAlias: false,
    isBuiltin: true,
    position: pos,
    open: openNetwork,
    contextMenu: (cx, cy) =>
      openContextMenu(cx, cy, [
        { label: 'Open', action: openNetwork },
      ]),
    persistPosition: ({ x, y }) => saveBuiltinPosition('network', { x, y }),
    onTrash: null,
    isTrashItself: false,
  };
}

// ── Shared renderer ──────────────────────────────────────────────────

/**
 * @param {*} spec
 */
function renderDesktopIcon(spec) {
  const icon = document.createElement('cb-desktop-icon');
  icon.dataset.id = spec.id;
  if (spec.isBuiltin) {
    icon.dataset.builtin = spec.id;
    icon.classList.add('is-builtin');
  } else {
    icon.dataset.path = spec.id;
  }
  const { right, top } = clampPosition(spec.position.x, spec.position.y);
  icon.style.right = right + 'px';
  icon.style.top   = top + 'px';
  icon.title = spec.name;

  icon.appendChild(createGlyph(spec.glyph, {
    className: 'cb-desktop-glyph',
    isAlias: spec.isAlias,
    isShared: spec.isShared,
    fallbackClass: 'cb-desktop-mini-window',
  }));

  const label = document.createElement('div');
  label.className = 'cb-desktop-name';
  label.dataset.role = 'name';
  label.textContent = spec.name;
  icon.appendChild(label);

  // Shared click/dblclick/contextmenu wiring — right-click now
  // selects the icon before opening the menu (matches Filer).
  wireTileBehaviors(icon, desktopEl, {
    onOpen:        () => spec.open(),
    onContextMenu: (e) => spec.contextMenu(e.clientX, e.clientY),
  });

  // Source side: dragging the icon. Built-ins (PC / Trash / Network)
  // don't get source wiring — they aren't files. Repositioning happens
  // on dragend if no drop target consumed the drag.
  wireDesktopIconDrag(icon, {
    srcPath: spec.isBuiltin ? null : spec.id,
    onReposition: spec.persistPosition,
  });

  // Target side: dropping ON this icon, when it's a folder.
  if (spec.folderDropPath) {
    icon.dataset.folderDropPath = spec.folderDropPath;
    makeFolderDropTarget(icon, async (srcPaths) => {
      for (const sp of srcPaths) await dropOnFolder(sp, spec.folderDropPath);
    }, {
      accept: (sps) => sps.every((sp) => sp !== spec.id),
      onExternalDrop: async (dt) => {
        const files = await extractDropFiles(dt);
        if (files.length) await importDropFilesInto(files, spec.folderDropPath);
      },
    });
  }
  // Target side: Trash. Receives any dropped file and moves it to trash.
  if (spec.isTrashItself && spec.onAcceptDrop) {
    makeFolderDropTarget(icon, async (srcPaths) => {
      for (const sp of srcPaths) await spec.onAcceptDrop(sp);
    }, { dropEffect: 'move' });
  }
  return icon;
}

async function openEntry(entry) {
  try {
    await openFileEntry(entry);
  } catch (err) {
    if (err && err.code === 'EBROKENALIAS') {
      showBrokenAliasToast(err.entry || entry);
      return;
    }
    throw err;
  }
}

// Resolve a desktop-icon element to a VFS entry (or a synthetic one for
// the three built-ins) and hand it off to Quick Look. Built-ins are
// rendered as folder previews because their double-click action is to
// open a Filer at the corresponding path.
async function openQuickLookForIcon(iconEl) {
  const builtin = iconEl.dataset.builtin;
  if (builtin === 'pc') {
    openQuickLook({ type: 'folder', name: 'PC', label: 'PC', path: '/', icon: 'px-computer' });
    return;
  }
  if (builtin === 'trash') {
    openQuickLook({ type: 'folder', name: 'Trash', label: 'Trash', path: '/Home/Trash', icon: 'px-trash' });
    return;
  }
  if (builtin === 'network') {
    openQuickLook({ type: 'folder', name: 'Network', label: 'Network', path: '/Network', icon: 'px-server' });
    return;
  }
  const path = iconEl.dataset.path;
  if (!path) return;
  try {
    const entry = await vfsStat(path);
    if (entry) openQuickLook(entry);
  } catch (err) {
    console.warn('[desktop] quick-look stat failed:', err);
  }
}

function showBrokenAliasToast(entry) {
  const toast = document.createElement('div');
  toast.className = 'cb-toast cb-selectable';
  toast.textContent = `"${nameOf(entry)}" could not be found.`;
  const btn = document.createElement('button');
  btn.textContent = 'Remove';
  btn.addEventListener('click', () => {
    vfsRemove(entry.path).catch(() => {});
    toast.remove();
  });
  toast.appendChild(btn);
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 5000);
}

function showDropToast(text) {
  const toast = document.createElement('div');
  toast.className = 'cb-toast cb-selectable';
  toast.textContent = text;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
}

// ── Rerender ─────────────────────────────────────────────────────────
// Concurrency: two subscriptions (Desktop + Trash) can fire nearly
// simultaneously during a moveToTrash (write→trash notify, remove→desktop
// notify). A generation counter guarantees only the most-recent run
// touches the DOM.
// Paths we've already auto-placed this session — prevents racing rerenders
// from re-assigning a position before the first patch has persisted.
const autoPlaced = new Set();

let rerenderGen = 0;
async function rerender() {
  if (!desktopEl) return;
  const myGen = ++rerenderGen;
  // Snapshot the current selection so a rerender triggered by a move /
  // reposition doesn't drop the user's multi-select. Restored by id
  // after re-mounting; icons that no longer exist (moved to trash etc.)
  // naturally fall out of the set.
  const selectedIds = new Set(
    [...desktopEl.querySelectorAll('cb-desktop-icon.is-selected')].map((el) => el.dataset.id),
  );
  const entries = await vfsList('/Home/Desktop');
  if (myGen !== rerenderGen) return;

  // Build all specs (built-ins + VFS entries) before touching the DOM.
  const builtinSpecs = [await pcSpec(), await networkSpec(), await trashSpec()];

  // Seed occupied slots with built-in icons + entries that already
  // carry x/y — so the next free slot avoids whatever's there.
  const occupied = new Set();
  for (const s of builtinSpecs) occupied.add(posToSlotKey(s.position));
  for (const e of entries) {
    if (e.x != null && e.y != null) occupied.add(posToSlotKey({ x: e.x, y: e.y }));
  }

  // Place any entry that landed without coordinates (Cam snapshots,
  // future drag-from-Filer flows, etc.) so a fresh file doesn't pile
  // on top of PC.
  for (const e of entries) {
    if (e.x != null && e.y != null) continue;
    if (autoPlaced.has(e.path)) continue;
    const pos = findFreeSlot(occupied);
    occupied.add(posToSlotKey(pos));
    autoPlaced.add(e.path);
    e.x = pos.x;
    e.y = pos.y;
    vfsPatch(e.path, { x: pos.x, y: pos.y }).catch((err) => {
      console.error('[desktop] auto-place patch failed:', err);
    });
  }

  /** @type {any[]} */
  const specs = [...builtinSpecs];
  for (const entry of entries) {
    const spec = await vfsEntryToSpec(entry);
    specs.push(spec);
    if (myGen !== rerenderGen) return;
  }

  const nodes = specs.map(renderDesktopIcon);
  while (desktopEl.firstChild) desktopEl.removeChild(desktopEl.firstChild);
  for (const node of nodes) {
    if (selectedIds.has(node.dataset.id)) node.classList.add('is-selected');
    desktopEl.appendChild(node);
  }
}

export async function initDesktop() {
  desktopEl = document.querySelector('cb-desktop');
  if (!desktopEl) return;
  // Kick the net-fs subsystem in the background. It waits for the
  // network to be online before doing anything, so this is cheap and
  // safe — once the user dials (via Buddies / the tray icon / the
  // Network desktop icon below), the cb-netfs lobby joins and peers
  // populate /Network.
  import('../net-fs/bootstrap.js')
    .then((m) => m.start())
    .catch((e) => console.warn('[desktop] net-fs bootstrap failed:', e));
  await rerender();
  // Clicks anywhere outside a desktop icon deselect the desktop's
  // selection. Document-level so clicking into a window also clears
  // (cb-desktop only sees its own empty area now).
  document.addEventListener('pointerdown', (e) => {
    if (!desktopEl) return;
    const tgt = /** @type {HTMLElement} */ (e.target);
    if (tgt.closest && tgt.closest('cb-desktop-icon')) return;
    desktopEl.querySelectorAll('cb-desktop-icon.is-selected').forEach((el) => el.classList.remove('is-selected'));
  });

  // Drag-to-select on the bare desktop. Scoped to cb-desktop (which is
  // pointer-events:auto) so windows / taskbar / menus naturally own
  // their own pointerdowns by stacking above us — no chrome denylist
  // needed. Only desktop icons need to be skipped because they bubble
  // up to this same listener.
  //
  // appendTo: desktopEl traps the marquee div inside cb-desktop's
  // stacking context (root z=10). Windows live inside #content's
  // separate stacking context (also root z=10, later in DOM), so
  // anything in cb-desktop paints UNDER all windows regardless of
  // the marquee's local z-index. Appending to document.body would
  // put the marquee in the root context where any z-index > 10
  // paints over #content as a whole — i.e. over every window.
  wireMarquee({
    trigger: desktopEl,
    appendTo: desktopEl,
    getTiles: () => [...desktopEl.querySelectorAll('cb-desktop-icon')],
    shouldStart: (e) => {
      const tgt = /** @type {HTMLElement} */ (e.target);
      return !(tgt.closest && tgt.closest('cb-desktop-icon'));
    },
  });

  // Arrow keys move the selection between desktop icons — but only
  // when no window is active (otherwise the active app owns arrows),
  // no game toy is running (Snake/Chomp/etc. own arrows full-screen),
  // and no text input is focused. Low-priority pushHandler so app-
  // level handlers preempt.
  const navHandler = arrowKeyTileNav({
    getTiles: () => [...document.querySelectorAll('cb-desktop-icon')],
  });
  pushHandler('desktop-icons', (e) => {
    if (document.querySelector('cb-window.active')) return false;
    if (isGameActive()) return false;
    if (isTextInput(e)) return false;
    // Enter: open the selected desktop icon (same as double-click).
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const sel = /** @type {any} */ (document.querySelector('cb-desktop-icon.is-selected'));
      if (sel?._tileOpen) { sel._tileOpen(); return true; }
      return false;
    }
    // Space: Quick Look the selected desktop icon. Built-ins (PC/Trash/
    // Network) get a synthetic folder/info entry; VFS icons resolve via
    // stat. If the panel is already open, Space dismisses (Quick Look's
    // own handler runs higher in the stack, but this guards against
    // races where focus skips it).
    if ((e.key === ' ' || e.code === 'Space') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      if (isQuickLookOpen()) { closeQuickLook(); return true; }
      const sel = document.querySelector('cb-desktop-icon.is-selected');
      if (!sel) return false;
      openQuickLookForIcon(sel);
      return true;
    }
    const consumed = navHandler(e);
    if (consumed && isQuickLookOpen()) {
      const sel = document.querySelector('cb-desktop-icon.is-selected');
      if (sel) openQuickLookForIcon(sel);
    }
    return consumed;
  });
  // The bare desktop accepts file drops: anything dragged onto empty
  // desktop area moves into /Home/Desktop and lands at the drop spot.
  // Desktop icons being repositioned (source already in /Home/Desktop)
  // are handled by the source's dragend handler — skip here.
  //
  // Listening on document because cb-desktop is pointer-events: none
  // (so the canvas behind it can receive clicks). Folder/Filer-grid
  // drop targets call stopPropagation, so our handler only fires when
  // the cursor was on bare desktop area.
  document.addEventListener('dragover', (ev) => {
    if (!ev.dataTransfer) return;
    const internal = ev.dataTransfer.types.includes(DRAG_TYPE);
    const external = dataTransferHasFiles(ev.dataTransfer);
    if (!internal && !external) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = internal ? 'move' : 'copy';
  });
  // Multi-drop stacks vertically from the cursor; single drops land
  // exactly under the cursor (no grid snap — the dropped position is
  // honored verbatim, same as the user sees while dragging).
  const STACK_STEP = 40;
  const dropPosBase = (ev) => ({
    x: Math.max(0, window.innerWidth - ev.clientX - ICON_W / 2),
    y: Math.max(0, ev.clientY - ICON_H / 2),
  });
  const isOverChrome = (ev) => {
    const target = /** @type {HTMLElement} */ (ev.target);
    return !!(target.closest && target.closest('cb-window, cb-taskbar, cb-start-menu, .cb-context-menu'));
  };
  document.addEventListener('drop', (ev) => {
    if (!ev.dataTransfer) return;
    const internal = ev.dataTransfer.types.includes(DRAG_TYPE);
    const external = dataTransferHasFiles(ev.dataTransfer);
    if (!internal && !external) return;
    // Don't act if the cursor is over a window — user probably didn't
    // intend a desktop drop.
    if (isOverChrome(ev)) return;
    if (internal) {
      const srcPaths = readDragPaths(ev.dataTransfer)
        .filter((p) => p.slice(0, p.lastIndexOf('/')) !== '/Home/Desktop');
      // Nothing to move (all sources already on desktop) → reposition path runs.
      if (!srcPaths.length) return;
      ev.preventDefault();
      ev.stopPropagation();
      const { x: baseX, y: baseY } = dropPosBase(ev);
      // Stack multi-drops vertically from the cursor so they don't pile
      // onto a single cell. Single-path drops land exactly at the cursor.
      (async () => {
        for (let i = 0; i < srcPaths.length; i++) {
          const srcPath = srcPaths[i];
          const name = srcPath.slice(srcPath.lastIndexOf('/') + 1);
          const dst = '/Home/Desktop/' + name;
          const moved = await dropOnFolder(srcPath, '/Home/Desktop');
          if (moved) {
            try { await vfsPatch(dst, { x: baseX, y: baseY + i * STACK_STEP }); }
            catch (err) { console.warn('[desktop] drop position patch failed:', err); }
          }
        }
      })();
      return;
    }
    // External OS file drop. Import as blob records under /Home/Desktop
    // and position each at the drop spot (stacked vertically for multi).
    ev.preventDefault();
    ev.stopPropagation();
    const { x: baseX, y: baseY } = dropPosBase(ev);
    (async () => {
      const files = await extractDropFiles(ev.dataTransfer);
      if (!files.length) return;
      const dstPaths = await importDropFilesInto(files, '/Home/Desktop');
      for (let i = 0; i < dstPaths.length; i++) {
        try { await vfsPatch(dstPaths[i], { x: baseX, y: baseY + i * STACK_STEP }); }
        catch (err) { console.warn('[desktop] external drop position patch failed:', err); }
      }
    })();
  });

  vfsSubscribe('/Home/Desktop', rerender);
  // Trash glyph + drop-target hit-testing depend on /Home/Trash contents.
  vfsSubscribe('/Home/Trash', rerender);
  // Re-render on viewport resize so icon positions get clamped back
  // into the visible area when the window shrinks.
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { resizeTimer = null; rerender(); }, 100);
  });
  await restoreWallpaper();
}
