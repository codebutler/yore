// mock.ts — test/screenshot backend. No network, no wasm: paints a static
// "MOCK VM" canvas so Playwright can exercise the manager + VM-window shell
// deterministically. Hidden from the production gallery (see registry.js).
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. `container` (the boot() handout) stays an opaque
// `Host` — `screen.ts`'s `mountGuestScreen` does the one unavoidable
// `.mount()` call. The canvas itself is `sdk/platform/canvas.ts`'s `CanvasEl`
// (this backend draws directly with `ctx()`, never hands the element to code
// that would call `getContext` on it a second time, so transferring control
// offscreen is safe here — unlike minivmac/basiliskii, which hand their
// canvas to `js/wasm-worker/`'s own `getContext` call).

import { createCanvas } from "../../../../sdk/platform/canvas.ts";
import { mountGuestScreen } from "./screen.ts";
import { createActivityEmitter } from "./device-activity.ts";
import { packDiskOverlay, V86_BLOCK_SIZE } from "../disk-overlay.ts";
import type { Backend, MachineDeviceKind, VmHandle } from "./backend-types.ts";
import type { Host } from "../../../../sdk/platform/dom.ts";

/** Deterministic one-block CBHD so pagehide / Power Off persistence is testable. */
function mockDiskOverlay(): Blob {
  const data = new Uint8Array(V86_BLOCK_SIZE);
  data.fill(0xab);
  const packed = packDiskOverlay([{ index: 0, data }], V86_BLOCK_SIZE);
  const copy = new Uint8Array(packed.byteLength);
  copy.set(packed);
  return new Blob([copy]);
}

export const mockBackend: Backend = {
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
  async boot(container: Host, profile, _savedState, _onProgress, diskOverlay): Promise<VmHandle> {
    const cv = createCanvas();
    cv.setBacking(320, 200);

    // Test hook: did Start pass a persisted overlay into boot()?
    const overlaySize = diskOverlay instanceof Blob ? diskOverlay.size : 0;
    (globalThis as { __mockLastDiskOverlaySize?: number }).__mockLastDiskOverlaySize = overlaySize;

    const ctx = cv.ctx();
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, 320, 200);
    ctx.fillStyle = "#3f6";
    ctx.font = "16px monospace";
    ctx.fillText(`MOCK VM: ${profile.name}`, 12, 30);
    if (overlaySize > 0) ctx.fillText(`overlay: ${overlaySize}b`, 12, 50);

    const screen = mountGuestScreen(container, cv.el);
    let paused = false;
    // Cycle device LEDs so screenshots/tests can exercise the activity flash
    // without a real guest. Destroy clears the timer.
    const activity = createActivityEmitter();
    const pulseKinds: { kind: MachineDeviceKind; id?: string }[] = [
      { kind: "hdd", id: "root" },
      { kind: "cdrom", id: "cdrom" },
      { kind: "audio" },
      { kind: "network" },
    ];
    let pulseIdx = 0;
    const pulseTimer = setInterval(() => {
      if (paused) return;
      const p = pulseKinds[pulseIdx++ % pulseKinds.length]!;
      activity.pulse(p.kind, p.id);
    }, 350);
    return {
      devices: [
        { kind: "hdd", id: "root" },
        { kind: "cdrom", id: "cdrom" },
        { kind: "audio" },
        { kind: "network" },
      ],
      onActivity: (cb) => activity.onActivity(cb),
      // Removable-media control so tests/screenshots can exercise the CD
      // indicator menu (Insert CD Image… / Eject) without booting a real v86.
      async insertCd(image) {
        activity.pulse("cdrom", "cdrom");
        ctx.fillStyle = "#3f6";
        ctx.fillText(`CD inserted: ${image.byteLength} bytes`, 12, 60);
      },
      async ejectCd() {
        activity.pulse("cdrom", "cdrom");
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 50, 320, 20);
      },
      pause() {
        paused = true;
        cv.el.style.setProperty("opacity", "0.5");
      },
      resume() {
        paused = false;
        cv.el.style.setProperty("opacity", "1");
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
      async saveDisk() {
        return mockDiskOverlay();
      },
      async destroy() {
        clearInterval(pulseTimer);
        screen.remove();
      },
    };
  },
};
