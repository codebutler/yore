import { lockdown } from "/vendor/ses/ses.mjs";
import { loadApp } from "./sandbox-host.ts";
import { loadCompartmentModule } from "./compartment-loader.ts";
import { buildChromeModuleMap } from "./module-map.ts";
import { mountWidget, mountInBody, realize } from "/js/runtime/renderer/renderer.ts";
import { makeEmotionInstance } from "/js/runtime/renderer/emotion-css.ts";
import { adoptResetSheet } from "/js/runtime/renderer/base-sheets.ts";
import { withActiveCss } from "/js/runtime/renderer/active-emotion.ts";
import { globalCss } from "/js/runtime/renderer/global-emotion.ts";
import { implicitlyWrap } from "/js/ui/widgets/app-root.tsx";
import type { WidgetTree } from "/js/ui/types.ts";
import { installPopupTriggers } from "/js/runtime/boot/popup-registry.ts";
import { openMenuAt } from "/js/runtime/renderer/menu-host.ts";
import { mountDesktopShell } from "/js/runtime/chrome-host/desktop-shell.ts";
import { launchVisual, stopVisual, currentVisualId } from "/js/runtime/boot/launch-visual.ts";
import { loadChrome } from "/js/runtime/boot/load-chrome.ts";
import { init as initVFS } from "/legacy/vfs/index.js";
import * as vfs from "/legacy/vfs/index.js";
import { setAppsHost, type AppInfo } from "/js/runtime/capabilities/apps.ts";
import { APPS } from "/js/runtime/boot/app-registry.ts";
import {
  getWindow,
  listWindows,
  activate,
  minimizeWindow,
  restoreWindow,
} from "/js/runtime/chrome-host/window-manager/index.ts";
// loadChrome (js/system/load-chrome.ts) + buildChromeModuleMap (js/system/module-map.ts)
// are the renderer-migration seam (blueprint §2). They live in their own modules
// and are imported directly by the chrome-load call sites. Boot's role here is:
//   (a) call setAppsHost() to wire the pc-os/apps host implementation, and
//   (b) be the ONLY place those two seam functions are connected to live state.
// Nothing elevated leaks onto __pcBoot — that object is the dev/e2e debug bridge.

// The SW one-time-reload guard runs in index.html's inline loader (plain JS,
// because boot.ts itself can only be served once the SW controls the page and
// transpiles .ts). By the time this module evaluates, the SW is controlling.

// Launch an app: load it inside a SES Compartment, mount its widget tree into a
// fresh per-window shadow root with its own emotion instance. Returns the host
// element. App() runs INSIDE the render scope (mountWidget's withActiveCss) so
// the primitives' synchronous activeCss(style) calls resolve against this
// window's emotion instance.
//
// Singleton guard: if the app's manifest title maps to an already-registered
// singleton window (instanceKey = "singleton:<title>"), we restore + activate
// the existing window instead of spawning a duplicate host. This prevents the
// launch-stacking bug where repeated clicks open N orphaned windows that share
// the same WM slot (the new registration overwrites the map key but the old DOM
// node is never removed).
async function launchApp(id: string): Promise<HTMLElement> {
  const manifest = APPS.find((a) => a.id === id);
  if (manifest) {
    const singletonKey = `singleton:${manifest.title}`;
    const existing = getWindow(singletonKey);
    if (existing) {
      // Already running as a singleton — restore if minimized then focus it.
      if (existing.minimized) restoreWindow(singletonKey);
      else activate(singletonKey);
      // Return the shadow host for the existing window (the div we appended on
      // the original launch). The return value is discarded by the launch()
      // closure but must satisfy HTMLElement for the __pcBoot debug path.
      const sr = existing.el.getRootNode();
      const host: HTMLElement = (sr instanceof ShadowRoot && sr.host instanceof HTMLElement) ? sr.host : existing.el;
      return host;
    }
  }

  const { App } = await loadApp(id);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  // Adopt the ONE global selector-based sheet (reset.css) into this shadow root.
  // It restores what doesn't cross the boundary on its own — box-sizing, UA
  // margins, and form-control font/color inheritance. Everything else (chrome,
  // layout, form-control look, icon masks) is emotion `style:{}` on the widget;
  // tokens/cursors/font inherit via :root. (base.css/icons.css are absent — the
  // v2 emotion-only model uses style:{} on each widget instead of classnames.)
  await adoptResetSheet(root);
  const css = makeEmotionInstance(root);
  // App() runs in the compartment and returns an inert spec; the system wraps a
  // bare return (a Window / For / Canvas) in an implicit AppRoot({ id }) so the
  // app context + theme-var scope is always present (an app that returns an
  // explicit AppRoot is left untouched — see implicitlyWrap). mountWidget's
  // realize() (host-realm) turns the spec into DOM. No DOM node crosses the
  // membrane.
  // App()'s return crosses the SES membrane typed `unknown`; it is an inert
  // WidgetTree (a Window/For/Canvas spec) — implicitlyWrap + realize treat it
  // structurally, so the cast is the membrane seam, not a behavioral assumption.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  mountWidget(() => implicitlyWrap(App() as WidgetTree, id), root, css);
  return host;
}

// E2e helper: launch a probe app with the ELEVATED chrome module-map (same caps a
// chrome compartment gets, including pc-os/pointer / pc-os/visual / pc-os/overlay).
// Used exclusively by the escape-e2e and capability probe e2es — not exposed to
// production paths. The elevated caps live in the compartment; they do NOT leak
// onto __pcBoot itself (only the loader function does).
async function launchChromeApp(id: string): Promise<HTMLElement> {
  const exports = await loadCompartmentModule({
    id,
    entryPath: `/js/apps/${id}/index.tsx`,
    moduleMap: buildChromeModuleMap(id),
    confineRoot: `/js/apps/${id}/`,
    escapeMessage: (resolved) => `chrome-probe "${id}" relative import escapes its directory: ${resolved}`,
  });
  type AppFn = () => unknown;
  function isAppFn(v: unknown): v is AppFn { return typeof v === "function"; }
  const App = exports.App;
  if (!isAppFn(App)) throw new Error(`chrome-probe "${id}" must export App()`);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  await adoptResetSheet(root);
  const css = makeEmotionInstance(root);
  // oxlint-disable-next-line typescript/consistent-type-assertions
  mountWidget(() => implicitlyWrap(App() as WidgetTree, id), root, css);
  return host;
}

// Debug hook for e2e acceptance: SES rejects dynamic import() expressions in
// evaluated strings, so the Playwright spec can't re-import these modules
// post-lockdown — it reaches them through this host-realm hook.
// `vfs` is the curated host VFS (page realm, NOT the app compartment), so e2es
// can seed/inspect the filesystem (FolderView / Filer) the same way.
// `launchVisual` is also exposed so e2es and the dev console can launch visual-kind
// apps manually (e.g. `__pcBoot.launchVisual('starfield', 'wallpaper')`); the
// paired `stopVisual` + `currentVisualId` let them tear it down and inspect which
// visual is active (SES blocks import() in evaluate, so this is the only seam).
// oxlint-disable-next-line typescript/consistent-type-assertions
(globalThis as { __pcBoot?: unknown }).__pcBoot = {
  launchApp,
  launchChromeApp,
  launchVisual,
  stopVisual,
  currentVisualId,
  mountInBody,
  openMenuAt,
  vfs,
};

// Visible fault surfaces. Uphold the invariant that faults are NEVER silent —
// a blank screen with the error buried in devtools is the exact failure mode
// this guards against. The spec's showSnackbar / Bsod widgets are deferred.
function paintFault(title: string, detail: string, bg: string): void {
  const el = document.createElement("div");
  el.setAttribute("role", "alert");
  el.style.cssText =
    "position:fixed;left:0;right:0;top:0;z-index:2147483647;padding:10px 14px;" +
    "font:13px/1.45 ui-monospace,monospace;color:#fff;white-space:pre-wrap;background:" +
    bg;
  el.textContent = title + "\n\n" + detail;
  document.body.appendChild(el);
}
function describe(err: unknown): string {
  // instanceof Error covers all built-in subclasses; stack (V8) already includes
  // the message, with message as the fallback for environments that omit it.
  if (err instanceof Error) return err.stack ?? err.message;
  return String(err);
}

async function main(): Promise<void> {
  // Pinned lockdown options. overrideTaming:"severe" is the load-bearing knob
  // (Solid + emotion both assign over inherited frozen data props); the others
  // keep V8 stacks/console intact for debugging.
  // A lockdown throw is a system fault (not an app fault) → surface, don't
  // proceed into app launch on a half-locked realm.
  try {
    lockdown({
      errorTaming: "unsafe",
      overrideTaming: "severe",
      stackFiltering: "verbose",
      consoleTaming: "unsafe",
      domainTaming: "unsafe",
    });
  } catch (err) {
    console.error("[boot] lockdown failed", err);
    paintFault("System fault: lockdown failed", describe(err), "#1f3a7a");
    return;
  }

  // Wire the global popup close-triggers (Esc closes the topmost layer;
  // pointerdown outside a popup closes it) — see js/system/popup-registry.ts.
  installPopupTriggers(document);

  // Bring up the VFS: open the IndexedDB store, seed the root inode, mount
  // /Home as a live writable folder. Default-folder seeding (seedSystemDefaults)
  // is heavier and lands when the apps that populate those folders do — init()
  // alone gives a working, initially-bare /Home. A failure here is a system
  // fault: surface it (a file app on a dead VFS would fail opaquely), but DON'T
  // abort boot — VFS-free apps (hello, calc) still run.
  try {
    await initVFS();
  } catch (err) {
    console.error("[boot] VFS init failed", err);
    paintFault("System fault: VFS init failed", describe(err), "#7a4a1f");
  }

  // Mount the desktop shell — the taskbar + Start-menu launcher that makes every
  // registered app reachable. The shell is host chrome, not an app. Each launch
  // is independently guarded: an app-load failure (transpile error, unmapped
  // require, App() not a function — thrown by loadApp before render) is
  // recoverable; a throw from *invoking* App() at render time is caught lower in
  // mountWidget and shown in-window (brokenAppFrame). A failure to mount the
  // shell itself is a system fault — surface it (an unreachable launcher is a
  // blank desktop).
  const launch = (id: string): void => {
    void launchApp(id).catch((err) => {
      console.error(`[boot] app "${id}" failed to launch`, err);
      paintFault(`App "${id}" failed to launch`, describe(err), "#7a1f1f");
    });
  };

  // ── Wire pc-os/apps host implementation (renderer-migration seam §2.9) ──────
  // The elevated pc-os/apps capability is bound once here, before any chrome
  // compartment can run. This is the SINGLE injection point: only boot knows the
  // launch closure, the window-manager, and the registry. Nothing elevated
  // leaks onto __pcBoot — that object is the dev/e2e debug bridge only.
  setAppsHost({
    launch(id: string): void {
      launch(id);
    },

    toggleVisibility(id: string): void {
      // v1 toggleAppVisibility semantics (js/app-registry.js toggleAppVisibility):
      //   not running          → launch.
      //   running + any visible window → minimize all visible ones.
      //   running + all minimized     → restore + activate the most recent.
      //
      // "Running" = the WM has at least one registered window whose title matches
      // this app's manifest title (the Window widget stores its title prop in the
      // WM entry; singletons key by "singleton:<title>", but listWindows() gives
      // us entries directly regardless of key shape).
      const manifest = APPS.find((a) => a.id === id);
      if (!manifest) { launch(id); return; }

      const appTitle = manifest.title;
      const windows = listWindows().filter((e) => e.title === appTitle);

      if (windows.length === 0) {
        // App not running — open it.
        launch(id);
        return;
      }

      const visible = windows.filter((e) => !e.minimized);
      if (visible.length > 0) {
        // At least one visible window → minimize all of them.
        for (const e of visible) minimizeWindow(e.instanceKey);
      } else {
        // All minimized → restore the most recently used (last in the array,
        // since listWindows() preserves insertion/registration order and the
        // most recent launch is appended last).
        const toRestore = windows[windows.length - 1];
        restoreWindow(toRestore.instanceKey);
      }
    },

    appsByKind(kind: string): AppInfo[] {
      return APPS
        .filter((a) => a.kind === kind)
        .map((a) =>
          Object.freeze<AppInfo>({
            id: a.id,
            title: a.title,
            icon: a.icon,
            kind: a.kind,
            ...(a.label != null ? { label: a.label } : {}),
            ...(a.category != null ? { category: a.category } : {}),
          }),
        );
    },

    quit(_id: string): void {
      // Graceful quit — full implementation awaits the pc-os/window migration
      // step (blueprint §2.7). The window-manager's closeWindow() is the v2
      // seam; for now this is a documented no-op stub.
    },

    launchVisual(id: string, kind: "wallpaper" | "saver"): Promise<void> {
      return launchVisual(id, kind);
    },

    stopVisual(): void {
      stopVisual();
    },

    currentVisualId(): string | null {
      return currentVisualId();
    },

    openUrl(url: string): void {
      // Mirror v1's window.open for link shortcuts (codebutler.com, GitHub).
      // The desktop compartment has no window.open — this capability bridges it.
      // Access via globalThis property read (DOM-ban convention).
      // oxlint-disable-next-line typescript/consistent-type-assertions
      const g = globalThis as Record<string, unknown>;
      const openFn = g["open"];
      if (typeof openFn === "function") {
        // The native window.open accepts (url, target, features) — same shape
        // as Function.prototype.call but without importing a DOM type.
        try { openFn.call(globalThis, url, "_blank", "noopener"); } catch { /* ignore */ }
      }
    },
  });
  try {
    mountDesktopShell(launch);
  } catch (err) {
    console.error("[boot] desktop shell failed to mount", err);
    paintFault("System fault: desktop shell failed to mount", describe(err), "#7a1f1f");
  }

  // Mount the desktop SURFACE — the blueprint-grid wallpaper + desktop-icon
  // column — as a privileged NO-DOM chrome compartment. The compartment emits
  // an inert reactive spec; the host realizes it into a full-viewport
  // position:fixed layer (behind windows, below the taskbar). All interaction
  // (drag, marquee, menus, keyboard) routes through inert caps, 0 DOM in the
  // compartment. Mounted AFTER the shell so pc-os/apps is wired. Non-fatal:
  // a compartment load failure leaves the launcher + apps running.
  try {
    const { Chrome } = await loadChrome(
      "chrome/desktop",
      "/js/chrome/desktop/index.tsx",
    );
    const desktopSpec = Chrome();
    const desktopEl = withActiveCss(globalCss, () => realize(desktopSpec));
    if (desktopEl instanceof Node) document.body.appendChild(desktopEl);
  } catch (err) {
    console.error("[boot] desktop surface failed to mount", err);
    paintFault("System fault: desktop surface failed to mount", describe(err), "#7a4a1f");
  }

  // Wallpapers/screensavers are launched ON DEMAND — never auto-started at boot.
  // The blueprint grid (mounted by the desktop compartment above) is the v1-parity
  // default background; a visual-kind app replaces it only when the user picks one.
  // The launchVisual / stopVisual seam is exposed on __pcBoot for the (future)
  // wallpaper picker and for e2es / the dev console.
}

// A throw escaping main() itself is a system fault → visible, never a silent
// unhandled rejection.
main().catch((err) => {
  console.error("[boot] fatal system error", err);
  paintFault("System fault during boot", describe(err), "#1f3a7a");
});
