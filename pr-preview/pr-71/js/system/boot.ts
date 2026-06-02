import { lockdown } from "/vendor/ses/ses.mjs";
import { loadApp } from "./sandbox-host.ts";
import { mountWidget, mountInBody } from "/js/lib/pc-ui-dom/renderer.ts";
import { makeEmotionInstance } from "/js/lib/pc-ui-dom/emotion-css.ts";
import { adoptResetSheet } from "/js/lib/pc-ui-dom/base-sheets.ts";
import { implicitlyWrap } from "/js/lib/pc-ui/widgets/app-root.tsx";
import type { WidgetTree } from "/js/lib/pc-ui/types.ts";
import { installPopupTriggers } from "/js/system/popup-registry.ts";
import { openMenuAt } from "/js/lib/pc-ui-dom/menu-host.ts";
import { mountDesktopShell } from "/js/system/desktop-shell.ts";
import { mountDesktop } from "/js/system/desktop.ts";
import { launchVisual, stopVisual, currentVisualId } from "/js/system/launch-visual.ts";
import { APPS } from "/js/system/app-registry.ts";
import { init as initVFS } from "/js/vfs/index.js";
import * as vfs from "/js/vfs/index.js";

// The SW one-time-reload guard runs in index.html's inline loader (plain JS,
// because boot.ts itself can only be served once the SW controls the page and
// transpiles .ts). By the time this module evaluates, the SW is controlling.

// Launch an app: load it inside a SES Compartment, mount its widget tree into a
// fresh per-window shadow root with its own emotion instance. Returns the host
// element. App() runs INSIDE the render scope (mountWidget's withActiveCss) so
// the primitives' synchronous activeCss(style) calls resolve against this
// window's emotion instance.
async function launchApp(id: string): Promise<HTMLElement> {
  const { App } = await loadApp(id);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  // Adopt the ONE global selector-based sheet (reset.css) into this shadow root.
  // It restores what doesn't cross the boundary on its own — box-sizing, UA
  // margins, and form-control font/color inheritance. Everything else (chrome,
  // layout, form-control look, icon masks) is emotion `style:{}` on the widget;
  // tokens/cursors/font inherit via :root. (No base.css/icons.css — that was the
  // v1 classname-styling path the v2 emotion-only model forbids.)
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

// Debug hook for the Phase 0 acceptance spec: SES rejects dynamic import()
// expressions in evaluated strings, so the Playwright spec can't re-import
// these modules post-lockdown — it reaches them through this host-realm hook.
// `vfs` is the curated host VFS (page realm, NOT the app compartment), so e2es
// can seed/inspect the filesystem (FolderView / Filer) the same way.
// `launchVisual` is also exposed so e2es and the dev console can launch visual-kind
// apps manually (e.g. `__pcBoot.launchVisual('starfield', 'wallpaper')`); the
// paired `stopVisual` + `currentVisualId` let them tear it down and inspect which
// visual is active (SES blocks import() in evaluate, so this is the only seam).
// oxlint-disable-next-line typescript/consistent-type-assertions
(globalThis as { __pcBoot?: unknown }).__pcBoot = {
  launchApp,
  launchVisual,
  stopVisual,
  currentVisualId,
  mountInBody,
  openMenuAt,
  vfs,
};

// Visible fault surfaces. The spec's real widgets (showSnackbar for app-load
// failure, Bsod for system faults — §"Sandbox failure modes") land in later
// phases; these Phase-0 stubs uphold the only invariant that matters now: a
// fault is NEVER silent. A blank screen with the error buried in devtools is
// the exact failure mode this guards against.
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
  // Phase 0 spike gate A — pinned options. overrideTaming:"severe" is the
  // load-bearing knob (Solid + emotion both assign over inherited frozen
  // data props); the others keep V8 stacks/console intact for debugging.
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
  // /Home as a live writable folder. Every file-backed app (Filer first, in
  // Phase 2) needs this. Default-folder seeding (seedSystemDefaults) is heavier
  // and lands when the apps that populate those folders do — init() alone gives
  // a working, initially-bare /Home. A failure here is a system fault: surface
  // it (a file app on a dead VFS would fail opaquely), but DON'T abort boot —
  // VFS-free apps (hello, calc) still run.
  try {
    await initVFS();
  } catch (err) {
    console.error("[boot] VFS init failed", err);
    paintFault("System fault: VFS init failed", describe(err), "#7a4a1f");
  }

  // Mount the desktop shell — the taskbar + Start-menu launcher that makes every
  // registered app reachable (Phase 0 booted straight into a lone "hello"
  // window). The shell is host chrome, not an app. Each launch is independently
  // guarded: an app-load failure (transpile error, unmapped require, App() not a
  // function — thrown by loadApp before render) is recoverable; a throw from
  // *invoking* App() at render time is caught lower in mountWidget and shown
  // in-window (brokenAppFrame). A failure to mount the shell itself is a system
  // fault — surface it (an unreachable launcher is a blank desktop).
  const launch = (id: string): void => {
    void launchApp(id).catch((err) => {
      console.error(`[boot] app "${id}" failed to launch`, err);
      paintFault(`App "${id}" failed to launch`, describe(err), "#7a1f1f");
    });
  };
  try {
    mountDesktopShell(launch);
  } catch (err) {
    console.error("[boot] desktop shell failed to mount", err);
    paintFault("System fault: desktop shell failed to mount", describe(err), "#7a1f1f");
  }

  // Mount the desktop SURFACE — the grid wallpaper + desktop-icon column + welcome
  // sticky that sit BEHIND windows and BELOW the taskbar (the cb-desktop
  // equivalent). It also wires the taskbar's show-desktop button (minimize-all /
  // restore). Mounted AFTER the shell so that button exists. A failure here is
  // non-fatal (the launcher + apps still work) — surface it, don't abort.
  try {
    await mountDesktop(launch);
  } catch (err) {
    console.error("[boot] desktop surface failed to mount", err);
    paintFault("System fault: desktop surface failed to mount", describe(err), "#7a4a1f");
  }

  // Auto-launch registered wallpaper-kind apps. Wallpapers replace the blueprint
  // grid; only one runs at a time (visual-manager enforces mutual exclusion).
  // Failures are non-fatal — the blueprint grid stays as the default background.
  // NOTE: screensavers (kind "saver") are NOT auto-launched here; the idle-detection
  // orchestrator (a later phase) owns their lifecycle.
  for (const entry of APPS) {
    if (entry.kind === "wallpaper") {
      void launchVisual(entry.id, "wallpaper").catch((err) => {
        console.error(`[boot] wallpaper "${entry.id}" failed to launch`, err);
      });
      break; // Only the first registered wallpaper auto-launches at boot.
    }
  }
}

// A throw escaping main() itself is a system fault → visible, never a silent
// unhandled rejection.
main().catch((err) => {
  console.error("[boot] fatal system error", err);
  paintFault("System fault during boot", describe(err), "#1f3a7a");
});
