// Bootstrap: imports trigger module side effects (canvas-grid attaches its
// own listeners + starts its RAF loop; component modules self-register their
// custom-element classes). Remaining setup runs here in dependency order.

// Global crash screen — registers window 'error' + 'unhandledrejection'
// handlers. Loaded first so it covers faults thrown during the rest of
// the bootstrap sequence.
import "./bsod.ts";

// Mobile gate. Sets html.mobile (touch + phone-sized screen) on import — must
// run before any consumer reads the class. long-press.ts is gated by its isTouch().
import "../sdk/system/environment/internal/mobile.ts";
import "./long-press.ts";

// Meta-tracker must register its window-capture key listeners BEFORE
// the keyboard broker (which can stopImmediatePropagation chord keys).
// Module-load order = listener-registration order on the same node.
import "./meta-tracker.ts";
import "./bootstrap-ui.ts";
import { installCursorPaths } from "../sdk/platform/cursor-paths.ts";
import { isApplePlatform } from "../sdk/platform/system-info.ts";
import { setShortcutPlatform } from "../sdk/gui/shortcuts.ts";
import { installDocumentBaseSheets } from "../sdk/platform/renderer/base-styles.ts";
import "../sdk/system/appearance/internal/accent-prefs.ts";
import "../sdk/system/wallpaper/internal/canvas-grid.ts";
import "../sdk/system/keyboard.ts";
import "../sdk/system/appearance/internal/anim-speed.ts";
import { installDesktopHost } from "../sdk/platform/compositor.ts";
import { init as initWindows } from "../sdk/system/windows/internal/index.ts";
import { initTaskbar } from "./taskbar/index.ts";
import { armCyberSounds, installCyberFx, releaseBootOpenCues } from "./cyber-fx/index.ts";
import { initDesktop } from "./desktop/index.ts";
import { initDesktopContextMenu } from "./desktop/context-menu.ts";
import { initWindowShortcuts } from "./window-shortcuts.ts";
import { initVirtualDesktops } from "../sdk/system/desktops.ts";
import { initRunDialog } from "./run-dialog.ts";
import { providePickerBrowseView } from "../sdk/system/dialog/internal/file-picker-browse.ts";
import { providePainterWorkers } from "../sdk/gui/internal/painter-workers.ts";
import { spawnPainterWorker } from "../sdk/platform/drawing/painter-worker-host.ts";
import {
  provideEngineBusyNotice,
  provideGeckoServices,
} from "../sdk/gui/internal/engine-services.ts";
import { createGeckoController } from "../sdk/lib/gecko/controller.ts";
import { runStartupItems } from "./startup.ts";
import { installAppTable } from "./app-table.ts";
import { startAppProviders } from "../sdk/system/apps.ts";
import { initScreensaver } from "../sdk/system/screensaver/internal/policy.ts";
import { runSaver, isSaverActive } from "./screensaver-runner.ts";
import { initClipboard } from "../sdk/system/clipboard/internal/clipboard.ts";
import { consumeLinkOnBoot } from "../sdk/system/urls.ts";
import { installLinkOpener } from "./link-opener.ts";
import { installScriptingBridges } from "../sdk/system/scripting/internal/system-events.ts";
import {
  mountBootCurtain,
  reportBootPhase,
  runBootSession,
  revealDesktop,
} from "./boot-session.ts";
import { initNetwork } from "./tray/yorenet.ts";
import { init as initVFS } from "../sdk/system/files/internal/boot.ts";
import { seedSystemDefaults } from "./system-defaults.ts";
import { finishBootstrap as finishTrayBootstrap } from "./taskbar/tray.ts";
import { installAwareness } from "./awareness.ts";
import { readLocalStorage } from "../sdk/platform/storage.ts";
import { canPickHostDirectory } from "../sdk/platform/files.ts";
import {
  installFontReadyReveal,
  notifyDesktopHostLayoutChanged,
  prepareGridHighlightTitles,
} from "../sdk/platform/renderer/desktop-bootstrap.ts";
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
// Shortcut hints spell keys for this keyboard ("⇧⌘Z" on a Mac).
setShortcutPlatform(isApplePlatform() ? "mac" : "other");
// A clicked link in styled text opens through the URL registry.
installLinkOpener();
// Hand the registry the shipped apps (and the droplet provider, started
// below) before anything — the VFS's /Apps listing, the login panel, the
// taskbar — can look an app up.
installAppTable();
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
  // VFS is already open; the first phase report starts the readout's clock.
  reportBootPhase("vfs");

  // Canvas.painterWorker(url): a TypeScript app's drawing worker.
  providePainterWorkers(spawnPainterWorker);
  // A Gecko EngineSurface's disc, network and prompts (a program supplies
  // none of them). Each loads the first time a surface asks.
  provideGeckoServices(createGeckoController);
  // An EngineSurface that cannot start because another classic-glue engine
  // holds the emscripten slot: a centred alert, gone with the surface.
  provideEngineBusyNotice(({ engine, holder, signal }) => {
    void import("../sdk/system/dialog.ts").then(({ alertDialog }) =>
      alertDialog(`Only one game engine can run at a time. Quit ${holder} first.`, {
        title: `Can't start ${engine}`,
        parent: null,
        signal,
      }),
    );
  });
  // The file picker (a system dialog) shows the file manager's browse view,
  // which is shell chrome; hand it over here instead of the picker importing
  // it. Loaded the first time a picker opens.
  providePickerBrowseView(() =>
    import("./file-manager/file-browse-view.ts").then((m) => m.createPickerBrowseView),
  );

  // Seed the first-boot defaults (desktop icons + Quick Launch pins) — app-owned
  // content (e.g. the Notes scratch welcome body) is seeded lazily by the owner.
  reportBootPhase("defaults");
  await seedSystemDefaults();

  // Register the shared layered surface styles before taskbar and desktop
  // startup can create body-mounted toolkit surfaces. The renderer owns this
  // contract; app-styles remains lazy until the first isolated surface needs it.

  // Taskbar must mount before eager apps so Egg can register its tray
  // icon during boot.
  reportBootPhase("taskbar");
  initTaskbar();
  installCyberFx();

  // Permanent html-in-canvas hosts (desktop + nested window canvases + the
  // taskbar) when the flag is on and the browser supports nesting. The bar
  // is lifted into the screen host so cube faces capture it with the
  // desktop. No-op otherwise — plain-DOM desktop; effects fall back to
  // FLIP/fade/instant/tooltip (no reparent-capture middle path).
  reportBootPhase("hosts");
  installDesktopHost();

  // Network service: registers its own (always-present) tray icon so the
  // dial-up status is visible from boot. Must run after initTaskbar() so
  // the tray container exists.
  reportBootPhase("network");
  initNetwork();

  // Virtual network (vnet): enabled by default, unless the user explicitly
  // turned it off in the TCP/IP control panel. Gate on the persisted flag here
  // so a boot where the user turned it off doesn't pull in the tcpip stack at
  // all. (Key mirrors ENABLED_KEY in sdk/system/vnet.js.) Fire-and-forget.
  if (readLocalStorage("yore.vnet.enabled") !== "0") {
    import("../sdk/system/vnet.ts").then((vnet) => vnet.restore());
  }

  // Host-folder mounts (File System Access API): re-mount every
  // remembered directory handle so the volumes reappear at the computer
  // root. Permission is NOT requested here (no user gesture at boot) —
  // the first double-click into a volume re-authorizes. Chromium-only;
  // the feature gate keeps the module out of other browsers' boot.
  if (canPickHostDirectory()) {
    import("../sdk/system/files/internal/host-mount.ts").then((m) => m.remountRemembered());
  }

  // Tray icons are now registered by each app the first time it boots
  // (Amp on first show, Buzz on first show, Egg eagerly). The
  // tray icon IS the "this app is running" indicator — no pre-registering
  // from the system.

  // Start the app providers — Wren droplets and made apps
  // (/Home/Library/Scripts/Droplets/) — BEFORE the Startup folder runs, so
  // a Startup alias to a droplet resolves like any other app.
  await startAppProviders();

  // Boot-time autostart: open every entry in /Home/Library/Startup via
  // the standard file-opener. Empty on a fresh install. Replaces the
  // per-app `eager: true` boot hook — apps no longer self-register at
  // boot; whatever the user drops in Startup gets launched.
  // Skipped when welcomeSuppressed() (`?welcome=0` / webdriver) — agents
  // must pass that unless they are explicitly testing the welcome chrome.
  reportBootPhase("startup");
  await runStartupItems();

  // Now that every startup item has had a chance to register its tray
  // icon, drop the bootstrapping flag so subsequent add/remove animates.
  // Doing this before the await above was racing the async launches —
  // late registrations slid in.
  finishTrayBootstrap();

  // Auto-set window title from inner card-title text for any grid-highlight
  // element that doesn't already have one. Used by the canvas-grid hover label.
  prepareGridHighlightTitles();

  reportBootPhase("desktop");
  initWindows();
  initDesktop();
  // Desktop icons may change yore-desktop's box — refresh absolute pins.
  notifyDesktopHostLayoutChanged();
  initDesktopContextMenu();
  initWindowShortcuts();
  initVirtualDesktops();
  initRunDialog();
  initScreensaver({ run: (id, options) => void runSaver(id, options), isActive: isSaverActive });
  initClipboard();
  installScriptingBridges();
  installAwareness();
}

// Fade-in: reveal content (and any boot/app windows) once fonts are ready.
// Must run BEFORE login — boot modals (the Log On panel) mount with .fade-in
// and only become visible once #content carries `fonts-loaded` (see
// app-mount.js), so this gate has to be in place before runBootSession mounts
// the login window. The 500ms batch reveal then catches any fade-in windows.
installFontReadyReveal(() => {
  void import("../sdk/system/windows/mount.ts")
    .then(({ revealFontReadyWindows }) => revealFontReadyWindows())
    .finally(() => releaseBootOpenCues());
});

// Gate the system on login: show the boot session (mobile warning + login),
// THEN build the desktop behind the still-up curtain, THEN reveal it. Invite-
// link routing runs only after the user has logged in and the system is up.
await runBootSession();
await startSession();
await revealDesktop();
armCyberSounds();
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
