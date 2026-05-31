// Bootstrap: imports trigger module side effects (canvas-grid attaches its
// own listeners + starts its RAF loop; component modules self-register their
// custom-element classes). Remaining setup runs here in dependency order.

// Global crash screen — registers window 'error' + 'unhandledrejection'
// handlers. Loaded first so it covers faults thrown during the rest of
// the bootstrap sequence.
import "./bsod.js";

import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";

// Light-DOM scaffolding owned by this module (and index.html). #content is
// the windows host; main.js stamps .fonts-loaded onto it once fonts are
// ready so the desktop only paints once the typeface has loaded. #vignette
// is the subtle radial darken at screen edges. Absorbed at module load
// from the deleted css/base.css.
injectGlobalCss(`
#content {
  position: fixed;
  inset: 0;
  z-index: var(--z-desktop);
  opacity: 0;
  transition: opacity 0.3s ease;
  pointer-events: none;
}
#content > * { pointer-events: auto; }
#content.fonts-loaded { opacity: 1; }

#vignette {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: var(--z-vignette);
  background: radial-gradient(ellipse at center, transparent 60%, rgba(0,0,0,0.07) 100%);
}
`);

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
// Load form-control + utility-class CSS eagerly. Each module's load-time
// injectGlobalCss puts the rules in <head> (covers light-DOM consumers
// like file picker, dialogs, properties window, etc.), and the
// constructable formControlsSheet() / utilitiesSheet() each module
// exports are what app-styles.js's appBaseSheets pulls into every shadow
// root. Without these eager imports, the first hand-stamped form control
// or .cb-* utility class in <body> would render unstyled until something
// else (an app launch) drags in app-styles.js indirectly.
import "./lib/pc-ui-styles/form-controls.js";
import "./lib/pc-ui-styles/utilities.js";
import "./components/cb-window.js";
// Load the Window widget eagerly: its module-load side effect is
// injecting the global chrome CSS (formerly css/cb-window.css) and
// building the constructable chromeSheet that app-styles.js adopts
// into every shadow root. Without this, the first frame of any
// eager-mounted window would render unstyled until something else
// imports the widget indirectly. Same for Empty / ShareStatus —
// each module's load-time injectGlobalCss + sheet construction is what
// app-styles.js's appBaseSheets pulls into every shadow root.
import "./lib/pc-ui-dom/widgets/window.js";
import "./lib/pc-ui-dom/widgets/share-status.js";
import "./lib/pc-ui-dom/widgets/table.js";
// Load the Empty widget eagerly — module-load injectGlobalCss +
// emptySheet construction is what app-styles.js pulls into shadow roots.
import "./lib/pc-ui-dom/widgets/empty.js";
// Load the Sidebar widget eagerly — its module-load side effect is
// injecting the global SIDEBAR_CSS and building the constructable
// sidebarSheet() that app-styles.js adopts into every shadow root.
import "./lib/pc-ui-dom/widgets/sidebar.js";
import "./lib/pc-ui-dom/widgets/toolbar.js";
// Load the Taskbar widget eagerly: its module-load side effect is
// injecting the global taskbar CSS and registering the eight cb-*
// custom-element classes. Same pattern as the Window widget above.
import "./lib/pc-ui-dom/widgets/taskbar.js";
// cb-start-menu.js absorbed by js/lib/pc-ui-dom/widgets/start-menu.js.
// cb-tree.js absorbed by js/lib/pc-ui-dom/widgets/tree.js.
import "./components/cb-desktop.js";
// Load the Desktop widget eagerly: its module-load side effect is
// injecting the global desktop CSS (formerly css/cb-desktop-icon.css)
// and building the constructable desktopIconSheet() that Filer + the
// file picker adopt into their shadow roots. Without this, the first
// frame of the desktop would render unstyled.
import "./lib/pc-ui-dom/widgets/desktop.js";
import { initWindows } from "./windows.js";
import { initTaskbar } from "./taskbar/index.js";
import { initDesktop } from "./desktop/index.js";
import { initDesktopContextMenu } from "./desktop/context-menu.js";
import { initWindowShortcuts } from "./window-shortcuts.js";
import { initRunDialog } from "./run-dialog.js";
import { runStartupItems } from "./startup.js";
import { initScreensaver } from "./screensaver-orchestrator.js";
import { initClipboard } from "./clipboard.js";
import { consumeLinkOnBoot } from "./url-schemes.js";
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
// Register the service worker that defeats GitHub Pages' fixed
// `Cache-Control: max-age=600`, so an ordinary reload picks up new deploys
// (otherwise only a hard-refresh did — see sw.js). Resolve the URL relative
// to this module so it lands at the site root under both `/pc/` and
// PR-preview subpaths; `updateViaCache: 'none'` keeps the SW script itself
// fresh. Fire-and-forget — never block boot on it.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .register(new URL("../sw.js", import.meta.url), { updateViaCache: "none" })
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

// Tray icons are now registered by each app the first time it boots
// (Amp on first show, Buddies on first show, Egg eagerly). The
// tray icon IS the "this app is running" indicator — no pre-registering
// from the system.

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
initRunDialog();
initScreensaver();
initClipboard();
// Desktop is fully built behind the boot curtain. Run the boot session
// (mobile warning + first-run login), then lift the curtain. Invite-link
// routing runs only after the user has logged in.
await runBootSession();
consumeLinkOnBoot();
