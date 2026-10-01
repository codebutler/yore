// mock.ts — test/screenshot backend. No network, no wasm: paints a static
// "MOCK VM" canvas so Playwright can exercise the manager + VM-window shell
// deterministically. Hidden from the production gallery (see registry.js).
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. The backend composes a retained Canvas and draws through
// its renderer-owned surface; no native node is handed to app code.

import { Canvas, rgbColor } from "../../../sdk/gui/toolkit.ts";
import type { Box } from "../../../sdk/gui/toolkit.ts";
import { mountGuestScreen } from "./screen.ts";
import { createActivityEmitter } from "./device-activity.ts";
import { packDiskOverlay, V86_BLOCK_SIZE } from "../../../sdk/lib/emulator/disk-overlay.ts";
import type { Backend, MachineDeviceKind, VmHandle } from "./backend-types.ts";
import { canvasScene, colorPaint } from "../../../sdk/gui/canvas-surface.ts";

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
  async boot(container: Box, profile, _savedState, _onProgress, diskOverlay): Promise<VmHandle> {
    const cv = new Canvas();
    cv.backing(320, 200);
    const screen = mountGuestScreen(container, cv, { width: 320, height: 200 });

    // Test hook: did Start pass a persisted overlay into boot()?
    const overlaySize = diskOverlay instanceof Blob ? diskOverlay.size : 0;
    (globalThis as { __mockLastDiskOverlaySize?: number }).__mockLastDiskOverlaySize = overlaySize;

    let cdStatus: string | null = null;
    function renderFrame(): void {
      const text = (value: string, y: number) => ({
        type: "text" as const,
        at: [12, y] as [number, number],
        text: value,
        color: colorPaint(rgbColor(51, 255, 102)),
        size: 16,
        family: "mono" as const,
      });
      canvasScene(cv, [
        {
          type: "rectangle",
          origin: [0, 0],
          size: [320, 200],
          fill: colorPaint(rgbColor(0, 0, 0)),
        },
        text(`MOCK VM: ${profile.name}`, 30),
        ...(overlaySize > 0 ? [text(`overlay: ${overlaySize}b`, 50)] : []),
        ...(cdStatus ? [text(cdStatus, 70)] : []),
      ]);
    }
    renderFrame();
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
      display: screen,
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
        cdStatus = `CD inserted: ${image.byteLength} bytes`;
        renderFrame();
      },
      async ejectCd() {
        activity.pulse("cdrom", "cdrom");
        cdStatus = null;
        renderFrame();
      },
      pause() {
        paused = true;
        cv.opacity(0.5);
      },
      resume() {
        paused = false;
        cv.opacity(1);
      },
      reset() {
        cdStatus = null;
        renderFrame();
      },
      async saveState() {
        return new Blob([new Uint8Array([paused ? 1 : 0])]);
      },
      async saveDisk() {
        return mockDiskOverlay();
      },
      async destroy() {
        clearInterval(pulseTimer);
        screen.dispose();
      },
    };
  },
};
