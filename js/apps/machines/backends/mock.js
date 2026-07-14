// mock.js — test/screenshot backend. No network, no wasm: paints a static
// "MOCK VM" canvas so Playwright can exercise the manager + VM-window shell
// deterministically. Hidden from the production gallery (see registry.js).
import { mountGuestScreen } from "./screen.js";

/** @typedef {import("./backend-types.js").Backend} Backend */
/** @typedef {import("./backend-types.js").VmHandle} VmHandle */

/** @type {Backend} */
export const mockBackend = {
  id: "mock",
  label: "Mock",
  exclusive: false,
  catalog() {
    return [
      {
        id: "mock-os",
        name: "Mock OS",
        description: "A fake VM for tests.",
        icon: "px-monitor",
        config: {},
      },
    ];
  },
  async boot(container, profile) {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 200;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("mock backend: 2d canvas context unavailable");
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, 320, 200);
    ctx.fillStyle = "#3f6";
    ctx.font = "16px monospace";
    ctx.fillText(`MOCK VM: ${profile.name}`, 12, 30);
    const screen = mountGuestScreen(container, canvas);
    let paused = false;
    return {
      devices: [{ kind: "hdd" }, { kind: "cdrom" }],
      // Removable-media control so tests/screenshots can exercise the CD
      // indicator menu (Insert CD Image… / Eject) without booting a real v86.
      insertCd(image) {
        ctx.fillStyle = "#3f6";
        ctx.fillText(`CD inserted: ${image.byteLength} bytes`, 12, 60);
      },
      ejectCd() {
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 50, 320, 20);
      },
      pause() {
        paused = true;
        canvas.style.opacity = "0.5";
      },
      resume() {
        paused = false;
        canvas.style.opacity = "1";
      },
      reset() {
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, 320, 200);
        ctx.fillStyle = "#3f6";
        ctx.fillText(`MOCK VM: ${profile.name}`, 12, 30);
      },
      async saveState() {
        return new Blob([new Uint8Array([paused ? 1 : 0])]);
      },
      async destroy() {
        screen.remove();
      },
    };
  },
};
