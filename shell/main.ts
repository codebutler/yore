import { bindSessionHost, createSessionHost } from "../sdk/platform/session.ts";
import { reloadPage } from "../sdk/platform/lifecycle.ts";
import { browserStorage } from "../sdk/platform/browser-storage.ts";
import "./bootstrap-storage.ts";
import "./bootstrap-files.ts";
import "./bootstrap-identity.ts";
import "./bootstrap-pdf.ts";
import { startDesktop } from "./boot.ts";
// Bind browser persistence before preferences and the shared desktop are loaded.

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
import "./bootstrap-meta.ts";
import { desktopUi } from "./bootstrap-ui.ts";
import { installCursorPaths } from "../sdk/platform/renderer/dom/cursor-paths.ts";
import { isApplePlatform } from "../sdk/platform/system-info.ts";
import { setShortcutPlatform } from "../sdk/gui/shortcuts.ts";
import { installDocumentBaseSheets } from "../sdk/platform/renderer/dom/base-styles.ts";
import "../sdk/system/appearance/internal/accent-prefs.ts";
import "../sdk/system/keyboard.ts";
import "../sdk/system/appearance/internal/anim-speed.ts";
import { armCyberSounds, releaseBootOpenCues } from "./cyber-fx/index.ts";
import { consumeLinkOnBoot } from "../sdk/system/urls.ts";
import { installLinkOpener } from "./link-opener.ts";
import { mountBootCurtain, runBootSession, revealDesktop } from "./boot-session.ts";
import { init as initVFS } from "../sdk/system/files/internal/boot.ts";
import { installFontReadyReveal } from "../sdk/platform/renderer/dom/desktop-bootstrap.ts";
// Install base.css + icons.css into the document FIRST, before anything
// else runs — synchronous <style> insertion positioned BEFORE the main.css
// <link>, so the cascade order matches the old @import chain exactly and
// nothing JS-built can paint without them. See js/base-sheet.js.
const releaseSession = bindSessionHost(
  createSessionHost({
    stop: () => desktopUi.dispose(),
    async reset() {
      await browserStorage.resetDatabases();
      browserStorage.local.clear();
      browserStorage.session.clear();
    },
    restart(action) {
      if (action === "logoff") browserStorage.session.setItem("yore.session.loggedOut", "1");
      releaseSession();
      reloadPage();
    },
  }),
);
try {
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
  const desktopSession = await startDesktop({
    environment: desktopUi.environment,
    runtime: desktopUi.apps,
    windows: desktopUi.windows,
    vfs: desktopUi.vfs,
  });
  desktopUi.ownShell(desktopSession.dispose);
  await revealDesktop();
  armCyberSounds();
  consumeLinkOnBoot();
} catch (error) {
  releaseSession();
  try {
    await desktopUi.dispose();
  } catch (cleanupError) {
    throw new AggregateError([error, cleanupError], "Browser startup and rollback failed");
  }
  throw error;
}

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
