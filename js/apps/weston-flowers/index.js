// js/apps/weston-flowers/index.js — Start-menu launcher for weston-flowers
// (Phase 4b). Mirrors the wl-eyes launcher exactly: a thin shim that routes to
// the Linux app's published launchGuestApp("weston-flowers") intent. The Linux
// app boots the guest kernel on demand, starts waylandproxyd if needed, then
// runs the client — its toplevel surface appears as a cb-window the Greenfield
// compositor maps.
//
// weston-flowers is the REAL upstream weston demo (clients/flower.c on the
// cairo toytoolkit), the first cairo-backed Wayland client on the stack. The
// Linux app (NEVER imported directly — go through loadAppModule) owns the
// kernel lifecycle; this launcher just initiates the chain.

import { loadAppModule, appWindows } from "../../app-registry.js";
import { notify } from "../../notify.js";

export function create() {
  async function show() {
    try {
      const linux = await loadAppModule("linux");
      if (!linux.isVisible?.() && typeof linux.launchGuestApp === "function") {
        notify("Starting Linux and Weston Flowers…", { title: "Weston Flowers", timeout: 8000 });
      }
      await linux.launchGuestApp("weston-flowers");
    } catch (e) {
      console.error("[weston-flowers] launch failed", e);
      notify(`Weston Flowers failed to start — ${e?.message || e}`, { title: "Weston Flowers" });
    }
  }

  function hide() {
    // Guest Wayland windows close via the cb-window × button (asks the guest
    // client to exit; see wayland-compositor.js wireLifecycle). No host-side hide.
  }

  function isVisible() {
    return appWindows("linux").length > 0;
  }

  return { show, hide, isVisible };
}
