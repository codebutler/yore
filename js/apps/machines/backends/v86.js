// v86.js — the v86 (x86) backend. The engine + BIOS are vendored under
// vendor/v86/; OS disk images stream at boot from the v86 CDN `i.copy.sh`
// (sends Access-Control-Allow-Origin: *; its Referer hotlink-guard is bypassed
// by the global no-referrer meta in index.html, so images load under COEP
// require-corp). The documented remote-content exception; see js/apps/wasm4/
// for the same pattern. v86 is plain JS+wasm, so it does NOT use
// emscripten-slot: exclusive = false (multiple VMs may run at once).
import { V86_PROFILES } from "./v86-catalog.js";
import { createV86NetworkStream } from "../../../../vendor/tcpip/tcpip.mjs";
import * as vnet from "../../../vnet/index.js";

// Distinct tap-port MAC per booted v86 guest, in the project's
// 52:54:00:cb:00:NN range (the Linux guest owns :02). Incremented per boot so
// two running VMs never collide on the bridge. Module-level on purpose: it's a
// shared allocation counter for the backend, like vnet's own nextPortId.
let nextMacByte = 0x10;
function nextPortMac() {
  const n = nextMacByte++ & 0xff;
  return `52:54:00:cb:00:${n.toString(16).padStart(2, "0")}`;
}
/** @typedef {import("./backend-types.js").Backend} Backend */
/** @typedef {import("./backend-types.js").VmHandle} VmHandle */

let scriptPromise = null;
function loadV86() {
  return (scriptPromise ??= new Promise((resolve, reject) => {
    if (/** @type {any} */ (window).V86) return resolve();
    const s = document.createElement("script");
    s.src = "vendor/v86/libv86.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("Could not load vendor/v86/libv86.js"));
    document.head.appendChild(s);
  }));
}

/** @type {Backend} */
export const v86Backend = {
  id: "v86",
  label: "v86 (x86 PC)",
  exclusive: false,
  catalog() {
    return V86_PROFILES;
  },
  async boot(container, profile, savedState) {
    await loadV86();
    // v86 needs a screen_container holding a text <div> and a graphical <canvas>.
    const screen = document.createElement("div");
    screen.className = "machines-v86-screen";
    const textDiv = document.createElement("div");
    textDiv.style.whiteSpace = "pre";
    textDiv.style.font = "14px monospace";
    const canvas = document.createElement("canvas");
    screen.append(textDiv, canvas);
    container.appendChild(screen);

    // profile.config is the v86-native options blob (memory_size, vga_memory_size,
    // fda/cdrom/hda/state/filesystem/bzimage/initrd/cmdline/acpi/…) — spread it
    // straight into the V86 constructor. A user snapshot (savedState) overrides
    // any pre-booted `state` in the profile, restored after construction below.
    // Give every guest a NIC so it can attach to the vnet virtual LAN. The
    // catalog carries a per-profile hint as `net_device_type` (e.g. "virtio");
    // default to a ne2k otherwise. We deliberately omit any `relay_url`, so
    // v86 builds the NIC but no built-in relay — frames flow over the
    // createV86NetworkStream bus seam to our gateway instead.
    const { net_device_type, ...restConfig } = /** @type {any} */ (profile.config);
    const emulator = new /** @type {any} */ (window).V86({
      wasm_path: "vendor/v86/v86.wasm",
      bios: { url: "vendor/v86/bios/seabios.bin" },
      vga_bios: { url: "vendor/v86/bios/vgabios.bin" },
      screen_container: screen,
      autostart: !savedState, // restoring? start manually after restore_state (below)
      net_device: { type: net_device_type || "ne2k" },
      ...restConfig,
    });

    if (savedState) {
      const buf = await savedState.arrayBuffer();
      await emulator.restore_state(buf);
      emulator.run();
    }

    // vnet: bridge the guest NIC onto the self-contained virtual LAN, so it
    // leases an IP via DHCP and can ping/be-pinged on 10.0.2.0/24. Bring the
    // LAN up transiently (persist:false) so a VM boot never clobbers the user's
    // saved TCP/IP enabled-preference (owned by the control panel). Best-effort:
    // a vnet failure degrades to "no network", it must never fail the boot.
    /** @type {{ id: string, detach(): void } | null} */
    let netPort = null;
    try {
      const stream = createV86NetworkStream(emulator);
      if (!vnet.isEnabled()) await vnet.enable({ persist: false });
      netPort = vnet.addPort(stream, { mac: nextPortMac() });
    } catch (e) {
      console.warn("[machines] vnet attach failed — guest will have no network:", e);
    }

    // Mouse capture. v86 binds its mouse listeners to `window` and filters them
    // by walking event.target up to the screen container — but our window body
    // is a shadow root, so `target` retargets to the host and the walk never
    // reaches the (shadowed) container, dropping every mouse event. v86's own
    // click-to-capture is gated by that same broken filter, so it never fires.
    // We request pointer lock ourselves on a real in-shadow click: once
    // document.pointerLockElement is set, v86's filter short-circuits to true
    // and relative-mouse guests (KolibriOS, ReactOS, Windows, …) receive the
    // mouse. Esc releases it (browser default), VirtualBox-style.
    screen.addEventListener("mousedown", () => {
      if (!document.pointerLockElement) emulator.lock_mouse();
    });

    /** @type {VmHandle} */
    return {
      pause() {
        emulator.stop();
      },
      resume() {
        emulator.run();
      },
      reset() {
        emulator.restart();
      },
      async saveState() {
        const buf = await emulator.save_state();
        return new Blob([buf]);
      },
      async destroy() {
        try {
          netPort?.detach();
        } catch {}
        try {
          if (document.pointerLockElement) document.exitPointerLock();
        } catch {}
        try {
          emulator.stop();
        } catch {}
        try {
          emulator.destroy?.();
        } catch {}
        screen.remove();
      },
    };
  },
};
