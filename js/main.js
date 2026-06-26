// Bootstrap: imports trigger module side effects (canvas-grid attaches its
// own listeners + starts its RAF loop; component modules self-register their
// custom-element classes). Remaining setup runs here in dependency order.

// Global crash screen — registers window 'error' + 'unhandledrejection'
// handlers. Loaded first so it covers faults thrown during the rest of
// the bootstrap sequence.
import "./bsod.js";

// Mobile gate. Sets html.mobile from (pointer: coarse) on import — must
// run before any consumer reads the class. long-press.js is gated by it.
import "./mobile.js";
import "./long-press.js";

// Meta-tracker must register its window-capture key listeners BEFORE
// the keyboard broker (which can stopImmediatePropagation chord keys).
// Module-load order = listener-registration order on the same node.
import "./meta-tracker.js";
import { installCursorPaths } from "./cursor-paths.js";
import "./canvas-grid.js";
import "./keyboard.js";
import "./anim-speed.js";
import "./components/cb-window.js";
import "./components/cb-tabs.js";
import "./components/cb-table.js";
import "./components/cb-empty.js";
import "./components/cb-sidebar.js";
import "./components/cb-tree.js";
import "./components/cb-toolbar.js";
import "./components/cb-taskbar.js";
import "./components/cb-start-menu.js";
import "./components/cb-desktop.js";
import { initWindows } from "./windows.js";
import { initTaskbar } from "./taskbar/index.js";
import { initDesktop } from "./desktop/index.js";
import { initDesktopContextMenu } from "./desktop/context-menu.js";
import { initWindowShortcuts } from "./window-shortcuts.js";
import { initVirtualDesktops } from "./virtual-desktops.js";
import { initRunDialog } from "./run-dialog.js";
import { runStartupItems } from "./startup.js";
import { restoreDroplets } from "./scripting/droplets.js";
import { initScreensaver } from "./screensaver-orchestrator.js";
import { initClipboard } from "./clipboard.js";
import { consumeLinkOnBoot } from "./url-schemes.js";
import { installScriptingBridges } from "./scripting/system-events.js";
import { mountBootCurtain, runBootSession } from "./boot-session.js";
import { initNetwork } from "./network/index.js";
import { init as initVFS } from "./vfs/index.js";
import { seedSystemDefaults } from "./system-defaults.js";
import { finishBootstrap as finishTrayBootstrap } from "./taskbar/tray.js";
// Cover the screen before anything renders; the desktop builds behind it.
mountBootCurtain();
// Rewrite the custom cursor URLs to absolute so they survive subpath hosting
// (inline `cursor: var(--cursor-X)` usages otherwise resolve against the
// document base and drop the subpath). Best-effort + self-polling.
installCursorPaths();
// Register the service worker that transpiles .ts/.tsx on the fly and defeats
// GitHub Pages' fixed `Cache-Control: max-age=600`, so an ordinary reload picks
// up new deploys (otherwise only a hard-refresh did — see sw.js). Resolve the
// URL relative to this module so it lands at the site root under both `/pc/` and
// PR-preview subpaths; `updateViaCache: 'none'` keeps the SW script itself
// fresh. `type: 'module'` because sw.js statically imports the vendored sucrase
// bundle. Fire-and-forget — never block boot on it.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .register(new URL("../sw.js", import.meta.url), { type: "module", updateViaCache: "none" })
    .catch(() => {});
}
// Open the VFS first. Subsequent modules (taskbar, desktop, filer)
// all assume the VFS is open. Then seed the first-boot defaults
// (desktop icons + Quick Launch pins) — app-owned content (e.g. the
// Notes scratch welcome body) is seeded lazily by the owning app.
await initVFS();
await seedSystemDefaults();

// Taskbar must mount before eager apps so Egg can register its tray
// icon during boot.
initTaskbar();

// Network service: registers its own (always-present) tray icon so the
// dial-up status is visible from boot. Must run after initTaskbar() so
// the tray container exists.
initNetwork();

// Virtual network (vnet): if the user left it enabled in the TCP/IP control
// panel, bring it back up automatically. Gate on the persisted flag here so a
// boot that never used networking doesn't pull in the tcpip stack at all.
// (Key mirrors ENABLED_KEY in js/vnet/index.js.) Fire-and-forget.
if (localStorage.getItem("cb.vnet.enabled") === "1") {
  import("./vnet/index.js").then((vnet) => vnet.restore());
}

// Tray icons are now registered by each app the first time it boots
// (Amp on first show, Pager on first show, Egg eagerly). The
// tray icon IS the "this app is running" indicator — no pre-registering
// from the system.

// Register Wren droplets (/Home/Library/Scripts/Droplets/*.wren) as
// synthetic apps BEFORE the Startup folder runs, so a Startup alias to
// a droplet resolves like any other app.
await restoreDroplets();

// Boot-time autostart: open every entry in /Home/Library/Startup via
// the standard file-opener. Empty on a fresh install. Replaces the
// per-app `eager: true` boot hook — apps no longer self-register at
// boot; whatever the user drops in Startup gets launched.
await runStartupItems();

// Now that every startup item has had a chance to register its tray
// icon, drop the bootstrapping flag so subsequent add/remove animates.
// Doing this before the await above was racing the async launches —
// late registrations slid in.
finishTrayBootstrap();

// Auto-set window title from inner card-title text for any grid-highlight
// element that doesn't already have one. Used by the canvas-grid hover label.
document.querySelectorAll(".grid-highlight").forEach((elem) => {
  const el = /** @type {HTMLElement} */ (elem);
  if (!el.title) {
    const t = el.querySelector(".card-title");
    if (t) el.title = t.textContent;
  }
});

// Fade-in: hide content until fonts are ready, then stagger:
// watermark → windows
document.fonts.ready.then(() => {
  document.getElementById("content").classList.add("fonts-loaded");
  setTimeout(() => {
    document.querySelectorAll("cb-window.fade-in").forEach((el) => el.classList.add("visible"));
  }, 500);
});

initWindows();
initDesktop();
initDesktopContextMenu();
initWindowShortcuts();
initVirtualDesktops();
initRunDialog();
initScreensaver();
initClipboard();
installScriptingBridges();
// Desktop is fully built behind the boot curtain. Run the boot session
// (mobile warning + first-run login), then lift the curtain. Invite-link
// routing runs only after the user has logged in.
await runBootSession();
consumeLinkOnBoot();

// PR-preview desktop stamp (Windows-beta "Evaluation copy" watermark).
// Only previews carry a preview-stamp.json; gate on the subpath (plus a
// dev override) so prod never even fetches it.
if (
  location.pathname.includes("/pr-preview/") ||
  /\/pr-\d+\//.test(location.pathname) ||
  new URLSearchParams(location.search).has("previewstamp")
) {
  import("./preview-stamp.js").then((m) => m.initPreviewStamp());
}
