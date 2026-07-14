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
import { installDocumentBaseSheets } from "./base-sheet.js";
import "./canvas-grid.js";
import "./keyboard.js";
import "./anim-speed.js";
import "./components/cb-window.js";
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
import { mountBootCurtain, runBootSession, revealDesktop } from "./boot-session.js";
import { initNetwork } from "./network/index.js";
import { init as initVFS } from "./vfs/index.js";
import { WINDOW_SEL } from "./window-manager/window-el.js";
import { seedSystemDefaults } from "./system-defaults.js";
import { finishBootstrap as finishTrayBootstrap } from "./taskbar/tray.js";
// Install base.css + icons.css into the document FIRST, before anything
// else runs — synchronous <style> insertion positioned BEFORE the main.css
// <link>, so the cascade order matches the old @import chain exactly and
// nothing JS-built can paint without them. See js/base-sheet.js.
installDocumentBaseSheets();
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
// bundle.
//
// Registration itself is fire-and-forget — it must not block the boot
// curtain itself (mountBootCurtain() above already ran, synchronously, and
// imports no .ts). But `swControlled` IS awaited below, right before
// runBootSession() — since Phase 3c's mountWindow cutover (js/app-mount.js
// now dynamically imports `sdk/gui/window-surface.ts` inside `doMountWindow`)
// EVERY mounted window, including the boot session's own Log On panel, needs
// a .ts import, not just post-login apps. Without this wait, the Log On
// panel's first mountWindow call can reach the .ts import before the newly-
// registered SW has activated + claimed this page (skipWaiting + clients.claim()
// in sw.js are async), so the import goes straight to the network — GitHub
// Pages serves `.ts` files with a `video/mp2t` (MPEG transport stream)
// Content-Type, and the browser's strict module-script MIME check rejects it
// ("Failed to fetch dynamically imported module"). Waiting for
// `controllerchange` (or an already-set `controller`) guarantees the page is
// SW-controlled before that first import. The boot curtain (already up)
// covers the resulting brief wait, so the user sees no flash of unstyled
// content — just a slightly later Log On panel appearance on a cold SW
// registration.
let swControlled = Promise.resolve();
if ("serviceWorker" in navigator) {
  swControlled = navigator.serviceWorker
    .register(new URL("../sw.js", import.meta.url), { type: "module", updateViaCache: "none" })
    .then(() => {
      // Wait for OUR transpiler (sw.js) to control the page — NOT merely "some
      // SW". On GitHub Pages coi-serviceworker (the COOP/COEP isolation SW,
      // registered first in index.html) reloads the page to take control BEFORE
      // this runs, so `controller` is already set to IT, not sw.js. Resolving on
      // any controller (the old bug) let startSession() import a .ts before sw.js
      // had claimed the page; coi-serviceworker passes .ts through unchanged, so
      // gh-pages serves it as `video/mp2t` and the module load fails. (On the
      // dev-server there's no coi-serviceworker — real COOP/COEP headers — so
      // sw.js is the only, and correct, controller; this never reproduces there.)
      const ours = () => navigator.serviceWorker.controller?.scriptURL.endsWith("/sw.js");
      if (ours()) return;
      return new Promise((resolve) => {
        const onChange = () => {
          if (!ours()) return;
          navigator.serviceWorker.removeEventListener("controllerchange", onChange);
          resolve();
        };
        navigator.serviceWorker.addEventListener("controllerchange", onChange);
        // Never hang the boot if sw.js can't claim the page: proceed after a short
        // grace period (degrades to the old behaviour — a .ts import may fail —
        // rather than a stuck boot).
        setTimeout(resolve, 3000);
      });
    })
    .catch(() => {});
}
// Open the VFS first — the login panel and every subsequent module assume the
// VFS is open. Opening IndexedDB is firmware, not "the running system": no
// taskbar, desktop, network, or apps come up here. Everything the user sees as
// the live system is brought up in startSession(), AFTER login.
await initVFS();

// Bring the whole system up behind the boot curtain. Called only AFTER the
// user has logged in, so first boot / post-logout genuinely starts with
// nothing running — not a desktop hidden under a modal. Runs once per page
// load (a Log Off is a full reload, so this re-runs fresh on the next boot).
async function startSession() {
  // Seed the first-boot defaults (desktop icons + Quick Launch pins) — app-owned
  // content (e.g. the Notes scratch welcome body) is seeded lazily by the owner.
  await seedSystemDefaults();

  // Taskbar must mount before eager apps so Egg can register its tray
  // icon during boot.
  initTaskbar();

  // Network service: registers its own (always-present) tray icon so the
  // dial-up status is visible from boot. Must run after initTaskbar() so
  // the tray container exists.
  initNetwork();

  // Virtual network (vnet): enabled by default, unless the user explicitly
  // turned it off in the TCP/IP control panel. Gate on the persisted flag here
  // so a boot where the user turned it off doesn't pull in the tcpip stack at
  // all. (Key mirrors ENABLED_KEY in js/vnet/index.js.) Fire-and-forget.
  if (localStorage.getItem("cb.vnet.enabled") !== "0") {
    import("./vnet/index.js").then((vnet) => vnet.restore());
  }

  // Host-folder mounts (File System Access API): re-mount every
  // remembered directory handle so the volumes reappear at the computer
  // root. Permission is NOT requested here (no user gesture at boot) —
  // the first double-click into a volume re-authorizes. Chromium-only;
  // the feature gate keeps the module out of other browsers' boot.
  if ("showDirectoryPicker" in window) {
    import("./vfs/host-mount.js").then((m) => m.remountRemembered());
  }

  // Tray icons are now registered by each app the first time it boots
  // (Amp on first show, Buzz on first show, Egg eagerly). The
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

  initWindows();
  initDesktop();
  initDesktopContextMenu();
  initWindowShortcuts();
  initVirtualDesktops();
  initRunDialog();
  initScreensaver();
  initClipboard();
  installScriptingBridges();
}

// Fade-in: reveal content (and any boot/app windows) once fonts are ready.
// Must run BEFORE login — boot modals (the Log On panel) mount with .fade-in
// and only become visible once #content carries `fonts-loaded` (see
// app-mount.js), so this gate has to be in place before runBootSession mounts
// the login window. The 500ms batch reveal then catches any fade-in windows.
document.fonts.ready.then(() => {
  document.getElementById("content").classList.add("fonts-loaded");
  setTimeout(() => {
    document.querySelectorAll(`${WINDOW_SEL}.fade-in`).forEach((el) => el.classList.add("visible"));
  }, 500);
});

// Gate the system on login: show the boot session (mobile warning + login),
// THEN build the desktop behind the still-up curtain, THEN reveal it. Invite-
// link routing runs only after the user has logged in and the system is up.
// `swControlled` is awaited FIRST — the Log On panel is itself a mountWindow
// window, which now needs `sdk/gui/window-surface.ts` (see the registration
// comment above), so the SW must control the page before ANY window mounts,
// not just before post-login app launches.
await swControlled;
await runBootSession();
await startSession();
revealDesktop();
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
