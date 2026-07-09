// stickies/dom-host.js — DOM-side window lifecycle for Stickies (plain .js,
// outside the no-DOM gate). Owns everything the toolkit's WindowChrome
// seam doesn't cover: mounting via mountToolkitInstanceWindow (instanceKey
// per note), geometry persistence (drag/resize → VFS record), the
// active/inactive titlebar-zone offset, the paper-color/pin/rename/delete
// context menu, dual-adopting style.css (chrome CSS light-DOM + the
// scrollbar pseudo-elements shadow-DOM), the dir-watcher that reconciles
// open windows against STICKIES_DIR, and the tray icon. view.ts only
// builds the body (banner + textarea); everything here drives it through
// the small imperative handle buildStickyBody returns.

import { importCss } from "../../css-import.js";
// Adopted in TWO places — see the long note at the top of style.css.
const styleSheet = importCss(import.meta.url, "./style.css");
styleSheet
  .then((sheet) => {
    if (!document.adoptedStyleSheets.includes(sheet)) {
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
  })
  .catch((e) => console.error("[stickies] chrome stylesheet adopt failed:", e));

import {
  stat as vfsStat,
  list as vfsList,
  readById,
  write as vfsWrite,
  patchById,
  remove as vfsRemove,
  mkdir as vfsMkdir,
  appFolderIcon,
  moveToTrash as vfsMoveToTrash,
  renameById as vfsRenameById,
  subscribe as vfsSubscribe,
  isWritablePath,
} from "../../vfs/index.js";
import { followById } from "../../follow-by-id.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { bringToFront, TOPIC_WINDOWS_CHANGED } from "../../window-manager/index.js";
import { emit as busEmit } from "../../bus.js";
import { getAllInstanceWindows } from "../../app-mount.js";
import { mountToolkitInstanceWindow } from "../../gui-app.ts";
import * as tray from "../../taskbar/tray.js";
import { openMenu } from "../../menu.js";
import { confirmDialog, customDialog } from "../../dialog.js";
import { isMobile } from "../../mobile.js";
import { signal } from "../../../sdk/gui/toolkit.ts";
import { buildStickyBody } from "./view.ts";
import {
  STICKIES_DIR,
  DEFAULT_W,
  DEFAULT_H,
  SAVE_DEBOUNCE_MS,
  PLACEMENT_BASE_X,
  PLACEMENT_BASE_Y,
  TITLEBAR_H,
  COLORS,
  snap,
  pathLabel,
  normalizeColor,
  isUnloved,
  nextStickyName,
  pickPlacement,
  migrateLegacyNotes,
} from "./store.ts";

const STICKIES_DIR_ICON = appFolderIcon("px-sticker");
const TRAY_ID = "stickies";

export function liveStickies() {
  return getAllInstanceWindows("stickies");
}
export function isWinVisible(win) {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

// One-time legacy migration, kicked off at module load exactly like the
// classic app (the registry loads this module lazily on first launch, so
// "module load" IS "first launch"). Launch entries await it so freshly
// migrated notes appear in the same open. Idempotent — instant no-op once
// /Home/Documents/Notes is gone.
const legacyMigration = migrateLegacyNotes(STICKIES_DIR_ICON).catch((e) =>
  console.warn("[stickies] legacy migration failed:", e),
);

export async function ensureStickiesDir() {
  await legacyMigration;
  try {
    await vfsMkdir(STICKIES_DIR, { icon: STICKIES_DIR_ICON });
  } catch (err) {
    if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw err;
  }
}

// Custom create() override used by the registry's `creates:` entry — lands
// the new record in STICKIES_DIR regardless of where the menu fired, then
// opens it via the standard openApp lifecycle. `extras.x`/`extras.y` (the
// desktop right-click cursor) seed the initial position; the desktop menu
// pre-flips x to a right-edge offset (desktop icons use style.right), so
// it's flipped back here.
export async function createStickyRecord(extras = {}) {
  await ensureStickiesDir();
  const name = await nextStickyName();
  const placement =
    extras && Number.isFinite(extras.x) && Number.isFinite(extras.y)
      ? { x: snap(window.innerWidth - extras.x), y: snap(extras.y) }
      : pickPlacement(openStickyPositions());
  const path = STICKIES_DIR + "/" + name;
  await vfsWrite(path, {
    type: "note",
    creator: "stickies",
    body: "",
    x: placement.x,
    y: placement.y,
    w: DEFAULT_W,
    h: DEFAULT_H,
  });
  return path;
}

function openStickyPositions() {
  const out = [];
  for (const w of liveStickies()) {
    const l = parseFloat(w.style.left),
      t = parseFloat(w.style.top);
    if (!Number.isNaN(l) && !Number.isNaN(t)) out.push({ x: l, y: t });
  }
  return out;
}

// Public launch entry. With no `path`, opens any existing stickies;
// creates a fresh one only when the dir is empty.
export async function showStickies(runtime, path) {
  runtime.bindLifecycleListeners();
  await legacyMigration;
  let target = path;
  if (!target) {
    const existing = await vfsList(STICKIES_DIR).catch(() => []);
    const hasStickies = existing.some((it) => it.type !== "folder");
    if (!hasStickies) {
      await ensureStickiesDir();
      const name = await nextStickyName();
      target = STICKIES_DIR + "/" + name;
      const placement = pickPlacement(openStickyPositions());
      await vfsWrite(target, {
        type: "note",
        creator: "stickies",
        body: "",
        x: placement.x,
        y: placement.y,
        w: DEFAULT_W,
        h: DEFAULT_H,
      });
    }
  }
  await syncAllStickies(runtime, { focusPath: target });
}

export async function openUrlStickies(runtime, parsed, quitApp) {
  if (parsed?.rest === "startup") {
    const items = await vfsList(STICKIES_DIR).catch(() => []);
    const hasStickies = items.some((it) => it.type !== "folder");
    if (!hasStickies) {
      quitApp("stickies");
      return;
    }
  }
  await showStickies(runtime);
}

// Mount-or-focus the sticky at `path`. The record must already exist —
// every creation flow writes the record first and lets syncAllStickies
// pick it up.
export async function openSticky(runtime, path, opts = {}) {
  const wantFocus = opts.focus === true;
  runtime.bindLifecycleListeners();
  const entryStat = await vfsStat(path).catch(() => null);
  if (!entryStat) return null;
  const id = entryStat.id;
  const rec = await readById(id).catch(() => entryStat);
  const initialX = Number.isFinite(rec?.x) ? rec.x : snap(PLACEMENT_BASE_X);
  const initialY = Number.isFinite(rec?.y) ? rec.y : snap(PLACEMENT_BASE_Y);
  const initialW = Number.isFinite(rec?.w) ? rec.w : DEFAULT_W;
  const initialH = Number.isFinite(rec?.h) ? rec.h : DEFAULT_H;
  const pinned = rec?.pinned !== false;

  const readOnly = signal(!isWritablePath(entryStat.path));
  const { win: winRaw, value: body } = await mountToolkitInstanceWindow(
    {
      app: "stickies",
      instanceKey: id,
      title: "sticky:" + id,
      label: pathLabel(entryStat.path),
      sticky: pinned,
      noTaskButton: pinned,
      noMaximize: true,
      noMinimize: true,
      minimized: true,
      width: initialW,
      height: initialH,
      rememberGeom: false,
      styles: [styleSheet],
      onClose: (closedWin) => runtime.confirmDelete(closedWin),
    },
    (chrome) =>
      buildStickyBody(chrome, {
        readOnly,
        onInput: () => runtime.scheduleSave(win._instance),
        onBlur: () => runtime.flushSave(win._instance),
      }),
  );
  /** @type {any} */
  const win = winRaw;

  // First mount only (cache hits skip straight through — win._instance is
  // already set from the earlier mount).
  if (!win._instance) {
    let dispX = initialX;
    if (isMobile()) {
      const m = 8;
      const dispW = Math.min(initialW, window.innerWidth - m * 2);
      dispX = Math.max(m, Math.min(window.innerWidth - dispW - m, initialX));
      win.style.width = dispW + "px";
    }
    win.style.left = dispX + "px";
    win.style.top = initialY + TITLEBAR_H + "px";
    win.style.height = initialH - TITLEBAR_H + "px";
    applyColor(win, rec?.color);
    const entry = {
      win,
      body,
      readOnly,
      saveTimer: null,
      geomObserver: null,
      activeObserver: null,
      id,
      path: entryStat.path,
      lastX: initialX,
      lastY: initialY,
      lastW: initialW,
      lastH: initialH,
    };
    win._instance = entry;
    wireStickyWindow(runtime, entry);
    body.setValue((rec && rec.body) || "");
    entry.lastSavedBody = body.getValue();
  }

  if (win.dataset.closed || win.classList.contains("minimized")) {
    showWindowGroup(win, { bringToFront: wantFocus });
  } else if (wantFocus) {
    bringToFront(win);
  }
  if (wantFocus) {
    setTimeout(() => win._instance.body.focusEnd(), 80);
  }
  runtime.ensureTrayIcon();
  return win;
}

function wireStickyWindow(runtime, entry) {
  applyWritability(entry);

  entry.win.addEventListener("contextmenu", (e) => {
    if (!isWritablePath(entry.path)) return;
    e.preventDefault();
    openStickyMenu(runtime, entry, e.clientX, e.clientY);
  });

  entry.geomObserver = new MutationObserver(() => runtime.scheduleGeomSave(entry));
  entry.geomObserver.observe(entry.win, { attributes: true, attributeFilter: ["style"] });

  let wasActive = entry.win.classList.contains("active");
  entry.activeObserver = new MutationObserver(() => {
    const isActive = entry.win.classList.contains("active");
    if (isActive === wasActive) return;
    wasActive = isActive;
    applyActiveOffset(entry, isActive);
    if (isActive) runtime.scheduleFocusSave(entry);
  });
  entry.activeObserver.observe(entry.win, { attributes: true, attributeFilter: ["class"] });

  entry.unfollow = followById(entry.id, {
    onPath: (newPath) => {
      if (!newPath.startsWith(STICKIES_DIR + "/")) return;
      entry.path = newPath;
      entry.win.setTitle(pathLabel(newPath));
      applyWritability(entry);
    },
    onChange: (fresh) => {
      if (!fresh) return;
      const incoming = fresh.body || "";
      if (incoming !== entry.body.getValue()) {
        entry.body.setValue(incoming);
        entry.lastSavedBody = incoming;
      }
      if ("color" in fresh) applyColor(entry.win, fresh.color);
      if ("pinned" in fresh) {
        const desired = fresh.pinned !== false;
        if (desired !== isPinned(entry.win)) applyPinned(entry.win, desired);
      }
    },
  });
}

function applyColor(win, color) {
  const valid = normalizeColor(color);
  if (valid) win.dataset.color = valid;
  else delete win.dataset.color;
}

async function setColor(entry, color) {
  applyColor(entry.win, color);
  try {
    await patchById(entry.id, { color });
  } catch (e) {
    console.error("[stickies] color save failed:", e);
  }
}

function isPinned(win) {
  return !!win.hasAttribute("sticky");
}

function applyPinned(win, pinned) {
  if (pinned) {
    win.setAttribute("sticky", "");
    win.setAttribute("no-task-button", "");
  } else {
    win.removeAttribute("sticky");
    win.removeAttribute("no-task-button");
  }
  bringToFront(win);
  busEmit(TOPIC_WINDOWS_CHANGED);
}

async function setPinned(entry, pinned) {
  applyPinned(entry.win, pinned);
  try {
    await patchById(entry.id, { pinned });
  } catch (e) {
    console.error("[stickies] pin save failed:", e);
  }
}

async function renameSticky(entry) {
  const current = pathLabel(entry.path);
  const body = document.createElement("div");
  body.className = "cb-rename-body";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "cb-input-flat";
  input.value = current;
  input.style.width = "100%";
  input.style.boxSizing = "border-box";
  body.appendChild(input);
  setTimeout(() => {
    input.focus();
    input.select();
  }, 0);
  const ok = await customDialog({
    title: "Rename sticky",
    body,
    okLabel: "Rename",
    cancelLabel: "Cancel",
  });
  if (!ok) return;
  const next = input.value.trim();
  if (!next || next === current) return;
  try {
    await vfsRenameById(entry.id, { name: next });
  } catch (e) {
    console.error("[stickies] rename failed:", e);
  }
}

function openStickyMenu(runtime, entry, x, y) {
  const current = entry.win.dataset.color || "yellow";
  const pinned = isPinned(entry.win);
  /** @type {any[]} */
  const items = COLORS.map((c) => ({
    label: c.label,
    icon: "sticky-swatch sticky-swatch-" + c.id,
    indicator: "radio",
    current: c.id === current,
    action: () => setColor(entry, c.id),
  }));
  items.push({ separator: true });
  items.push({
    label: "Pin to Desktop",
    indicator: "check",
    current: pinned,
    action: () => setPinned(entry, !pinned),
  });
  items.push({ separator: true });
  items.push({ label: "Rename…", action: () => renameSticky(entry) });
  items.push({ label: "Delete", action: () => runtime.confirmDelete(entry.win) });
  openMenu({ x, y, items });
}

function applyWritability(entry) {
  const writable = isWritablePath(entry.path);
  entry.readOnly.set(!writable);
}

// ── Save / geometry plumbing ────────────────────────────────────────────

export function scheduleSave(entry) {
  if (!entry) return;
  if (!isWritablePath(entry.path)) return;
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

export function flushSave(entry) {
  if (!entry?.body) return;
  if (entry.saveTimer) {
    clearTimeout(entry.saveTimer);
    entry.saveTimer = null;
  }
  if (!isWritablePath(entry.path)) return;
  const body = entry.body.getValue();
  if (body === entry.lastSavedBody) return;
  entry.lastSavedBody = body;
  patchById(entry.id, { body }).catch((e) => {
    console.error("[stickies] save failed:", e);
  });
}

export function scheduleGeomSave(entry) {
  if (isMobile()) return;
  if (!isWritablePath(entry.path)) return;
  if (entry.geomTimer) clearTimeout(entry.geomTimer);
  entry.geomTimer = setTimeout(() => flushGeomSave(entry), SAVE_DEBOUNCE_MS);
}

export function scheduleFocusSave(entry) {
  if (!isWritablePath(entry.path)) return;
  if (entry.focusTimer) clearTimeout(entry.focusTimer);
  entry.focusTimer = setTimeout(() => {
    entry.focusTimer = null;
    patchById(entry.id, { lastFocused: Date.now() }).catch((e) => {
      console.error("[stickies] focus save failed:", e);
    });
  }, SAVE_DEBOUNCE_MS);
}

function applyActiveOffset(entry, isActive) {
  const win = entry.win;
  const top = parseFloat(win.style.top);
  const h = parseFloat(win.style.height);
  if (Number.isNaN(top) || Number.isNaN(h)) return;
  const delta = isActive ? -TITLEBAR_H : TITLEBAR_H;
  win.style.top = top + delta + "px";
  win.style.height = h - delta + "px";
}

function flushGeomSave(entry) {
  if (entry.geomTimer) {
    clearTimeout(entry.geomTimer);
    entry.geomTimer = null;
  }
  if (!isWritablePath(entry.path)) return;
  const win = entry.win;
  const visualX = parseFloat(win.style.left);
  const visualY = parseFloat(win.style.top);
  const visualW = parseFloat(win.style.width) || win.offsetWidth || DEFAULT_W;
  const visualH = parseFloat(win.style.height) || win.offsetHeight || DEFAULT_H;
  if (Number.isNaN(visualX) || Number.isNaN(visualY)) return;
  const isActive = win.classList.contains("active");
  const x = visualX;
  const y = isActive ? visualY : visualY - TITLEBAR_H;
  const w = visualW;
  const h = isActive ? visualH : visualH + TITLEBAR_H;
  if (x === entry.lastX && y === entry.lastY && w === entry.lastW && h === entry.lastH) return;
  entry.lastX = x;
  entry.lastY = y;
  entry.lastW = w;
  entry.lastH = h;
  patchById(entry.id, { x, y, w, h }).catch((e) => {
    console.error("[stickies] geom save failed:", e);
  });
}

// ── X-button / delete flow ──────────────────────────────────────────────

export async function confirmDelete(win) {
  const entry = win._instance;
  if (!entry) {
    hideWindowGroup(win);
    return;
  }
  flushSave(entry);
  const body = entry.body?.getValue()?.trim() || "";
  const name = pathLabel(entry.path);
  if (isUnloved(name, body)) {
    try {
      await vfsRemove(entry.path);
    } catch (e) {
      console.error("[stickies] delete failed:", e);
    }
    return;
  }
  const ok = await confirmDialog(`Move "${name}" to the Trash?`, {
    title: "Delete Sticky",
    okLabel: "Move to Trash",
    cancelLabel: "Cancel",
  });
  if (!ok) return;
  try {
    await vfsMoveToTrash(entry.path);
  } catch (e) {
    console.error("[stickies] move-to-trash failed:", e);
  }
}

// ── Teardown / sync ──────────────────────────────────────────────────────

export function tearDownWindow(win) {
  const entry = win._instance;
  if (entry) {
    flushSave(entry);
    try {
      entry.unfollow?.();
    } catch {
      /* ignore */
    }
    try {
      entry.geomObserver?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      entry.activeObserver?.disconnect();
    } catch {
      /* ignore */
    }
    for (const key of ["saveTimer", "geomTimer", "focusTimer"]) {
      if (entry[key]) {
        clearTimeout(entry[key]);
        entry[key] = null;
      }
    }
  }
  try {
    win.remove();
  } catch {
    /* ignore */
  }
}

const DETACH_REMOVE_MS = 240;
function detachStickyWindow(win) {
  const entry = win._instance;
  if (entry?.detached) return;
  if (entry) entry.detached = true;
  hideWindowGroup(win);
  if (entry) {
    try {
      entry.unfollow?.();
    } catch {
      /* ignore */
    }
    try {
      entry.geomObserver?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      entry.activeObserver?.disconnect();
    } catch {
      /* ignore */
    }
    for (const key of ["saveTimer", "geomTimer", "focusTimer"]) {
      if (entry[key]) {
        clearTimeout(entry[key]);
        entry[key] = null;
      }
    }
  }
  setTimeout(() => {
    try {
      win.remove();
    } catch {
      /* ignore */
    }
  }, DETACH_REMOVE_MS);
}

export async function syncAllStickies(runtime, { focusPath = null } = {}) {
  runtime.bindLifecycleListeners();
  let items = [];
  try {
    items = await vfsList(STICKIES_DIR);
  } catch {
    items = [];
  }
  const files = items.filter((it) => it.type !== "folder");
  const livingIds = new Set(files.map((it) => it.id));
  for (const win of liveStickies()) {
    const id = win._instance?.id;
    if (id != null && !livingIds.has(id)) detachStickyWindow(win);
  }
  files.sort((a, b) => {
    const af = a.lastFocused || 0;
    const bf = b.lastFocused || 0;
    if (af !== bf) return af - bf;
    return (a.name || "").localeCompare(b.name || "");
  });
  for (const it of files) {
    await openSticky(runtime, it.path, { focus: it.path === focusPath }).catch((e) =>
      console.error("[stickies] open failed:", it.path, e),
    );
  }
  runtime.refreshTray();
}

// ── Tray ─────────────────────────────────────────────────────────────────

export function makeTray(createSticky, quitApp) {
  let trayRegistered = false;
  function ensureTrayIcon() {
    if (trayRegistered) {
      refreshTray();
      return;
    }
    trayRegistered = true;
    tray.add({
      id: TRAY_ID,
      label: "Stickies",
      icon: "px-sticker",
      onClick: openTrayMenu,
      onContextMenu: openTrayMenu,
    });
    refreshTray();
  }
  function refreshTray() {
    if (!trayRegistered) {
      ensureTrayIcon();
      return;
    }
    const visible = liveStickies().filter(isWinVisible);
    const label = visible.length ? `Stickies (${visible.length})` : "Stickies";
    tray.update(TRAY_ID, { label });
  }
  function openTrayMenu(e) {
    const x = e?.clientX ?? 0,
      y = e?.clientY ?? 0;
    openMenu({
      x,
      y,
      items: [
        { label: "New Sticky", action: () => createSticky() },
        { separator: true },
        { label: "Quit", action: () => quitApp("stickies") },
      ],
    });
  }
  function teardown() {
    if (trayRegistered) {
      tray.remove(TRAY_ID);
      trayRegistered = false;
    }
  }
  return { ensureTrayIcon, refreshTray, teardown };
}

// ── App instance factory (called once per create()) ────────────────────
// Builds the full runtime this app needs — pagehide flush, dir-watch
// reconciliation, tray — and returns the standard module surface
// (show/hide/isVisible/openFile/openUrl/onQuit + scripting verbs).
export function createStickiesRuntime(quitApp) {
  let pageHideBound = false;
  let unsubscribeDir = null;
  let syncTimer = null;
  const onPageHide = () => {
    for (const win of liveStickies()) flushSave(win._instance);
  };

  const trayApi = makeTray(() => createSticky(), quitApp);

  const runtime = {
    bindLifecycleListeners() {
      if (pageHideBound) return;
      pageHideBound = true;
      window.addEventListener("pagehide", onPageHide);
      if (!unsubscribeDir) {
        unsubscribeDir = vfsSubscribe(STICKIES_DIR, () => {
          if (syncTimer) return;
          syncTimer = setTimeout(() => {
            syncTimer = null;
            syncAllStickies(runtime).catch((e) => console.error("[stickies] watch sync:", e));
          }, 50);
        });
      }
    },
    confirmDelete,
    scheduleSave,
    flushSave,
    scheduleGeomSave,
    scheduleFocusSave,
    ensureTrayIcon: trayApi.ensureTrayIcon,
    refreshTray: trayApi.refreshTray,
  };

  function isVisible() {
    return liveStickies().some(isWinVisible);
  }
  function hide() {
    for (const win of liveStickies()) {
      if (isWinVisible(win)) {
        flushSave(win._instance);
        hideWindowGroup(win);
      }
    }
    trayApi.refreshTray();
  }
  function openFile(entry) {
    if (entry?.path) showStickies(runtime, entry.path);
  }
  function onQuit() {
    for (const win of liveStickies()) tearDownWindow(win);
    window.removeEventListener("pagehide", onPageHide);
    pageHideBound = false;
    if (unsubscribeDir) {
      unsubscribeDir();
      unsubscribeDir = null;
    }
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    trayApi.teardown();
  }

  async function listStickyRecords() {
    const items = await vfsList(STICKIES_DIR).catch(() => []);
    return items.filter((it) => it.type !== "folder");
  }
  async function newNote(args = {}) {
    const path = await createSticky();
    const text = typeof args.text === "string" ? args.text : "";
    if (text) {
      const st = await vfsStat(path).catch(() => null);
      if (st) await patchById(st.id, { body: text });
    }
    return path;
  }
  async function count() {
    return (await listStickyRecords()).length;
  }
  async function notes() {
    const out = [];
    for (const it of await listStickyRecords()) {
      const rec = await readById(it.id).catch(() => null);
      out.push({
        path: it.path,
        name: it.name,
        text: rec?.body || "",
        color: rec?.color || "yellow",
        pinned: rec?.pinned !== false,
      });
    }
    return out;
  }

  return {
    show: (path) => showStickies(runtime, path),
    hide,
    isVisible,
    openFile,
    openUrl: (url, parsed) => openUrlStickies(runtime, parsed, quitApp),
    onQuit,
    newNote,
    count,
    notes,
  };
}

// Routes through openApp so the app's create() factory + lifecycle record
// stays consistent with how Start menu / file-opener launches work.
export async function createSticky(extras) {
  const { openApp } = await import("../../app-registry.js");
  const path = await createStickyRecord(extras || {});
  await openApp("stickies", path);
  return path;
}
