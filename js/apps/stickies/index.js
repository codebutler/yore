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
//
// Real pc-ui port: defineApp is singleton-only and doesn't fit a
// multi-instance widget app, so Stickies drives mountWindow directly
// per sticky note but builds each window's body declaratively via
// VStack / TextArea + Container — same shape as the Filer + Text ports.
// Per-window state lives in a Solid createMutable inside the
// openSticky() closure (NO module-level mutable state and NO bag of
// per-window state on the cb-window element beyond `_instance` for the
// dir-watcher's lookups). The renderer hooks into the per-window
// emotion instance the same way defineApp would.

import { createMutable } from "solid-js";
import { importCss, VStack, Label, TextArea } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";
import { injectGlobalCss } from "../../lib/pc-ui-dom/inject-global.js";

// pc-ui's body wrapper sheet (defineApp's default). Multi-instance apps
// can't use defineApp, but they still want the `.pcui-app-body` reset /
// flex-column behavior — same pattern Text and Filer use.
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");

// Stickies' chrome lives in LIGHT DOM (the cb-window host + cb-titlebar /
// cb-close / cb-resize children + the context-menu swatches in document.body)
// — adopt the chrome CSS globally at module-load so it matches wherever the
// elements land. The per-paper custom properties declared on the cb-window
// host inherit across the shadow boundary into the body's inline styles,
// where the textarea's background-image etc. read them via var(...).
injectGlobalCss(`
/* Frame accent — overrides the global --c-accent so cb-window's border,
   titlebar stripes, box-shadow, and bottom rule all inherit a tone that
   matches the paper. */
cb-window[app="stickies"]                       { --c-accent: 200 168   0; --sticky-paper: #fff8c4; --sticky-ink: #4a3b00; --sticky-line-color: rgb(0 0 0 / 0.1); --sticky-thumb: #c8a800; }
cb-window[app="stickies"][data-color="pink"]    { --c-accent: 215  96 144; --sticky-paper: #ffd0e0; --sticky-ink: #4a1a2a; --sticky-thumb: #d76090; }
cb-window[app="stickies"][data-color="green"]   { --c-accent: 122 176  80; --sticky-paper: #d6f3c2; --sticky-ink: #1f3a0f; --sticky-thumb: #7ab050; }
cb-window[app="stickies"][data-color="blue"]    { --c-accent:  74 143 200; --sticky-paper: #c8e6ff; --sticky-ink: #0f2a4a; --sticky-thumb: #4a8fc8; }
cb-window[app="stickies"][data-color="purple"]  { --c-accent: 140 102 200; --sticky-paper: #e4d6ff; --sticky-ink: #2a1a4a; --sticky-thumb: #8c66c8; }
cb-window[app="stickies"][data-color="gray"]    { --c-accent: 138 138 138; --sticky-paper: #e6e6e6; --sticky-ink: #2a2a2a; --sticky-thumb: #8a8a8a; }
@media (prefers-color-scheme: dark) {
  cb-window[app="stickies"]                       { --c-accent: 138 122  64; --sticky-paper: #3a3416; --sticky-ink: #f0e29a; --sticky-line-color: rgb(255 255 255 / 0.1); --sticky-thumb: #8a7a40; }
  cb-window[app="stickies"][data-color="pink"]    { --c-accent: 160  80 120; --sticky-paper: #3e1c28; --sticky-ink: #f5cad8; --sticky-thumb: #a05078; }
  cb-window[app="stickies"][data-color="green"]   { --c-accent:  90 128  64; --sticky-paper: #1f3a16; --sticky-ink: #d6f3c2; --sticky-thumb: #5a8040; }
  cb-window[app="stickies"][data-color="blue"]    { --c-accent:  74 112 152; --sticky-paper: #15314c; --sticky-ink: #c8e6ff; --sticky-thumb: #4a7098; }
  cb-window[app="stickies"][data-color="purple"]  { --c-accent: 106  80 152; --sticky-paper: #2a1c4a; --sticky-ink: #e4d6ff; --sticky-thumb: #6a5098; }
  cb-window[app="stickies"][data-color="gray"]    { --c-accent: 112 112 112; --sticky-paper: #2a2a2a; --sticky-ink: #d9d9d9; --sticky-thumb: #707070; }
}

/* Color-picker swatches in the right-click menu. Matches against menu DOM
   in document.body. Same palette as --sticky-paper above — keep in sync. */
.cb-context-menu-icon.sticky-swatch {
  background: var(--swatch);
  border: 1px solid rgb(0 0 0 / 0.25);
  -webkit-mask: none;
  mask: none;
}
.cb-context-menu-icon.sticky-swatch-yellow { --swatch: #fff8c4; }
.cb-context-menu-icon.sticky-swatch-pink   { --swatch: #ffd0e0; }
.cb-context-menu-icon.sticky-swatch-green  { --swatch: #d6f3c2; }
.cb-context-menu-icon.sticky-swatch-blue   { --swatch: #c8e6ff; }
.cb-context-menu-icon.sticky-swatch-purple { --swatch: #e4d6ff; }
.cb-context-menu-icon.sticky-swatch-gray   { --swatch: #e6e6e6; }
@media (prefers-color-scheme: dark) {
  .cb-context-menu-icon.sticky-swatch-yellow { --swatch: #3a3416; }
  .cb-context-menu-icon.sticky-swatch-pink   { --swatch: #3e1c28; }
  .cb-context-menu-icon.sticky-swatch-green  { --swatch: #1f3a16; }
  .cb-context-menu-icon.sticky-swatch-blue   { --swatch: #15314c; }
  .cb-context-menu-icon.sticky-swatch-purple { --swatch: #2a1c4a; }
  .cb-context-menu-icon.sticky-swatch-gray   { --swatch: #2a2a2a; }
}

/* Resize grabber stays out of the way until the sticky is focused. */
cb-window[app="stickies"]:not(.active) cb-resize { opacity: 0; pointer-events: none; }
cb-window[app="stickies"].active cb-resize { opacity: 1; }

/* Titlebar — punch the stripe pattern up from the system default 0.25 to
   0.5 so the sticky's accent reads as a clearly colored header strip. */
cb-window[app="stickies"].active cb-titlebar {
  background: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.5) 1px, rgb(var(--c-accent) / 0.5) 2px
  );
  border-bottom-color: rgb(var(--c-accent) / 0.75);
}
/* Title pill — solid bg (light tint of the sticky's accent) with the
   full-strength accent for text. */
cb-window[app="stickies"] .cb-title {
  background: color-mix(in srgb, rgb(var(--c-accent)) 22%, white);
  color: rgb(var(--c-accent));
}
@media (prefers-color-scheme: dark) {
  cb-window[app="stickies"] .cb-title {
    background: color-mix(in srgb, rgb(var(--c-accent)) 28%, black);
    color: color-mix(in srgb, rgb(var(--c-accent)) 60%, white);
  }
}
/* Close button — pick up the sticky's accent for border + background +
   glyph so it sits in the same color family as the titlebar. */
cb-window[app="stickies"] cb-close {
  border-color: rgb(var(--c-accent) / 0.75);
  background: color-mix(in srgb, rgb(var(--c-accent)) 18%, white);
}
cb-window[app="stickies"] cb-close::before,
cb-window[app="stickies"] cb-close::after {
  background: rgb(var(--c-accent));
}
@media (prefers-color-scheme: dark) {
  cb-window[app="stickies"] cb-close {
    background: color-mix(in srgb, rgb(var(--c-accent)) 28%, black);
  }
}

/* Sticky titlebar: same compact form Amp's subordinate cluster members
   use (14px tall, 11px font, no minimize/maximize). Shown only when
   active — the JS offset reserves the 14px above so the textarea below
   doesn't shift on screen when the titlebar appears. */
cb-window[app="stickies"]:not(.active) cb-titlebar { display: none; }
cb-window[app="stickies"] cb-titlebar {
  height: 14px;
  font-size: 11px;
  padding: 0 4px;
  justify-content: flex-start;
}
/* Keep the OS-9 "label chip" — center it absolutely so cb-close on the
   left doesn't shove it sideways. */
cb-window[app="stickies"] .cb-title {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100% - 32px);
  font-size: 11px;
  height: 12px;
  line-height: 12px;
  padding: 0 6px;
  pointer-events: none;
}
cb-window[app="stickies"] cb-close {
  width: 8px;
  height: 8px;
}
/* Stickies don't use collapse — hide the extra titlebar button. */
cb-window[app="stickies"] cb-collapse { display: none; }
`);

// Per-window shadow-internal CSS for the textarea's scrollbar pseudos.
// `:host` + `:host-context()` are shadow-only selectors so they can't live
// in injectGlobalCss above. Adopted into each sticky window via the
// manifest's `styles`.
const STICKY_SHADOW_CSS = `
:host ::-webkit-scrollbar { width: 10px; }
:host ::-webkit-scrollbar-button:vertical:start:decrement,
:host ::-webkit-scrollbar-button:vertical:end:increment {
  height: 10px;
}
:host ::-webkit-scrollbar-thumb { background: var(--sticky-thumb); }
:host ::-webkit-scrollbar-thumb:hover {
  background: var(--sticky-thumb);
  filter: brightness(0.9);
}
:host-context(cb-window[app="stickies"]:not(.active)) ::-webkit-scrollbar-track,
:host-context(cb-window[app="stickies"]:not(.active)) ::-webkit-scrollbar-corner {
  background: transparent;
  border-color: transparent;
}
:host-context(cb-window[app="stickies"]:not(.active)) ::-webkit-scrollbar-thumb {
  background: transparent;
}
:host-context(cb-window[app="stickies"]:not(.active)) ::-webkit-scrollbar-button:vertical {
  background-color: transparent;
  background-image: none;
  border-color: transparent;
}
`;
let _stickyScrollbarSheet = null;
function stickyScrollbarSheet() {
  if (_stickyScrollbarSheet) return _stickyScrollbarSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(STICKY_SHADOW_CSS);
  } catch {
    sheet.replace(STICKY_SHADOW_CSS).catch(() => {});
  }
  _stickyScrollbarSheet = sheet;
  return _stickyScrollbarSheet;
}

import {
  stat as vfsStat,
  list as vfsList,
  readById,
  write as vfsWrite,
  patchById,
  move as vfsMove,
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
import { mountWindow, getAllInstanceWindows } from "../../app-mount.js";
import * as tray from "../../taskbar/tray.js";
import { openMenu } from "../../menu.js";
import { openApp, quitApp } from "../../app-registry.js";
import { confirmDialog, customDialog } from "../../dialog.js";
import { CELL } from "../../state.js";

const STICKIES_DIR = "/Home/Library/Stickies";
const STICKIES_DIR_ICON = appFolderIcon("px-sticker");
const LEGACY_DIR = "/Home/Documents/Notes";
const TRAY_ID = "stickies";
const SAVE_DEBOUNCE_MS = 400;
const DEFAULT_W = 220;
const DEFAULT_H = 180;
const PLACEMENT_BASE_X = 80;
const PLACEMENT_BASE_Y = 80;
const PLACEMENT_STEP = 30;
// Height of the top "titlebar zone" (× button + drag region) that
// only shows while the sticky is active. The window grows upward by
// this amount on activation so the bottom edge and the textarea
// contents stay pinned to their current screen position.
const TITLEBAR_H = 14;

function snap(v) {
  return Math.round(v / CELL) * CELL;
}

// Sticky paper palette. Keys are stable record values; the CSS reads
// them via `data-color`. `yellow` is the default — applied implicitly
// when no color is set so existing records keep their look.
const COLORS = [
  { id: "yellow", label: "Yellow" },
  { id: "pink", label: "Pink" },
  { id: "green", label: "Green" },
  { id: "blue", label: "Blue" },
  { id: "purple", label: "Purple" },
  { id: "gray", label: "Gray" },
];

function pathLabel(path) {
  if (!path) return "Sticky";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Sticky";
}

function liveStickies() {
  return getAllInstanceWindows("stickies");
}
function isWinVisible(win) {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

// ── Migration ────────────────────────────────────────────────────────
// Runs once when this module loads (i.e. on first launch of Stickies,
// whatever the trigger — startup folder, Start menu, file open). Moves
// every record under /Home/Documents/Notes/ to /Home/Library/Stickies/
// and updates the creator. Best-effort: per-record failures are logged
// but don't stop the rest.
async function migrateLegacyNotes() {
  const legacy = await vfsStat(LEGACY_DIR).catch(() => null);
  if (!legacy || legacy.type !== "folder") return;
  const children = await vfsList(LEGACY_DIR).catch(() => []);
  if (!children.length) {
    try {
      await vfsRemove(LEGACY_DIR);
    } catch {
      /* may not be writable */
    }
    return;
  }
  try {
    await vfsMkdir(STICKIES_DIR, { icon: STICKIES_DIR_ICON });
  } catch (err) {
    if (err?.code !== "EEXIST" && err?.code !== "EISDIR") {
      console.warn("[stickies] mkdir failed:", err);
    }
  }
  for (const child of children) {
    // Migrate every non-folder child. The old Notes app saved with
    // `writeById(id, { body })` which stripped `type` off the record,
    // so some legitimate notes no longer report `type: 'note'` — a
    // type filter here would silently leave them stranded.
    if (child.type === "folder") continue;
    const dst = STICKIES_DIR + "/" + child.name;
    try {
      await vfsMove(child.path, dst);
      await patchById(child.id, { type: "note", creator: "stickies" });
    } catch (e) {
      console.warn("[stickies] migrate failed for", child.path, e);
    }
  }
  try {
    const remaining = await vfsList(LEGACY_DIR);
    if (!remaining.length) await vfsRemove(LEGACY_DIR);
  } catch {
    /* leave non-empty legacy folder alone */
  }
}

// Pick a fresh name for a new sticky inside STICKIES_DIR.
async function nextStickyName() {
  let items = [];
  try {
    items = await vfsList(STICKIES_DIR);
  } catch {
    /* folder not there yet */
  }
  const names = new Set(items.map((i) => i.name));
  let n = 1;
  while (names.has("Sticky " + n)) n++;
  return "Sticky " + n;
}

// Pick a cascade placement that doesn't directly overlap any open
// sticky. Falls back to the cascade base if nothing else fits.
function pickPlacement() {
  const taken = new Set();
  for (const w of liveStickies()) {
    const l = parseFloat(w.style.left),
      t = parseFloat(w.style.top);
    if (!Number.isNaN(l) && !Number.isNaN(t)) taken.add(l + "," + t);
  }
  for (let i = 0; i < 12; i++) {
    const x = snap(PLACEMENT_BASE_X + i * PLACEMENT_STEP);
    const y = snap(PLACEMENT_BASE_Y + i * PLACEMENT_STEP);
    if (!taken.has(x + "," + y)) return { x, y };
  }
  return { x: snap(PLACEMENT_BASE_X), y: snap(PLACEMENT_BASE_Y) };
}

// Run the legacy /Documents/Notes migration once when the module
// loads. Top-level await delays first launch by however long it takes
// — typically a single stat() that returns null. Idempotent: future
// imports (after a quit/relaunch cycle re-uses the cached module so
// this only runs once per page load).
await migrateLegacyNotes().catch((e) => console.error("[stickies] migration error:", e));

// Custom create() override used by the registry's `creates:` entry.
// Lands the new record in /Home/Documents/Stickies/ regardless of
// where the menu was invoked, then opens the sticky immediately via
// the standard openApp lifecycle. `extras.x` / `extras.y` (from the
// desktop right-click cursor) seed the initial position so the
// sticky appears under the cursor. The desktop menu pre-flips x to
// a right-edge offset (desktop icons use style.right); stickies use
// style.left, so flip it back here.
export async function createSticky(_parentPath, extras = {}) {
  try {
    await vfsMkdir(STICKIES_DIR, { icon: STICKIES_DIR_ICON });
  } catch (err) {
    if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw err;
  }
  const name = await nextStickyName();
  const placement =
    extras && Number.isFinite(extras.x) && Number.isFinite(extras.y)
      ? { x: snap(window.innerWidth - extras.x), y: snap(extras.y) }
      : pickPlacement();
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
  // Route through openApp so the app's create() factory + lifecycle
  // record stays consistent with how Start menu / file-opener launches
  // work (one shared instance per process).
  await openApp("stickies", path);
  return path;
}

export function create() {
  return buildInstance();
}

function buildInstance() {
  let pageHideBound = false;
  let trayRegistered = false;
  let unsubscribeDir = null;
  let syncTimer = null;
  const onPageHide = () => {
    for (const win of liveStickies()) flushSave(win._instance);
  };

  function isVisible() {
    return liveStickies().some(isWinVisible);
  }

  function bindLifecycleListeners() {
    if (pageHideBound) return;
    pageHideBound = true;
    window.addEventListener("pagehide", onPageHide);
    bindDirWatch();
  }

  // Live-monitor STICKIES_DIR. Every mutation (write, move, remove)
  // schedules a debounced syncAllStickies, which reconciles the open
  // windows against the current dir listing — opens new ones, closes
  // any whose record left. The 50ms debounce coalesces the storm of
  // body-save events that fire while the user is typing.
  function bindDirWatch() {
    if (unsubscribeDir) return;
    unsubscribeDir = vfsSubscribe(STICKIES_DIR, () => {
      if (syncTimer) return;
      syncTimer = setTimeout(() => {
        syncTimer = null;
        syncAllStickies().catch((e) => console.error("[stickies] watch sync:", e));
      }, 50);
    });
  }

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
    // Tray icon stays put for the lifetime of the app — even with zero
    // stickies — so the registry's isAlive check keeps seeing
    // rec.tray.size > 0 and doesn't auto-quit the process when the
    // user deletes their last sticky. The icon only goes away on
    // explicit quit() (via Internals → Quit, or the tray menu).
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
    /** @type {any[]} */
    const items = [
      { label: "New Sticky", action: () => createSticky() },
      { separator: true },
      { label: "Quit", action: () => quitApp("stickies") },
    ];
    openMenu({ x, y, items });
  }

  // Public launch entry. With no `path`, opens any existing stickies;
  // creates a fresh one only when the dir is empty — launching a "blank
  // canvas" sticky for first-time users without spawning a new sticky
  // every time the user clicks the app icon.
  // Public launch entry. With no `path`, opens any existing stickies;
  // creates a fresh one only when the dir is empty so a Start-menu /
  // dock launch on a brand-new install gets a blank canvas instead of
  // a silent no-op. Boot-time launches go through openUrl (not show)
  // and short-circuit before reaching this auto-create path.
  async function show(path) {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const existing = await vfsList(STICKIES_DIR).catch(() => []);
      const hasStickies = existing.some((it) => it.type !== "folder");
      if (!hasStickies) {
        try {
          await vfsMkdir(STICKIES_DIR, { icon: STICKIES_DIR_ICON });
        } catch (err) {
          if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw err;
        }
        const name = await nextStickyName();
        target = STICKIES_DIR + "/" + name;
        const placement = pickPlacement();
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
    await syncAllStickies({ focusPath: target });
  }

  // URL-scheme entry. Implicitly bound to `stickies:` via the registry
  // — every app id auto-claims its own scheme (see js/url-schemes.js).
  // The Startup folder's `stickies:startup` shortcut hits this on
  // boot. With no stickies to display we self-quit so the app doesn't
  // sit idle in the process list (loadAppModule already built the
  // instance by the time we run; quitApp does the teardown).
  async function openUrl(_url, parsed) {
    if (parsed?.rest === "startup") {
      const items = await vfsList(STICKIES_DIR).catch(() => []);
      const hasStickies = items.some((it) => it.type !== "folder");
      if (!hasStickies) {
        quitApp("stickies");
        return;
      }
    }
    await show();
  }

  // Mount-or-focus the sticky at `path`. The record must already exist —
  // every creation flow (show() / createSticky) writes the record first
  // and lets syncAllStickies pick it up. A missing file at stat time
  // means it was just deleted (e.g. the user clicked × while an earlier
  // syncAllStickies was mid-flight from a geom save); skip silently
  // instead of resurrecting it via vfsWrite.
  //
  // `opts.focus` auto-focuses the textarea AND brings the window to the
  // top of the z-stack. Passed only for the user's intended target so
  // siblings opened in the same syncAllStickies pass don't race to
  // steal focus from whatever the user clicked into.
  async function openSticky(path, opts = {}) {
    const wantFocus = opts.focus === true;
    bindLifecycleListeners();
    const entryStat = await vfsStat(path).catch(() => null);
    if (!entryStat) return;
    const id = entryStat.id;
    const rec = await readById(id).catch(() => entryStat);
    const initialX = Number.isFinite(rec?.x) ? rec.x : snap(PLACEMENT_BASE_X);
    const initialY = Number.isFinite(rec?.y) ? rec.y : snap(PLACEMENT_BASE_Y);
    const initialW = Number.isFinite(rec?.w) ? rec.w : DEFAULT_W;
    const initialH = Number.isFinite(rec?.h) ? rec.h : DEFAULT_H;
    // "Pin to Desktop" toggle. Pinned = desktop-widget mode (sticky
    // z-band, no taskbar button) — the canonical Stickies behavior and
    // the default for every new sticky. Unpinned promotes the window
    // into the regular app z-band so it sits above other windows and
    // gets a taskbar entry.
    const pinned = rec?.pinned !== false;
    const win = await mountWindow({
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
      // Stickies persists geom into the VFS record (so it round-trips
      // across peers / reloads via the file itself, not localStorage).
      rememberGeom: false,
      isolated: true,
      // pc-ui base body sheet first, then our shadow-only scrollbar sheet
      // (chrome rules go through injectGlobalCss at module load above).
      styles: [appBodySheet, stickyScrollbarSheet()],
      onClose: (closedWin) => confirmDelete(closedWin),
      body: () => {
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        // Persisted geometry is the ACTIVE size + position. Newly
        // mounted windows start inactive, so apply the titlebar
        // offset immediately: top moves down by TITLEBAR_H and height
        // shrinks by the same amount. Bottom edge stays at y + h.
        mountedWin.style.left = initialX + "px";
        mountedWin.style.top = initialY + TITLEBAR_H + "px";
        mountedWin.style.height = initialH - TITLEBAR_H + "px";
        applyColor(mountedWin, rec?.color);

        // Per-window reactive state. The body component reads these
        // for the banner visibility + textarea readOnly flag; the
        // initial body text is seeded once via the area ref (a Solid
        // reactive value() on TextArea would force a setValue on
        // every keystroke, which fights the user's caret position).
        const state = createMutable({
          readOnly: !isWritablePath(entryStat.path),
        });

        const entry = {
          win: mountedWin,
          root,
          state,
          /** @type {HTMLTextAreaElement|null} */
          area: null,
          saveTimer: null,
          geomTimer: null,
          focusTimer: null,
          geomObserver: null,
          activeObserver: null,
          /** @type {(() => void) | null} */
          unfollow: null,
          /** @type {(() => void) | null} */
          disposeRoot: null,
          id,
          path: entryStat.path,
          lastSavedBody: "",
          // Last persisted geometry — used by the observer to debounce.
          // Seeded with the persisted (active-pose) values; the visual
          // style.top/height differ by ±TITLEBAR_H when inactive, and
          // flushGeomSave normalizes back to persisted-space before
          // comparing, so these don't carry the offset.
          lastX: initialX,
          lastY: initialY,
          lastW: initialW,
          lastH: initialH,
          detached: false,
        };
        mountedWin._instance = entry;

        // Render the declarative body. activeWin/activeCss are the
        // standard pc-ui handoff used by widget implementations.
        const container = root.querySelector(".pcui-app-body");
        const prevWin = activeWin.current;
        const prevCss = activeCss.current;
        activeWin.current = /** @type {any} */ (mountedWin);
        activeCss.current = makeEmotionInstance(/** @type {any} */ (mountedWin).$root);
        try {
          entry.disposeRoot = render(() => StickyBody(entry), container);
        } finally {
          activeWin.current = prevWin;
          activeCss.current = prevCss;
        }

        entry.ready = wireStickyWindow(entry);
      },
    });
    await win._instance.ready;
    // Skip the show-fade for already-visible cache hits — re-adding
    // .visible re-triggers the opacity transition and reads as a flash
    // on every dir-watcher pass.
    if (win.dataset.closed || win.classList.contains("minimized")) {
      showWindowGroup(win, { bringToFront: wantFocus });
    } else if (wantFocus) {
      bringToFront(win);
    }
    if (wantFocus) {
      setTimeout(() => {
        const area = win._instance.area;
        if (!area) return;
        area.focus();
        area.setSelectionRange(area.value.length, area.value.length);
      }, 80);
    }
    ensureTrayIcon();
    return win;
  }

  // X-button handler — Stickies treats "close" as "delete the sticky"
  // (with confirmation). On OK we drop the VFS record; followById's
  // onGone callback then hides the window and cleans up. On Cancel we
  // do nothing — the window stays exactly as it was.
  async function confirmDelete(win) {
    const entry = win._instance;
    if (!entry) {
      hideWindowGroup(win);
      return;
    }
    flushSave(entry);
    // An "unloved" sticky — empty body AND still carrying the default
    // `Sticky N` name — hard-deletes without prompting (nothing the
    // user would notice losing). Anything the user touched (typed
    // body OR custom name) prompts and routes through Trash so it's
    // recoverable. The default-name regex matches what nextStickyName
    // produces, so a manual rename to e.g. "Sticky 5" is a false-
    // negative; tolerable, but worth flagging if it ever bites.
    const body = entry.area?.value?.trim() || "";
    const name = pathLabel(entry.path);
    const unloved = !body && /^Sticky \d+$/.test(name);
    if (unloved) {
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

  // Cooperative quit (Internals → Quit). Tear down each sticky window
  // entirely so the registry's isAlive check returns false. Without this,
  // the cb-windows stay attached after a quit and the process record
  // sticks around (only Kill ever removes the app from the process list).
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
    if (trayRegistered) {
      tray.remove(TRAY_ID);
      trayRegistered = false;
    }
  }

  function tearDownWindow(win) {
    const entry = win._instance;
    if (entry) {
      flushSave(entry);
      try {
        entry.unfollow?.();
      } catch {}
      try {
        entry.geomObserver?.disconnect();
      } catch {}
      try {
        entry.activeObserver?.disconnect();
      } catch {}
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      if (entry.geomTimer) {
        clearTimeout(entry.geomTimer);
        entry.geomTimer = null;
      }
      if (entry.focusTimer) {
        clearTimeout(entry.focusTimer);
        entry.focusTimer = null;
      }
      // Dispose the Solid root so reactive bindings / effects are GC'd
      // along with the cb-window.
      try {
        entry.disposeRoot?.();
      } catch {}
      entry.disposeRoot = null;
    }
    try {
      win.remove();
    } catch {}
  }

  // Reconcile the open windows with the contents of STICKIES_DIR:
  // open windows for any files that don't yet have one, and close
  // windows whose backing record has left the dir (deleted, moved to
  // Trash, dragged out via Filer). Called by show() after its primary
  // action AND on every dir-watcher tick — both produce the same
  // outcome, so deletes-by-X-button and external moves take the same
  // path. Idempotent: untouched files no-op via the instance-key cache.
  async function syncAllStickies({ focusPath = null } = {}) {
    bindLifecycleListeners();
    let items = [];
    try {
      items = await vfsList(STICKIES_DIR);
    } catch {
      items = []; /* folder may not exist yet */
    }
    const files = items.filter((it) => it.type !== "folder");
    const livingIds = new Set(files.map((it) => it.id));
    // Close windows whose record is no longer in the dir.
    for (const win of liveStickies()) {
      const id = win._instance?.id;
      if (id != null && !livingIds.has(id)) detachStickyWindow(win);
    }
    // Mount in lastFocused-ascending order so the most-recently-focused
    // sticky ends up last and gets the highest z (cb-window's
    // connectedCallback pulls a fresh value from nextStickyZ on each
    // mount). Stickies the user hasn't touched yet sort by name as a
    // stable fallback. Sequential awaits keep the order deterministic;
    // cache hits return synchronously so this is no slower than the
    // old Promise.all once everything is mounted.
    files.sort((a, b) => {
      const af = a.lastFocused || 0;
      const bf = b.lastFocused || 0;
      if (af !== bf) return af - bf;
      return (a.name || "").localeCompare(b.name || "");
    });
    for (const it of files) {
      await openSticky(it.path, { focus: it.path === focusPath }).catch((e) =>
        console.error("[stickies] open failed:", it.path, e),
      );
    }
    refreshTray();
  }

  // Hide + clean up a sticky window whose backing file has left
  // STICKIES_DIR. Shared between syncAllStickies (the dir-watcher's
  // path) and the per-sticky followById onGone fallback.
  //
  // Removes the cb-window from the DOM after the hide animation. If
  // we only hide, getAllInstanceWindows keeps returning it (the
  // instance cache filters by isConnected), so every subsequent
  // dir-watcher tick re-runs detachStickyWindow → hideWindowGroup →
  // focusPrevious on the same orphan and steals focus for an
  // arbitrary sticky. That manifested as "click a sticky, click the
  // desktop, focus jumps back" — the textarea blur fires a body save,
  // the save mutates the dir, the watcher finds the orphan, and the
  // orphan's hideWindowGroup re-activates whatever was previously on
  // top. `detached` guards against the double-detach during the fade
  // window itself.
  const DETACH_REMOVE_MS = 240;
  function detachStickyWindow(win) {
    const entry = win._instance;
    if (entry?.detached) return;
    if (entry) entry.detached = true;
    hideWindowGroup(win);
    if (entry) {
      try {
        entry.unfollow?.();
      } catch {}
      try {
        entry.geomObserver?.disconnect();
      } catch {}
      try {
        entry.activeObserver?.disconnect();
      } catch {}
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      if (entry.geomTimer) {
        clearTimeout(entry.geomTimer);
        entry.geomTimer = null;
      }
      if (entry.focusTimer) {
        clearTimeout(entry.focusTimer);
        entry.focusTimer = null;
      }
      try {
        entry.disposeRoot?.();
      } catch {}
      entry.disposeRoot = null;
    }
    setTimeout(() => {
      try {
        win.remove();
      } catch {}
    }, DETACH_REMOVE_MS);
  }

  async function wireStickyWindow(entry) {
    applyWritability(entry);
    await loadInto(entry);

    // Right-click anywhere on the sticky for the paper-color palette
    // and a Delete option. Suppresses the browser-native context menu so
    // we stay on-theme even when the user right-clicks the textarea.
    entry.win.addEventListener("contextmenu", (e) => {
      if (!isWritablePath(entry.path)) return;
      e.preventDefault();
      openStickyMenu(entry, e.clientX, e.clientY);
    });

    // Persist geometry. cb-window writes style.left/top on drag pointerup
    // and style.width/height on resize pointermove (final value on
    // pointerup too). MutationObserver on the style attribute catches
    // both with the same debounce as the body save.
    entry.geomObserver = new MutationObserver(() => scheduleGeomSave(entry));
    entry.geomObserver.observe(entry.win, { attributes: true, attributeFilter: ["style"] });

    // Toggle the visual titlebar offset when the window's active state
    // flips. Persisted top/height are the active values; inactive
    // shows top + TITLEBAR_H, height - TITLEBAR_H, so the bottom edge
    // and the textarea contents stay pinned in screen space while the
    // 14px chrome strip animates in/out at the top.
    let wasActive = entry.win.classList.contains("active");
    entry.activeObserver = new MutationObserver(() => {
      const isActive = entry.win.classList.contains("active");
      if (isActive === wasActive) return;
      wasActive = isActive;
      applyActiveOffset(entry, isActive);
      // Persist focus order — syncAllStickies sorts by lastFocused on
      // boot so the user's z-stack survives reload. Save on activate
      // only; deactivate is implicit (some other sticky activated and
      // wrote its own newer timestamp).
      if (isActive) scheduleFocusSave(entry);
    });
    entry.activeObserver.observe(entry.win, { attributes: true, attributeFilter: ["class"] });

    // Per-sticky subscription is just for live in-place changes —
    // rename within the dir (label) and external body/color edits.
    // The dir watcher (in syncAllStickies) owns open/close decisions,
    // including moves to Trash, deletes, and restores.
    entry.unfollow = followById(
      entry.id,
      /** @type {any} */ ({
        onPath: (newPath) => {
          if (!newPath.startsWith(STICKIES_DIR + "/")) return;
          entry.path = newPath;
          entry.win.setTitle(pathLabel(newPath));
          applyWritability(entry);
        },
        onChange: (fresh) => {
          if (!fresh || !entry.area) return;
          if (entry.root.activeElement === entry.area) return;
          const incoming = fresh.body || "";
          if (incoming !== entry.area.value) entry.area.value = incoming;
          if ("color" in fresh) applyColor(entry.win, fresh.color);
          if ("pinned" in fresh) {
            const desired = fresh.pinned !== false;
            if (desired !== isPinned(entry.win)) applyPinned(entry.win, desired);
          }
        },
      }),
    );
  }

  function applyColor(win, color) {
    const valid = COLORS.find((c) => c.id === color);
    if (valid && valid.id !== "yellow") win.dataset.color = valid.id;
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

  // Default is pinned. The record only stores an explicit `false`; a
  // missing field means "still pinned" so old stickies keep working.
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
    // Re-bump z under the new band (bringToFront branches on the
    // sticky attribute) and tell the taskbar to re-derive its strip
    // — task-buttons.js only auto-rebuilds on the standard topics.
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

  // Rename via a small text-input dialog. renameById changes only the
  // record's name (id stays put), so the per-sticky followById onPath
  // handler picks it up and refreshes the titlebar without re-mounting.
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

  function openStickyMenu(entry, x, y) {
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
    items.push({ label: "Delete", action: () => confirmDelete(entry.win) });
    openMenu({ x, y, items });
  }

  function applyWritability(entry) {
    const writable = isWritablePath(entry.path);
    entry.state.readOnly = !writable;
    if (entry.area) entry.area.readOnly = !writable;
  }

  async function loadInto(entry) {
    try {
      const rec = await readById(entry.id);
      const body = rec?.body || "";
      if (entry.area) entry.area.value = body;
      entry.lastSavedBody = body;
    } catch (e) {
      console.error("[stickies] load failed:", e);
      if (entry.area) entry.area.value = "";
      entry.lastSavedBody = "";
    }
  }

  function scheduleSave(entry) {
    if (!isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  // Skip writes when the body hasn't changed since the last load/save.
  // blur fires flushSave on every focus loss (including clicking the
  // desktop on an untouched sticky); without this no-op check, that
  // would mutate the dir and run a full syncAllStickies tick for
  // nothing.
  function flushSave(entry) {
    if (!entry?.area) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!isWritablePath(entry.path)) return;
    const body = entry.area.value;
    if (body === entry.lastSavedBody) return;
    entry.lastSavedBody = body;
    patchById(entry.id, { body }).catch((e) => {
      console.error("[stickies] save failed:", e);
    });
  }

  function scheduleGeomSave(entry) {
    if (!isWritablePath(entry.path)) return;
    if (entry.geomTimer) clearTimeout(entry.geomTimer);
    entry.geomTimer = setTimeout(() => flushGeomSave(entry), SAVE_DEBOUNCE_MS);
  }

  // Debounced lastFocused write — only the FINAL focus in a rapid
  // tab-through sticks (every intermediate activation gets cancelled),
  // which keeps a quick alt-tab pass from churning the dir.
  function scheduleFocusSave(entry) {
    if (!isWritablePath(entry.path)) return;
    if (entry.focusTimer) clearTimeout(entry.focusTimer);
    entry.focusTimer = setTimeout(() => {
      entry.focusTimer = null;
      patchById(entry.id, { lastFocused: Date.now() }).catch((e) => {
        console.error("[stickies] focus save failed:", e);
      });
    }, SAVE_DEBOUNCE_MS);
  }

  // Slide top/height when the sticky's active state flips. Persisted
  // geometry is the ACTIVE size + position; inactive visual is
  // (top + TITLEBAR_H, height - TITLEBAR_H) so the bottom edge stays
  // put. last* tracks persisted-space values and isn't touched here —
  // flushGeomSave normalizes the visual style back into persisted
  // space before diffing, so this offset doesn't trigger spurious
  // saves or stomp a pending pre-deactivation drag.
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
    // Normalize visual → persisted (active-pose) space. Without this
    // a save scheduled mid-drag but firing post-deactivation would
    // persist the inactive offset as the new "active" pose.
    const isActive = win.classList.contains("active");
    const x = visualX;
    const y = isActive ? visualY : visualY - TITLEBAR_H;
    const w = visualW;
    const h = isActive ? visualH : visualH + TITLEBAR_H;
    // Skip the write if nothing changed past the saved values — the
    // observer fires for unrelated style mutations (active toggle
    // offset, transitions toggling, .visible class fade, etc.) and
    // we don't want to churn writeById for a no-op.
    if (x === entry.lastX && y === entry.lastY && w === entry.lastW && h === entry.lastH) return;
    entry.lastX = x;
    entry.lastY = y;
    entry.lastW = w;
    entry.lastH = h;
    patchById(entry.id, { x, y, w, h }).catch((e) => {
      console.error("[stickies] geom save failed:", e);
    });
  }

  // ── Declarative body (pc-ui widgets) ─────────────────────────────
  // Just two siblings: a banner that flips visibility off the reactive
  // readOnly flag, and the textarea. The textarea is owned by the
  // TextArea widget; we capture its DOM node via the ref so the
  // imperative save / load helpers can read/write `.value` without
  // pushing a reactive value-prop that would fight the user's caret.
  function StickyBody(entry) {
    const state = entry.state;
    return VStack(
      {
        // Was `.sticky-body` — fills the shadow root, paper-toned bg.
        style: {
          width: "100%",
          height: "100%",
          boxSizing: "border-box",
          flexDirection: "column",
          position: "relative",
          backgroundColor: "var(--sticky-paper)",
          color: "var(--sticky-ink)",
        },
      },
      Label({
        // Was `.sticky-banner` — thin slate row at the top with a dim
        // gray-on-paper fill that reads on every paper color.
        style: {
          flex: "0 0 auto",
          padding: "4px 10px",
          backgroundColor: "rgb(0 0 0 / 0.08)",
          borderBottom: "1px solid rgb(0 0 0 / 0.2)",
          color: "inherit",
          fontFamily: '"VT323", monospace',
          fontSize: 13,
          lineHeight: 1.2,
        },
        hidden: () => !state.readOnly,
        text: "Read only",
      }),
      TextArea({
        // Was `.sticky-area` — ruled-paper textarea with paper-color bg.
        // The `repeating-linear-gradient` is the faint horizontal rule
        // lines; the line color flips with the theme via --sticky-line-color
        // (declared on the cb-window host above, inherited across the shadow).
        // Custom properties --sticky-pad-y / --sticky-line-height keep the
        // background-position aligned with the first text row.
        style: {
          "--sticky-pad-y": "8px",
          "--sticky-line-height": "1.5em",
          flex: "1 1 auto",
          width: "100%",
          border: 0,
          outline: 0,
          resize: "none",
          boxSizing: "border-box",
          padding: "var(--sticky-pad-y) 12px",
          fontFamily: "'Comic Neue', cursive",
          fontSize: 16,
          lineHeight: "var(--sticky-line-height)",
          backgroundColor: "inherit",
          color: "inherit",
          cursor: "var(--cursor-text)",
          backgroundImage: `repeating-linear-gradient(
            to bottom,
            transparent 0,
            transparent calc(var(--sticky-line-height) - 1px),
            var(--sticky-line-color) calc(var(--sticky-line-height) - 1px),
            var(--sticky-line-color) var(--sticky-line-height)
          )`,
          backgroundPosition: "0 var(--sticky-pad-y)",
          backgroundRepeat: "repeat",
          backgroundAttachment: "local",
          "&:focus": { outline: 0 },
          "&::selection": { background: "rgb(0 0 0 / 0.2)" },
          "@media (prefers-color-scheme: dark)": {
            "&::selection": { background: "rgb(255 255 255 / 0.2)" },
          },
        },
        spellcheck: false,
        ref: (el) => {
          entry.area = el;
          // Initial value comes from loadInto (the body is fetched
          // asynchronously after wireStickyWindow runs); the ref fires
          // synchronously before that, so the area starts empty until
          // loadInto resolves. The dir-watcher's onChange handler keeps
          // it in sync with external edits when the area is not focused.
          el.readOnly = state.readOnly;
        },
        onInput: () => scheduleSave(entry),
        onChange: () => flushSave(entry),
      }),
    );
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}
