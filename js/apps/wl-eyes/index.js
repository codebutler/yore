// js/apps/wl-eyes/index.js — Start-menu launcher for wl-eyes (Phase 4 M2).
//
// This is a thin shim that routes to the Linux app's published
// launchGuestApp("wl-eyes") intent. The Linux app boots the guest kernel
// on demand, starts waylandproxyd if needed, then runs the client — its
// toplevel surfaces appear as cb-windows the Greenfield compositor maps.
//
// The Linux app (NEVER imported directly here — go through loadAppModule)
// owns the kernel lifecycle. This launcher just initiates the chain.
// isVisible() reflects whether any compositor-mapped linux cb-window exists.

import { loadAppModule, appWindows } from "../../app-registry.js";
import { notify } from "../../notify.js";

export function create() {
  // show() is called by openApp("wl-eyes") → Start menu → any launcher.
  // It delegates to the Linux app's published intent. The Linux app's
  // launchGuestApp(cmd) already:
  //   1. calls ensureTray() (installs the tray, keeps the linux app alive)
  //   2. calls kernel.launchGuestApp(cmd) → ensureWaylandProxy() →
  //      ensureBooted() → boots the kernel if not already running
  //   3. runs the guest client; the compositor maps its surfaces as cb-windows
  // All idempotent and safe from a cold start.
  async function show() {
    try {
      const linux = await loadAppModule("linux");
      // Surface a brief "starting" toast on first cold boot so the user
      // knows something is happening during the 30-90s kernel boot.
      if (!linux.isVisible?.() && typeof linux.launchGuestApp === "function") {
        notify("Starting Linux and Wayland Eyes…", { title: "Wayland Eyes", timeout: 8000 });
      }
      await linux.launchGuestApp("wl-eyes");
    } catch (e) {
      console.error("[wl-eyes] launch failed", e);
      notify(`Wayland Eyes failed to start — ${e?.message || e}`, { title: "Wayland Eyes" });
    }
  }

  function hide() {
    // Closing a guest Wayland window is done via the cb-window's × button,
    // which asks the guest client to exit (see wayland-compositor.js wireLifecycle).
    // There is no "hide" for a guest app — nothing to do here.
  }

  // isVisible returns true if the Linux app has at least one compositor-mapped
  // surface window open (app:"linux" cb-windows are the guest Wayland surfaces).
  function isVisible() {
    return appWindows("linux").length > 0;
  }

  return { show, hide, isVisible };
}
