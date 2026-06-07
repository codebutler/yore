import { lockdown } from "/vendor/ses/ses.mjs";
import { loadApp } from "./sandbox-host.ts";
import { loadCompartmentModule } from "./compartment-loader.ts";
import { buildChromeModuleMap } from "./module-map.ts";
import { provideDomPlatform } from "/js/platform/dom/index.ts";
import { activePlatform } from "/js/platform/contract.ts";
import { injectGlobalCss } from "/js/platform/dom/renderer/global-emotion.ts";
import { implicitlyWrap } from "/js/ui/widgets/app-root.tsx";
import type { WidgetTree } from "/js/ui/types.ts";
import { installPopupTriggers } from "/js/runtime/boot/popup-registry.ts";
// desktop-shell.ts removed — Start menu is now the chrome/start-menu compartment.
import { launchVisual, stopVisual, currentVisualId } from "/js/runtime/boot/launch-visual.ts";
import { openMenuAt } from "/js/runtime/menu/menu-host.tsx";
import { loadChrome } from "/js/runtime/boot/load-chrome.ts";
import { init as initVFS } from "/legacy/vfs/index.js";
import { seedSystemDefaults } from "/js/runtime/boot/system-defaults.ts";
import * as vfs from "/legacy/vfs/index.js";
import { setMockNow, clearMockNow } from "/legacy/time.js";
import { setAppsHost, type AppInfo, type TaskWindow } from "/js/runtime/capabilities/apps.ts";
import { deliverOpen, setPendingArg, clearPendingArg } from "/js/runtime/capabilities/open-handlers.ts";
import { setTrayHost, type TrayIconRegistration, type TrayIconSpec, type TrayContextMenuItem } from "/js/runtime/capabilities/tray.ts";
import { APPS, appPath as deriveAppPath, appRoot } from "/js/runtime/boot/app-registry.ts";
import {
  listWindows,
  activate,
  minimizeWindow,
  restoreWindow,
  hideWindow,
  showWindow,
  maximizeWindow,
  toggleMaximize,
  closeWindow as wmCloseWindow,
  deactivateActive,
  focusedKey,
  setChangeNotifier,
  setSheetAttacher,
  activeWindow,
  requestAttention as wmRequestAttention,
  popupZ,
} from "/js/runtime/chrome-host/window-manager/index.ts";
import { attachSheetGlue } from "/js/runtime/dialog/sheet-host.ts";
import {
  isPinned as qlIsPinned,
  findPinByTarget as qlFindPinByTarget,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
} from "/js/runtime/chrome-host/taskbar/pin-service.ts";
import { installKeyboardBroker, pushHandler, type KeyEvent } from "/js/runtime/capabilities/keyboard.ts";
import { installNetworkChrome } from "/js/runtime/chrome-host/network-chrome.tsx";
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
// element. mountWidget threads this window's emotion css to realize() as the
// explicit style scope, so each Box's style:{} resolves against this window's
// emotion instance.
//
// Singleton guard: if the app's manifest title maps to an already-registered
// singleton window (instanceKey = "singleton:<title>"), we restore + activate
// the existing window instead of spawning a duplicate host. This prevents the
// launch-stacking bug where repeated clicks open N orphaned windows that share
// the same WM slot (the new registration overwrites the map key but the old DOM
// node is never removed).
const pendingLaunches = new Map<string, Promise<void>>();

async function launchApp(id: string, arg?: string): Promise<void> {
  // Singleton dedup keyed by the app's MACHINE id (appId), NEVER a human title.
  // A title is a display string that can differ from the window's own `title`
  // prop (calc's manifest title "Calculator" vs its window title "Calc"), so the
  // old title-keyed lookup never matched and every click stacked a new window
  // colliding on one WM slot. A registered window for this app whose instanceKey
  // is a singleton ("singleton:…", set by the Window's `singleton` prop) means it
  // is already up — restore + focus it instead of spawning a duplicate.
  const existing = listWindows().find((e) => e.appId === id && e.instanceKey.startsWith("singleton:"));
  if (existing) {
    if (existing.minimized) restoreWindow(existing.instanceKey);
    else activate(existing.instanceKey);
    // Re-launch with an argument retargets the running app (v1 openFile → show).
    if (arg != null) deliverOpen(id, arg);
    return;
  }
  // In-flight guard: a second launch while the first is still loading (pre-mount,
  // so not yet registered) reuses the same pending promise — otherwise a
  // singleton mounts twice and its two windows collide on one instanceKey (the
  // hand-rolled-singleton race the CLAUDE.md window-caching note warns about).
  // A second launch carrying an arg delivers it after the in-flight mount lands.
  const inflight = pendingLaunches.get(id);
  if (inflight) return arg != null ? inflight.then(() => { deliverOpen(id, arg); }) : inflight;
  const build = mountAppWindow(id, arg);
  pendingLaunches.set(id, build);
  void build.finally(() => pendingLaunches.delete(id));
  return build;
}

// Mount a fresh app window (launchApp owns dedup). Loads the app in a SES
// compartment + mounts its widget tree into a per-window shadow root via the
// shared mountWindowHost window-backend primitive. If `arg` is set, it is
// delivered to the app's onOpen handler once the mount has registered it.
async function mountAppWindow(id: string, arg?: string): Promise<void> {
  const { App } = await loadApp(id);
  // Make the arg readable DURING mount (pc-os/lifecycle.launchArg) so a document
  // app opens the launched file instead of restoring/creating a draft.
  if (arg != null) setPendingArg(id, arg);
  // App() runs in the compartment and returns an inert spec; the system wraps a
  // bare return (a Window / For / Canvas) in an implicit AppRoot({ id }) so the
  // app context + theme-var scope is always present (an app that returns an
  // explicit AppRoot is left untouched — see implicitlyWrap). mountWindowHost's
  // realize() (host-realm) turns the spec into DOM inside a fresh body-level
  // shadow host. No DOM node crosses the membrane — the mount handle is opaque.
  // App()'s return crosses the SES membrane typed `unknown`; it is an inert
  // WidgetTree (a Window/For/Canvas spec) — implicitlyWrap + realize treat it
  // structurally, so the cast is the membrane seam, not a behavioral assumption.
  // Snapshot the registry so the windows THIS mount registers are identifiable
  // (mountWidget is synchronous — all registerWindow calls fire during the mount).
  const before = new Set(listWindows().map((w) => w.instanceKey));
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const host = await activePlatform().renderer.mountWindowHost(() => implicitlyWrap(App() as WidgetTree, id));
  const mine = listWindows().filter((w) => !before.has(w.instanceKey));
  // Tag each window registered AT MOUNT with the app id (task-button appPath
  // lookup) and tie the mount owner's disposal to them: when this app's last
  // such window leaves the registry, dispose the Solid root so onCleanup runs
  // (no leaked subscriptions/timers/tray icons) and the body-level shadow host is
  // removed. An app that registers its windows ASYNCHRONOUSLY (a reactive
  // multi-window app like stickies, whose windows appear after a VFS load) has
  // mine.length === 0 here, so its owner is NOT tied to a window and lives for
  // the session — the full multi-window quit lifecycle (v1 maybeQuit: alive while
  // a window/tray/service is tracked) is a later phase.
  let remaining = mine.length;
  for (const e of mine) {
    e.appId = id;
    e.onTeardown = () => { remaining -= 1; if (remaining <= 0) host.dispose(); };
  }
  // App() ran synchronously during the mount and registered its onOpen handler
  // (if any), so deliver the launch argument now, then clear the pending arg.
  if (arg != null) {
    deliverOpen(id, arg);
    clearPendingArg(id);
  }
}

// E2e helper: launch a probe app with the ELEVATED chrome module-map (same caps a
// chrome compartment gets, including pc-os/pointer / pc-os/visual / pc-os/overlay).
// Used exclusively by the escape-e2e and capability probe e2es — not exposed to
// production paths. The elevated caps live in the compartment; they do NOT leak
// onto __pcBoot itself (only the loader function does).
async function launchChromeApp(id: string): Promise<void> {
  const appDir = `${appRoot(id)}${id}/`;
  const exports = await loadCompartmentModule({
    id,
    entryPath: `${appDir}index.tsx`,
    moduleMap: buildChromeModuleMap(id),
    confineRoot: appDir,
    escapeMessage: (resolved) => `chrome-probe "${id}" relative import escapes its directory: ${resolved}`,
  });
  type AppFn = () => unknown;
  function isAppFn(v: unknown): v is AppFn { return typeof v === "function"; }
  const App = exports.App;
  if (!isAppFn(App)) throw new Error(`chrome-probe "${id}" must export App()`);
  // Same shared window-backend primitive mountAppWindow uses (attachShadow +
  // reset sheet + emotion + mountWidget, all internal) — no manual DOM here.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  await activePlatform().renderer.mountWindowHost(() => implicitlyWrap(App() as WidgetTree, id));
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
// `winRoot(selector)` resolves a window's open shadow root by a content marker —
// the e2e seam for querying an app window's body WITHOUT launchApp handing back a
// host element (which would re-leak a DOM type through the platform contract).
// It walks the body-level shadow hosts (every window/chrome surface is one) and
// returns the first whose shadow contains a match for `selector` (e.g. the
// filer's "[data-folder-view]", the clock's "[data-clock-face]").
function winRoot(selector: string): ShadowRoot | null {
  for (const child of Array.from(document.body.children)) {
    const sr = child.shadowRoot;
    if (sr && sr.querySelector(selector)) return sr;
  }
  return null;
}
// oxlint-disable-next-line typescript/consistent-type-assertions
(globalThis as { __pcBoot?: unknown }).__pcBoot = {
  launchApp,
  launchChromeApp,
  launchVisual,
  stopVisual,
  currentVisualId,
  winRoot,
  mountInBody: (spec: unknown, z?: number) => activePlatform().renderer.mountInBody(spec, z ?? popupZ()),
  openMenuAt: (opts: import("/js/runtime/menu/menu-host.tsx").OpenMenuOpts) => openMenuAt(opts),
  vfs,
  // Test hook: freeze the clock to a fixed instant (epoch ms or ISO string) so
  // time-dependent UI is deterministic; clearMockTime() resumes the live clock.
  setMockTime: (v: number | string) => setMockNow(parseMockTime(String(v))),
  clearMockTime: () => clearMockNow(),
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

// Parse a mock-time value (epoch ms or an ISO string) to epoch ms, or null if blank/invalid.
function parseMockTime(v: string | null | undefined): number | null {
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

async function main(): Promise<void> {
  // Test hook: `?mockTime=<epoch-ms|ISO>` freezes the system clock to a fixed
  // instant so time-dependent UI (Clock, Calendar) is deterministic for the
  // visual gate / e2e. No-op when absent. (Also settable via __pcBoot.setMockTime.)
  const mockTime = parseMockTime(new URLSearchParams(location.search).get("mockTime"));
  if (mockTime != null) setMockNow(mockTime);

  // Provide the DOM platform to the host before any rendering/mechanics — the
  // single injection point (js/platform/dom/index.ts). A canvas/native build
  // swaps this one call for its sibling provider.
  provideDomPlatform();
  // Inject the sheet attacher so the WM can glue ANY `sheet`-prop Window's dim/
  // inert/positioning on register (breaks the WM↔sheet-host import cycle — the
  // sheet host imports windowHandle from the WM, so the WM can't import it back).
  setSheetAttacher(attachSheetGlue);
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
    // First-boot defaults (welcome sticky, …) — idempotent per version key. After
    // init so /Home exists; before the shell so seeded content is present at launch.
    await seedSystemDefaults();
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
  const launch = (id: string, arg?: string): void => {
    void launchApp(id, arg).catch((err) => {
      console.error(`[boot] app "${id}" failed to launch`, err);
      paintFault(`App "${id}" failed to launch`, describe(err), "#7a1f1f");
    });
  };

  // ── Wire pc-os/apps host implementation (renderer-migration seam §2.9) ──────
  // The elevated pc-os/apps capability is bound once here, before any chrome
  // compartment can run. This is the SINGLE injection point: only boot knows the
  // launch closure, the window-manager, and the registry. Nothing elevated
  // leaks onto __pcBoot — that object is the dev/e2e debug bridge only.

  // ── Running-window change listeners (fan-out from setChangeNotifier) ─────────
  // setChangeNotifier is single-slot; we multiplex it to N subscribers.
  //
  // The fan-out is DEFERRED to a microtask and COALESCED. emitChange() fires
  // SYNCHRONOUSLY from inside registerWindow()/activate()/etc., which run
  // mid-realize() of a launching window — so invoking listeners there would
  // re-derive reactive consumers (the taskbar's per-window bindings) on a
  // half-built tree, crashing the renderer when a second window opens. Deferring
  // lets the current mount/op unwind first so listeners observe a SETTLED window
  // set; coalescing collapses several synchronous changes into one fan-out.
  const windowsListeners: (() => void)[] = [];
  let notifyScheduled = false;
  setChangeNotifier(() => {
    if (notifyScheduled) return;
    notifyScheduled = true;
    queueMicrotask(() => {
      notifyScheduled = false;
      for (const cb of windowsListeners) {
        try { cb(); } catch { /* ignore */ }
      }
    });
  });

  // ── Start menu state (feeds toggleStartMenu / isStartMenuOpen seam) ──────────
  // The chrome/start-menu compartment subscribes to onStartMenuChange and renders
  // the panel. Boot owns the canonical bool; the compartment closes itself by
  // calling toggleStartMenu() back through this seam.
  let startMenuOpen = false;
  const startMenuListeners: ((open: boolean) => void)[] = [];

  function emitStartMenuChange(open: boolean): void {
    for (const cb of startMenuListeners) {
      try { cb(open); } catch { /* ignore */ }
    }
  }

  function toggleStartMenuImpl(): void {
    startMenuOpen = !startMenuOpen;
    emitStartMenuChange(startMenuOpen);
  }

  setAppsHost({
    launch(id: string, arg?: string): void {
      launch(id, arg);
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
      const appWindows = listWindows().filter((e) => e.title === appTitle);

      if (appWindows.length === 0) {
        // App not running — open it.
        launch(id);
        return;
      }

      const visible = appWindows.filter((e) => !e.minimized);
      if (visible.length > 0) {
        // At least one visible window → fade-hide all of them (v1 mod.hide() —
        // app-visibility toggle fades, unlike the instant minimize button).
        for (const e of visible) hideWindow(e.instanceKey);
      } else {
        // All hidden → fade-show the most recently used (last in the array,
        // since listWindows() preserves insertion/registration order and the
        // most recent launch is appended last).
        const toRestore = appWindows[appWindows.length - 1];
        showWindow(toRestore.instanceKey);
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

    // ── Running-window snapshot surface ─────────────────────────────────────

    windows(): TaskWindow[] {
      // Raw focused key (null after a desktop-click defocus) — the active
      // task-button must reflect REAL focus, not activeWindow()'s stack fallback.
      const activeKey = focusedKey();
      return listWindows()
        .filter((e) => e.taskbarEligible)
        .map((e): TaskWindow => {
          // Derive appPath from the appId stamped at launch time.
          const path = e.appId != null ? deriveAppPath(e.appId) : null;
          // All task-button fields come from the WM entry — no frame el is read.
          // iconImg/taskLabel are legacy raster-avatar / label-override fields with
          // no v2 producer yet (the Window primitive has no such props), so they
          // stay undefined; can*: the entry mirrors the realized chrome flags.
          return Object.freeze<TaskWindow>({
            instanceKey: e.instanceKey,
            title: e.title ?? "Window",
            icon: e.icon ?? "px-window-frame",
            iconImg: undefined,
            taskLabel: undefined,
            minimized: e.minimized ?? false,
            maximized: e.maximized ?? false,
            active: e.instanceKey === activeKey,
            attention: e.attention ?? false,
            group: e.group ?? undefined,
            taskbarEligible: true,
            canMinimize: e.canMinimize ?? true,
            canMaximize: e.canMaximize ?? true,
            canClose: e.canClose ?? true,
            ...(path != null ? { appPath: path } : {}),
          });
        });
    },

    onWindowsChange(cb: () => void): () => void {
      windowsListeners.push(cb);
      return (): void => {
        const idx = windowsListeners.indexOf(cb);
        if (idx >= 0) windowsListeners.splice(idx, 1);
      };
    },

    activateWindow(key: string): void { activate(key); },
    minimizeWindow(key: string): void { minimizeWindow(key); },
    restoreWindow(key: string): void { restoreWindow(key); },
    maximizeWindow(key: string): void { maximizeWindow(key); },
    toggleMaximize(key: string): void { toggleMaximize(key); },
    closeWindow(key: string): void { wmCloseWindow(key); },
    deactivateWindows(): void { deactivateActive(); },
    requestAttention(key: string): void { wmRequestAttention(key); },

    // ── Pin-to-taskbar helpers ──────────────────────────────────────────────

    isPinnedToTaskbar(targetPath: string): Promise<boolean> {
      return qlIsPinned(targetPath);
    },
    findPinByTarget(targetPath: string): Promise<string | null> {
      return qlFindPinByTarget(targetPath);
    },
    pinToTaskbar(spec: { name?: string; label?: string; target?: string; icon?: string }): Promise<void> {
      return pinToQuickLaunch(spec);
    },
    unpinFromTaskbar(pinPath: string): Promise<void> {
      return unpinFromQuickLaunch(pinPath);
    },

    // ── Start menu seam ─────────────────────────────────────────────────────

    toggleStartMenu(): void { toggleStartMenuImpl(); },
    isStartMenuOpen(): boolean { return startMenuOpen; },
    onStartMenuChange(cb: (open: boolean) => void): () => void {
      startMenuListeners.push(cb);
      return (): void => {
        const idx = startMenuListeners.indexOf(cb);
        if (idx >= 0) startMenuListeners.splice(idx, 1);
      };
    },
  });

  // ── Wire pc-os/tray host implementation ─────────────────────────────────────
  // Registry: apps push TrayIconRegistration; the taskbar subscribes and renders.
  const trayRegistry = new Map<string, TrayIconRegistration>();
  const trayListeners: (() => void)[] = [];

  // Locate a realized tray icon node by id. Queries the live DOM so the lookup
  // always reflects the current realized tree — no stale map to populate.
  // Mirrors v1 tray.js:133-137 querySelector pattern.
  function trayIconEl(id: string): HTMLElement | null {
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const doc = (globalThis as unknown as { document: Document }).document;
    return doc.querySelector<HTMLElement>(`[data-tray-icon="${id}"]`);
  }

  function emitTrayChange(): void {
    for (const cb of trayListeners) {
      try { cb(); } catch { /* ignore */ }
    }
  }

  setTrayHost({
    add(spec: TrayIconRegistration): void {
      trayRegistry.set(spec.id, spec);
      emitTrayChange();
    },
    update(id: string, patch: Partial<TrayIconRegistration>): void {
      const existing = trayRegistry.get(id);
      if (!existing) return;
      trayRegistry.set(id, { ...existing, ...patch });
      emitTrayChange();
    },
    remove(id: string): void {
      trayRegistry.delete(id);
      emitTrayChange();
    },
    has(id: string): boolean { return trayRegistry.has(id); },
    setStyleVars(id: string, vars: Record<string, string>): void {
      // Apply immediately to the live realized node (v1 tray.js:159-161 pattern).
      const el = trayIconEl(id);
      if (el) {
        for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v);
      }
      // Persist in registry so the spec snapshot reflects the current vars.
      const existing = trayRegistry.get(id);
      if (existing) trayRegistry.set(id, { ...existing, styleVars: { ...existing.styleVars, ...vars } });
    },
    flashActivity(id: string): void {
      // Query the live DOM for the icon's glyph node and restart its animation
      // (v1 tray.js:132-144 remove/reflow/add pattern, mirrored via style.animation).
      const el = trayIconEl(id);
      if (!el) return;
      const glyph = el.querySelector<HTMLElement>(`[data-tray-glyph="${id}"]`);
      if (!glyph) return;
      glyph.style.animation = "";
      void glyph.offsetWidth; // force reflow to restart keyframes
      glyph.style.animation = "cb-network-activity 220ms ease-out";
      const cleanup = (): void => {
        glyph.style.animation = "";
        glyph.removeEventListener("animationend", cleanup);
      };
      glyph.addEventListener("animationend", cleanup);
    },
    list(): TrayIconSpec[] {
      return [...trayRegistry.values()].map((r): TrayIconSpec =>
        Object.freeze<TrayIconSpec>({
          id: r.id,
          icon: r.icon,
          tooltip: r.tooltip,
          attention: r.attention,
          playing: r.playing,
          styleVars: r.styleVars ? Object.freeze({ ...r.styleVars }) : undefined,
        }),
      );
    },
    subscribe(cb: () => void): () => void {
      trayListeners.push(cb);
      return (): void => {
        const idx = trayListeners.indexOf(cb);
        if (idx >= 0) trayListeners.splice(idx, 1);
      };
    },
    getCallbacks(id: string): { onClick?: () => void; contextMenu?: readonly TrayContextMenuItem[] } {
      const r = trayRegistry.get(id);
      if (!r) return {};
      return { onClick: r.onClick, contextMenu: r.contextMenu };
    },
    finishBootstrap(): void {
      // Bootstrap complete — subsequent tray icon adds will animate.
    },
  });

  // ── Mount the taskbar compartment ───────────────────────────────────────────
  // Replaces the host-realm taskbar (mountDesktopShell → mountTaskbar). Boot now
  // loads the chrome/taskbar compartment directly and wires the clock slot.
  try {
    const { Chrome: TaskbarChrome } = await loadChrome(
      "chrome/taskbar",
      "/js/chrome/taskbar/index.tsx",
    );
    // Mount the taskbar compartment's inert spec as a body-level layer (the
    // platform realizes + appends internally; boot drives it through the opaque
    // ChromeHandle). A mount failure throws → the catch below paints the fault, so
    // the keyframes/clock/tray/keyboard wiring inside the block runs only on success.
    const barHandle = activePlatform().renderer.mountChrome(TaskbarChrome());
    {
      // Inject taskbar @keyframes globally (attention pulse, tray dot pulse,
      // network-activity flash). These are referenced by name in emotion style
      // strings at runtime and must exist in document.head before they fire.
      injectGlobalCss(`
        @keyframes cb-task-attention {
          0%, 100% { background-color: rgb(var(--c-accent) / 0.10); }
          50% { background-color: rgb(var(--c-accent) / 0.40); }
        }
        @keyframes cb-tray-pulse {
          0%, 100% { transform: scale(1); opacity: 1; }
          50% { transform: scale(1.3); opacity: 0.6; }
        }
        @keyframes cb-network-activity {
          0% { filter: brightness(1.8); }
          100% { filter: brightness(1); }
        }
      `);

      // Mount the clock compartment into the taskbar's clock slot (the platform
      // owns the slot find + replace internally via the ChromeHandle).
      {
        loadChrome("chrome/clock", "/js/chrome/taskbar/clock.tsx").then(({ Chrome: ClockChrome }) => {
          barHandle.mountIntoSlot("[data-clock-slot]", ClockChrome());
        }).catch((err: unknown) => {
          console.error("[boot] clock chrome load failed", err);
        });

        // Register always-present system tray entries.
        import("/js/runtime/capabilities/tray.ts").then(({ addTrayIcon, finishTrayBootstrap }) => {
          addTrayIcon({ id: "volume", icon: "px-volume-3", tooltip: "Volume" });
          // The "network" tray entry + dial-up modal are the reactive network
          // chrome (state/peers glyph, click → modal), not a static stub.
          installNetworkChrome();
          finishTrayBootstrap();
        }).catch((err: unknown) => {
          console.error("[boot] tray bootstrap failed", err);
        });

        // Install keyboard broker (host-realm, needed for Ctrl+Esc + Meta-tap).
        installKeyboardBroker(() => activeWindow()?.instanceKey ?? null);

        // Ctrl+Esc → toggle Start menu.
        pushHandler("desktop:ctrl+esc", (e: KeyEvent) => {
          if (e.key === "Escape" && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
            toggleStartMenuImpl();
            return true;
          }
          return false;
        });

        // Meta / Win tap → Start menu (same detection as v1 meta-tracker.js).
        // oxlint-disable-next-line typescript/consistent-type-assertions
        const g = globalThis as unknown as {
          addEventListener(type: string, handler: (e: { key: string; altKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => void, capture: boolean): void;
          performance: { now(): number };
        };
        let metaDownAt = 0;
        let lastNonMetaAt = 0;
        let metaBlurAt = 0;
        const META_MAX_HOLD_MS = 500;
        const META_DEFER_MS = 80;

        g.addEventListener("keydown", (e) => {
          if (e.key === "Meta") {
            if (metaDownAt === 0) metaDownAt = g.performance.now();
            return;
          }
          lastNonMetaAt = g.performance.now();
        }, true);

        g.addEventListener("keyup", (e) => {
          if (e.key !== "Meta") {
            lastNonMetaAt = g.performance.now();
            return;
          }
          const downAt = metaDownAt;
          metaDownAt = 0;
          if (downAt === 0) return;
          const upAt = g.performance.now();
          if (upAt - downAt > META_MAX_HOLD_MS) return;
          if (lastNonMetaAt > downAt) return;
          if (metaBlurAt > downAt) return;
          if (e.altKey || e.ctrlKey || e.shiftKey) return;
          // oxlint-disable-next-line typescript/consistent-type-assertions
          const doc2 = (globalThis as unknown as { document: Document; setTimeout(fn: () => void, ms: number): void }).document;
          const t = doc2.activeElement;
          if (t instanceof HTMLElement) {
            const tag = t.tagName;
            if (tag === "INPUT" || tag === "TEXTAREA" || t.isContentEditable) return;
          }
          // oxlint-disable-next-line typescript/consistent-type-assertions
          const win = globalThis as unknown as { setTimeout(fn: () => void, ms: number): void };
          win.setTimeout(() => {
            if (metaBlurAt >= upAt - 5) return;
            if (lastNonMetaAt >= upAt - 5) return;
            toggleStartMenuImpl();
          }, META_DEFER_MS);
        }, true);

        g.addEventListener("blur", () => { metaBlurAt = g.performance.now(); }, false);
      }
    }
  } catch (err) {
    console.error("[boot] taskbar compartment failed to mount", err);
    paintFault("System fault: taskbar failed to mount", describe(err), "#7a1f1f");
  }

  // Mount the Start menu as a privileged NO-DOM chrome compartment. The
  // compartment subscribes to onStartMenuChange and renders the panel reactively.
  // Mounted AFTER setAppsHost() so pc-os/apps is wired. Non-fatal.
  try {
    const { Chrome: StartMenuChrome } = await loadChrome(
      "chrome/start-menu",
      "/js/chrome/start-menu/index.tsx",
    );
    activePlatform().renderer.mountChrome(StartMenuChrome());
  } catch (err) {
    console.error("[boot] start-menu compartment failed to mount", err);
    paintFault("System fault: start-menu failed to mount", describe(err), "#7a1f1f");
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
    activePlatform().renderer.mountChrome(Chrome());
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
