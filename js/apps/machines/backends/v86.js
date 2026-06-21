// v86.js — the v86 (x86) backend. The engine + BIOS are vendored under
// vendor/v86/; OS disk images are fetched at boot from the copy/images repo
// via raw.githubusercontent.com (COEP-safe) — the documented remote-content
// exception; see js/apps/wasm4/ for the same pattern. v86 is plain JS+wasm,
// so it does NOT use emscripten-slot:
// exclusive = false (multiple VMs may run at once).
import { V86_PROFILES } from "./v86-catalog.js";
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

// Map a catalog image descriptor to v86's image-config key.
function imageConfig(image) {
  const desc = { url: image.url, async: image.async ?? image.kind === "hda" };
  if (image.size != null) desc.size = image.size;
  return { [image.kind]: desc };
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

    const c = profile.config;
    const emulator = new /** @type {any} */ (window).V86({
      wasm_path: "vendor/v86/v86.wasm",
      bios: { url: "vendor/v86/bios/seabios.bin" },
      vga_bios: { url: "vendor/v86/bios/vgabios.bin" },
      screen_container: screen,
      memory_size: c.memory_size,
      vga_memory_size: c.vga_memory_size,
      boot_order: c.boot === "fda" ? 0x123 : undefined,
      autostart: !savedState, // restoring? start manually after restore_state (below)
      ...imageConfig(c.image),
    });

    if (savedState) {
      const buf = await savedState.arrayBuffer();
      await emulator.restore_state(buf);
      emulator.run();
    }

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
