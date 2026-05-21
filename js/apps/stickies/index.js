// Stickies — desktop-layer floating sticky notes. Each sticky is a
// cb-window with `sticky` + `noTaskButton` so it sits in the band
// between the wallpaper and normal windows, never crowds the taskbar,
// and stays below focused app windows even when clicked.
//
// Storage: VFS records under /Home/Library/Stickies/ — Library because
// stickies are app-managed objects accessed through the Stickies UI,
// not files the user moves around in Filer. Geometry (x/y/w/h) and
// color are hung off the record so the Info dialog surfaces them
// automatically and they survive reloads. On first run any pre-existing
// /Home/Documents/Notes/ records are migrated to the new folder +
// creator.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import {
  stat as vfsStat,
  list as vfsList,
  readById,
  writeById,
  write as vfsWrite,
  patchById,
  move as vfsMove,
  remove as vfsRemove,
  mkdir as vfsMkdir,
  isWritablePath,
} from '../../vfs/index.js';
import { followById } from '../../follow-by-id.js';
import {
  showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE,
} from '../../window-actions.js';
import { bringToFront } from '../../window-manager/index.js';
import { on as busOn } from '../../bus.js';
import {
  mountWindow, getAllInstanceWindows, getInstanceWindow,
} from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import * as tray from '../../taskbar/tray.js';
import { openMenu } from '../../menu.js';
import { openApp } from '../../app-registry.js';
import { CELL } from '../../state.js';

const STICKIES_DIR = '/Home/Library/Stickies';
const LEGACY_DIR = '/Home/Documents/Notes';
const TRAY_ID = 'stickies';
const SAVE_DEBOUNCE_MS = 400;
const DEFAULT_W = 220;
const DEFAULT_H = 180;
const PLACEMENT_BASE_X = 80;
const PLACEMENT_BASE_Y = 80;
const PLACEMENT_STEP = 30;

function snap(v) { return Math.round(v / CELL) * CELL; }

function pathLabel(path) {
  if (!path) return 'Sticky';
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base || 'Sticky';
}

// Title-row preview for the tray menu. First non-empty line, trimmed.
function previewLine(body, fallback) {
  if (!body) return fallback;
  for (const line of body.split('\n')) {
    const t = line.trim();
    if (t) return t.length > 36 ? t.slice(0, 35) + '…' : t;
  }
  return fallback;
}

function liveStickies() { return getAllInstanceWindows('stickies'); }
function isWinVisible(win) {
  return !win.classList.contains('minimized') && !win.dataset.closed;
}

// ── Migration ────────────────────────────────────────────────────────
// Runs once at boot via eager mount(). Moves every `type: 'note'`
// record under /Home/Documents/Notes/ to /Home/Documents/Stickies/ and
// updates the creator. Best-effort: per-record failures are logged
// but don't stop the rest.
async function migrateLegacyNotes() {
  const legacy = await vfsStat(LEGACY_DIR).catch(() => null);
  if (!legacy || legacy.type !== 'folder') return;
  const children = await vfsList(LEGACY_DIR).catch(() => []);
  if (!children.length) {
    try { await vfsRemove(LEGACY_DIR); } catch { /* may not be writable */ }
    return;
  }
  try { await vfsMkdir(STICKIES_DIR); }
  catch (err) {
    if (err?.code !== 'EEXIST' && err?.code !== 'EISDIR') {
      console.warn('[stickies] mkdir failed:', err);
    }
  }
  for (const child of children) {
    // Migrate every non-folder child. The old Notes app saved with
    // `writeById(id, { body })` which stripped `type` off the record,
    // so some legitimate notes no longer report `type: 'note'` — a
    // type filter here would silently leave them stranded.
    if (child.type === 'folder') continue;
    const dst = STICKIES_DIR + '/' + child.name;
    try {
      await vfsMove(child.path, dst);
      await patchById(child.id, { type: 'note', creator: 'stickies' });
    } catch (e) {
      console.warn('[stickies] migrate failed for', child.path, e);
    }
  }
  try {
    const remaining = await vfsList(LEGACY_DIR);
    if (!remaining.length) await vfsRemove(LEGACY_DIR);
  } catch { /* leave non-empty legacy folder alone */ }
}

// Pick a fresh name for a new sticky inside STICKIES_DIR.
async function nextStickyName() {
  let items = [];
  try { items = await vfsList(STICKIES_DIR); } catch { /* folder not there yet */ }
  const names = new Set(items.map((i) => i.name));
  let n = 1;
  while (names.has('Sticky ' + n)) n++;
  return 'Sticky ' + n;
}

// Pick a cascade placement that doesn't directly overlap any open
// sticky. Falls back to the cascade base if nothing else fits.
function pickPlacement() {
  const taken = new Set();
  for (const w of liveStickies()) {
    const l = parseFloat(w.style.left), t = parseFloat(w.style.top);
    if (!Number.isNaN(l) && !Number.isNaN(t)) taken.add(l + ',' + t);
  }
  for (let i = 0; i < 12; i++) {
    const x = snap(PLACEMENT_BASE_X + i * PLACEMENT_STEP);
    const y = snap(PLACEMENT_BASE_Y + i * PLACEMENT_STEP);
    if (!taken.has(x + ',' + y)) return { x, y };
  }
  return { x: snap(PLACEMENT_BASE_X), y: snap(PLACEMENT_BASE_Y) };
}

// Eager-boot migration. Idempotent — bails out fast when the legacy
// folder isn't around. Surfaced on the instance returned by create()
// so the registry's mountEagerApps hook invokes it.
async function bootMigration() {
  try { await migrateLegacyNotes(); }
  catch (e) { console.error('[stickies] migration error:', e); }
}

// Custom create() override used by the registry's `creates:` entry.
// Lands the new record in /Home/Documents/Stickies/ regardless of
// where the menu was invoked, then opens the sticky immediately via
// the standard openApp lifecycle. `extras.x` / `extras.y` (from the
// desktop right-click cursor) seed the initial position so the
// sticky appears under the cursor.
export async function createSticky(_parentPath, extras = {}) {
  try { await vfsMkdir(STICKIES_DIR); }
  catch (err) {
    if (err?.code !== 'EEXIST' && err?.code !== 'EISDIR') throw err;
  }
  const name = await nextStickyName();
  const placement = (extras && Number.isFinite(extras.x) && Number.isFinite(extras.y))
    ? { x: snap(extras.x), y: snap(extras.y) }
    : pickPlacement();
  const path = STICKIES_DIR + '/' + name;
  await vfsWrite(path, {
    type: 'note', creator: 'stickies', body: '',
    x: placement.x, y: placement.y, w: DEFAULT_W, h: DEFAULT_H,
  });
  // Route through openApp so the app's create() factory + lifecycle
  // record stays consistent with how Start menu / file-opener launches
  // work (one shared instance per process).
  await openApp('stickies', path);
  return path;
}

export function create() {
  return buildInstance();
}

function buildInstance() {
  let beforeCloseUnsub = null;
  let trayRegistered = false;
  const onPageHide = () => {
    for (const win of liveStickies()) flushSave(win._instance);
  };

  function isVisible() {
    return liveStickies().some(isWinVisible);
  }

  function bindLifecycleListeners() {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win) => {
      const entry = win._instance;
      if (!entry || win.getAttribute('app') !== 'stickies') return;
      flushSave(entry);
      entry.unfollow?.();
      entry.geomObserver?.disconnect();
      if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
      // Defer the tray refresh — at TOPIC_BEFORE_CLOSE the window is
      // still in the DOM, so liveStickies() would still include it.
      setTimeout(refreshTray, 0);
    });
    window.addEventListener('pagehide', onPageHide);
  }

  function ensureTrayIcon() {
    if (trayRegistered) {
      refreshTray();
      return;
    }
    trayRegistered = true;
    tray.add({
      id: TRAY_ID,
      label: 'Stickies',
      icon: 'px-note',
      onClick: openTrayMenu,
      onContextMenu: openTrayMenu,
    });
    refreshTray();
  }

  function refreshTray() {
    const visible = liveStickies().filter(isWinVisible);
    if (!visible.length) {
      if (trayRegistered) {
        tray.remove(TRAY_ID);
        trayRegistered = false;
      }
      return;
    }
    if (!trayRegistered) {
      ensureTrayIcon();
      return;
    }
    tray.update(TRAY_ID, { label: `Stickies (${visible.length})` });
  }

  function openTrayMenu(e) {
    const x = e?.clientX ?? 0, y = e?.clientY ?? 0;
    const open = liveStickies().filter(isWinVisible);
    const stickyItems = open.map((win) => ({
      label: previewLine(win._instance?.area?.value, pathLabel(win._instance?.path)),
      action: () => {
        showWindowGroup(win);
        bringToFront(win);
      },
    }));
    /** @type {any[]} */
    const items = [
      { label: 'New Sticky', action: () => show() },
    ];
    if (stickyItems.length) {
      items.push({ separator: true });
      items.push({
        label: 'Bring All to Front',
        action: () => {
          for (const w of open) {
            showWindowGroup(w);
            bringToFront(w);
          }
        },
      });
      items.push({ separator: true });
      items.push(...stickyItems);
    }
    openMenu({ x, y, items });
  }

  // show(path) — open or focus the sticky at `path`. With no `path`
  // (Start menu launch, tray "New Sticky"), lazy-creates a fresh
  // sticky and opens it.
  async function show(path) {
    bindLifecycleListeners();
    let entryStat = path ? await vfsStat(path).catch(() => null) : null;
    if (!entryStat) {
      if (path && !isWritablePath(path)) {
        console.warn('[stickies] cannot open missing read-only sticky:', path);
        return;
      }
      const target = path || (await (async () => {
        try { await vfsMkdir(STICKIES_DIR); }
        catch (err) {
          if (err?.code !== 'EEXIST' && err?.code !== 'EISDIR') throw err;
        }
        const name = await nextStickyName();
        return STICKIES_DIR + '/' + name;
      })());
      const placement = pickPlacement();
      const created = await vfsWrite(target, {
        type: 'note', creator: 'stickies', body: '',
        x: placement.x, y: placement.y, w: DEFAULT_W, h: DEFAULT_H,
      });
      entryStat = created;
    }
    const id = entryStat.id;
    const rec = await readById(id).catch(() => entryStat);
    const initialX = Number.isFinite(rec?.x) ? rec.x : snap(PLACEMENT_BASE_X);
    const initialY = Number.isFinite(rec?.y) ? rec.y : snap(PLACEMENT_BASE_Y);
    const initialW = Number.isFinite(rec?.w) ? rec.w : DEFAULT_W;
    const initialH = Number.isFinite(rec?.h) ? rec.h : DEFAULT_H;
    const win = await mountWindow({
      app: 'stickies',
      instanceKey: id,
      title: 'sticky:' + id,
      label: pathLabel(entryStat.path),
      sticky: true,
      noTaskButton: true,
      noMaximize: true,
      noMinimize: true,
      minimized: true,
      width: initialW,
      height: initialH,
      body: () => loadTemplate('js/apps/stickies/template.html', 'tpl-sticky'),
      setup: (mountedWin) => {
        // Seed initial position before the cascade-fallback runs.
        mountedWin.style.left = initialX + 'px';
        mountedWin.style.top  = initialY + 'px';
        const entry = {
          win: mountedWin, area: null, banner: null,
          saveTimer: null, geomObserver: null,
          id, path: entryStat.path,
          // Last persisted geometry — used by the observer to debounce.
          lastX: initialX, lastY: initialY, lastW: initialW, lastH: initialH,
        };
        mountedWin._instance = entry;
        entry.ready = wireStickyWindow(entry);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
    setTimeout(() => {
      const area = win._instance.area;
      if (!area) return;
      area.focus();
      area.setSelectionRange(area.value.length, area.value.length);
    }, 80);
    ensureTrayIcon();
    return win;
  }

  function hide() {
    for (const win of liveStickies()) {
      if (isWinVisible(win)) {
        flushSave(win._instance);
        hideWindowGroup(win);
      }
    }
    refreshTray();
  }

  function openFile(entry) {
    if (entry?.path) show(entry.path);
  }

  function quit() {
    try { beforeCloseUnsub?.(); } catch {}
    beforeCloseUnsub = null;
    window.removeEventListener('pagehide', onPageHide);
    if (trayRegistered) {
      tray.remove(TRAY_ID);
      trayRegistered = false;
    }
  }

  async function wireStickyWindow(entry) {
    entry.area   = entry.win.querySelector('.sticky-area');
    entry.banner = entry.win.querySelector('.sticky-banner');
    applyWritability(entry);
    await loadInto(entry);
    entry.area.addEventListener('input', () => scheduleSave(entry));
    entry.area.addEventListener('blur', () => flushSave(entry));

    // Persist geometry. cb-window writes style.left/top on drag pointerup
    // and style.width/height on resize pointermove (final value on
    // pointerup too). MutationObserver on the style attribute catches
    // both with the same debounce as the body save.
    entry.geomObserver = new MutationObserver(() => scheduleGeomSave(entry));
    entry.geomObserver.observe(entry.win, { attributes: true, attributeFilter: ['style'] });

    entry.unfollow = followById(entry.id, /** @type {any} */ ({
      onPath: (newPath) => {
        entry.path = newPath;
        entry.win.setAttribute('label', pathLabel(newPath));
        applyWritability(entry);
      },
      onGone: () => {
        hideWindowGroup(entry.win);
        entry.unfollow?.();
        entry.geomObserver?.disconnect();
        refreshTray();
      },
    }));
  }

  function applyWritability(entry) {
    const writable = isWritablePath(entry.path);
    if (entry.area) entry.area.readOnly = !writable;
    if (entry.banner) entry.banner.hidden = writable;
  }

  async function loadInto(entry) {
    try {
      const rec = await readById(entry.id);
      entry.area.value = rec?.body || '';
    } catch (e) {
      console.error('[stickies] load failed:', e);
      entry.area.value = '';
    }
  }

  function scheduleSave(entry) {
    if (!isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry) {
    if (!entry?.area) return;
    if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
    if (!isWritablePath(entry.path)) return;
    patchById(entry.id, { body: entry.area.value }).catch((e) => {
      console.error('[stickies] save failed:', e);
    });
  }

  function scheduleGeomSave(entry) {
    if (!isWritablePath(entry.path)) return;
    if (entry.geomTimer) clearTimeout(entry.geomTimer);
    entry.geomTimer = setTimeout(() => flushGeomSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushGeomSave(entry) {
    if (entry.geomTimer) { clearTimeout(entry.geomTimer); entry.geomTimer = null; }
    if (!isWritablePath(entry.path)) return;
    const win = entry.win;
    const x = parseFloat(win.style.left);
    const y = parseFloat(win.style.top);
    const w = parseFloat(win.style.width)  || win.offsetWidth  || DEFAULT_W;
    const h = parseFloat(win.style.height) || win.offsetHeight || DEFAULT_H;
    if (Number.isNaN(x) || Number.isNaN(y)) return;
    // Skip the write if nothing changed past the saved values — the
    // observer fires for unrelated style mutations (transitions
    // toggling, .visible class fade, etc.) and we don't want to
    // churn writeById for a no-op.
    if (x === entry.lastX && y === entry.lastY && w === entry.lastW && h === entry.lastH) return;
    entry.lastX = x; entry.lastY = y; entry.lastW = w; entry.lastH = h;
    patchById(entry.id, { x, y, w, h }).catch((e) => {
      console.error('[stickies] geom save failed:', e);
    });
  }

  return { show, hide, isVisible, openFile, quit, mount: bootMigration };
}
