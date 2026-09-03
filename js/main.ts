// Bootstrap: imports trigger module side effects (canvas-grid attaches its
// own listeners + starts its RAF loop; component modules self-register their
// custom-element classes). Remaining setup runs here in dependency order.

// Global crash screen — registers window 'error' + 'unhandledrejection'
// handlers. Loaded first so it covers faults thrown during the rest of
// the bootstrap sequence.
import "./bsod.ts";

// Mobile gate. Sets html.mobile from (pointer: coarse) on import — must
// run before any consumer reads the class. long-press.js is gated by it.
import "./mobile.ts";
import "./long-press.ts";
import "./tooltip.ts";

// Meta-tracker must register its window-capture key listeners BEFORE
// the keyboard broker (which can stopImmediatePropagation chord keys).
// Module-load order = listener-registration order on the same node.
import "./meta-tracker.ts";
import { installCursorPaths } from "./cursor-paths.ts";
import { installDocumentBaseSheets } from "./base-sheet.ts";
import "./accent-prefs.ts";
import "./canvas-grid.ts";
import "./keyboard.ts";
import "./anim-speed.ts";
import { installDesktopHost } from "./html-canvas.ts";
import { initWindows } from "./windows.ts";
import { initTaskbar } from "./taskbar/index.ts";
import { initDesktop } from "./desktop/index.ts";
import { initDesktopContextMenu } from "./desktop/context-menu.ts";
import { initWindowShortcuts } from "./window-shortcuts.ts";
import { initVirtualDesktops } from "./virtual-desktops.ts";
import { initRunDialog } from "./run-dialog.ts";
import { runStartupItems } from "./startup.ts";
import { restoreDroplets } from "./scripting/droplets.ts";
import { initScreensaver } from "./screensaver-orchestrator.ts";
import { initClipboard } from "./clipboard.ts";
import { consumeLinkOnBoot } from "./url-schemes.ts";
import { installScriptingBridges } from "./scripting/system-events.ts";
import { mountBootCurtain, runBootSession, revealDesktop } from "./boot-session.ts";
import { initNetwork } from "./network/tray.ts";
import { init as initVFS } from "./vfs/index.ts";
import { WINDOW_SEL } from "./window-manager/window-el.ts";
import { seedSystemDefaults } from "./system-defaults.ts";
import { finishBootstrap as finishTrayBootstrap } from "./taskbar/tray.ts";
import { installAwareness } from "./awareness.ts";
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
// The service worker (sw.js — the .ts transpiler + gh-pages cache-defeat +
// isolation-header stamp) is registered by boot.js BEFORE this module is
// imported: the whole js/ tree is TypeScript, so this file itself only parses
// because the page is already SW-controlled. No registration or
// controlled-wait happens here anymore (issue #625).
//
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

  // Register the shared layered surface styles before taskbar and desktop
  // startup can create body-mounted toolkit surfaces. The renderer owns this
  // contract; app-styles remains lazy until the first isolated surface needs it.
  const { setSurfaceStyleProvider } = await import("../sdk/platform/renderer/dom-renderer.ts");
  setSurfaceStyleProvider(() =>
    import("./app-styles.ts").then((module) => module.layeredBaseSheets()),
  );

  // Taskbar must mount before eager apps so Egg can register its tray
  // icon during boot.
  initTaskbar();

  // Permanent html-in-canvas hosts (desktop + nested window canvases) when
  // the flag is on and the browser supports nesting. The body-owned taskbar
  // remains outside this capturable graph.
  // No-op otherwise — plain-DOM desktop; effects fall back to FLIP/fade/
  // instant/tooltip (no reparent-capture middle path).
  installDesktopHost();

  // Network service: registers its own (always-present) tray icon so the
  // dial-up status is visible from boot. Must run after initTaskbar() so
  // the tray container exists.
  initNetwork();

  // Virtual network (vnet): enabled by default, unless the user explicitly
  // turned it off in the TCP/IP control panel. Gate on the persisted flag here
  // so a boot where the user turned it off doesn't pull in the tcpip stack at
  // all. (Key mirrors ENABLED_KEY in js/vnet/index.js.) Fire-and-forget.
  if (localStorage.getItem("yore.vnet.enabled") !== "0") {
    import("./vnet/index.ts").then((vnet) => vnet.restore());
  }

  // Host-folder mounts (File System Access API): re-mount every
  // remembered directory handle so the volumes reappear at the computer
  // root. Permission is NOT requested here (no user gesture at boot) —
  // the first double-click into a volume re-authorizes. Chromium-only;
  // the feature gate keeps the module out of other browsers' boot.
  if ("showDirectoryPicker" in window) {
    import("./vfs/host-mount.ts").then((m) => m.remountRemembered());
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
  // Skipped when welcomeSuppressed() (`?welcome=0` / webdriver) — agents
  // must pass that unless they are explicitly testing the welcome chrome.
  await runStartupItems();

  // Now that every startup item has had a chance to register its tray
  // icon, drop the bootstrapping flag so subsequent add/remove animates.
  // Doing this before the await above was racing the async launches —
  // late registrations slid in.
  finishTrayBootstrap();

  // Auto-set window title from inner card-title text for any grid-highlight
  // element that doesn't already have one. Used by the canvas-grid hover label.
  document.querySelectorAll(".grid-highlight").forEach((elem) => {
    const el = elem as HTMLElement;
    if (!el.title) {
      const t = el.querySelector(".card-title");
      if (t) el.title = t.textContent ?? "";
    }
  });

  initWindows();
  initDesktop();
  // Desktop icons may change yore-desktop's box — refresh absolute pins.
  if (document.documentElement.dataset.htmlCanvasHosts) {
    window.dispatchEvent(new Event("resize"));
  }
  initDesktopContextMenu();
  initWindowShortcuts();
  initVirtualDesktops();
  initRunDialog();
  initScreensaver();
  initClipboard();
  installScriptingBridges();
  installAwareness();
}

// Fade-in: reveal content (and any boot/app windows) once fonts are ready.
// Must run BEFORE login — boot modals (the Log On panel) mount with .fade-in
// and only become visible once #content carries `fonts-loaded` (see
// app-mount.js), so this gate has to be in place before runBootSession mounts
// the login window. The 500ms batch reveal then catches any fade-in windows.
document.fonts.ready.then(() => {
  document.getElementById("content")?.classList.add("fonts-loaded");
  setTimeout(() => {
    document.querySelectorAll(`${WINDOW_SEL}.fade-in`).forEach((el) => el.classList.add("visible"));
  }, 500);
});

// Gate the system on login: show the boot session (mobile warning + login),
// THEN build the desktop behind the still-up curtain, THEN reveal it. Invite-
// link routing runs only after the user has logged in and the system is up.
await runBootSession();
await startSession();
revealDesktop();
consumeLinkOnBoot();

// PR-preview desktop stamp (Windows-beta build watermark).
// Only previews carry a preview-stamp.json; gate on the subpath (plus a
// dev override) so prod never even fetches it.
if (
  location.pathname.includes("/pr-preview/") ||
  /\/pr-\d+\//.test(location.pathname) ||
  new URLSearchParams(location.search).has("previewstamp")
) {
  import("./preview-stamp.ts").then((m) => m.initPreviewStamp());
}
