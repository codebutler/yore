import {
  installBrowserDesktopSheets,
  revealBrowserDesktopWhenFontsReady,
} from "./bootstrap-host.ts";
import "./bootstrap-preferences.ts";
import { resetBrowserProfileStorage } from "../sdk/platform/browser-session-reset.ts";
import { bindSessionHost, createSessionHost } from "../sdk/platform/session.ts";
import { browserPageHost } from "../sdk/platform/browser-page-host.ts";
import { browserStorage } from "../sdk/platform/browser-storage.ts";
import "./bootstrap-storage.ts";
import "./bootstrap-mono-font.ts";
import { browserHomeSeedScope } from "./bootstrap-files.ts";
import "./bootstrap-identity.ts";
import "./bootstrap-pdf.ts";
import "./bootstrap-thumbnails.ts";
import "./bootstrap-wasm.ts";
import "./bootstrap-packages.ts";
import "./bootstrap-camera.ts";
import "./bootstrap-language-models.ts";
import { runDesktop } from "./run-desktop.ts";
import { initializeMobileShell } from "../sdk/platform/mobile.ts";
// Bind browser persistence before preferences and the shared desktop are loaded.

// Mobile gate. The browser host stamps html.mobile before any UI mounts.
// long-press.ts reads the selected host's touch capability.
import "./long-press.ts";

// Meta-tracker must register its window-capture key listeners BEFORE
// the keyboard broker (which can stopImmediatePropagation chord keys).
// Module-load order = listener-registration order on the same node.
import "./bootstrap-meta.ts";
import { desktopUi } from "./bootstrap-ui.ts";
import "../sdk/system/appearance/internal/accent-prefs.ts";
import "../sdk/system/keyboard.ts";
import "../sdk/system/appearance/internal/anim-speed.ts";
import { mountBootCurtain, reportBootProgress } from "./boot-session.ts";
import { init as initVFS } from "../sdk/system/files/internal/boot.ts";
// Install the base sheets into the document FIRST, before anything else
// runs — synchronous <style> insertion positioned BEFORE the cursor sheet,
// so the cascade order matches the old @import chain exactly and
// nothing JS-built can paint without them. See dom/base-styles.ts.
let ending = false;
const releaseSession = bindSessionHost(
  createSessionHost({
    stop() {
      ending = true;
      return desktopUi.dispose();
    },
    async reset() {
      await resetBrowserProfileStorage(navigator.storage);
      browserStorage.local.clear();
      browserStorage.session.clear();
    },
    restart(action) {
      if (action === "logoff") browserStorage.session.set("yore.session.loggedOut", "1");
      releaseSession();
      // stop() has already released every browser host binding (the page
      // host included), so reload through the browser page itself.
      browserPageHost.reload();
    },
  }),
);
export async function stopForHandoff() {
  if (ending) throw new Error("Session is already ending");
  releaseSession();
  await desktopUi.dispose();
}

export async function boot(signal?: AbortSignal) {
  try {
    initializeMobileShell();
    installBrowserDesktopSheets();
    // Cover the screen before anything renders; the desktop builds behind it.
    mountBootCurtain();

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
    reportBootProgress("Opening local files…", 0.15);
    await initVFS();

    // Fade-in: reveal content (and any boot/app windows) once fonts are ready.
    // Must run BEFORE login — boot modals (the Log On panel) mount with .fade-in
    // and only become visible once #content carries `fonts-loaded` (see
    // app-mount.js), so this gate has to be in place before runBootSession mounts
    // the login window. The font-ready gate releases both current and future windows.
    let bootRevealed!: () => void;
    const windowsRevealed = new Promise<void>((resolve) => (bootRevealed = resolve));
    revealBrowserDesktopWhenFontsReady(() => {
      desktopUi.revealWindows();
      bootRevealed();
    });

    // Gate the system on login: show the boot session (mobile warning + login),
    // THEN build the desktop behind the still-up curtain, THEN reveal it. Invite-
    // link routing runs only after the user has logged in and the system is up.
    await runDesktop(desktopUi, {
      bootRevealed: windowsRevealed,
      signal,
      homeSeedScope: browserHomeSeedScope,
    });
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
    const previewEnvironment = desktopUi.environment;
    previewEnvironment.retirement.own(
      import("./preview-stamp.ts").then((m) => m.initPreviewStamp(previewEnvironment)),
    );
  }
}
