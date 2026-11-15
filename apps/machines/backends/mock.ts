import { promiseFrom } from "../../../sdk/std/promise.ts";
// mock.ts — test/screenshot backend. No network, no wasm: paints a static
// "MOCK VM" canvas so Playwright can exercise the manager + VM-window shell
// deterministically. Hidden from the production gallery (see registry.js).
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. The backend composes a retained Canvas and draws through
// its renderer-owned surface; no native node is handed to app code.

import { Box, Canvas, type CanvasPixels, Text } from "../../../sdk/gui/toolkit.ts";
import { Color } from "../../../sdk/std/color.ts";
import { mountGuestScreen } from "./screen.ts";
import { createActivityEmitter } from "./device-activity.ts";
import { packDiskOverlay, V86_BLOCK_SIZE } from "../../../sdk/lib/emulator/disk-overlay.ts";
import type { Backend, MachineDeviceKind, VmHandle } from "./backend-types.ts";
import { blitCanvasPixels } from "../../../sdk/gui/canvas-surface.ts";

const MOCK_WIDTH = 320;
const MOCK_HEIGHT = 200;

/** A flat black framebuffer — this backend has no real guest pixels to draw,
 *  and a canvas can only be painted through a drawing thread (a Wren
 *  program's, or a dedicated painter worker), neither of which a test-only
 *  fixture should pay for. The status text that used to be drawn into the
 *  canvas is a plain overlaid Span instead (see `boot`). */
function blackFrame(): CanvasPixels {
  const data = new Uint8ClampedArray(MOCK_WIDTH * MOCK_HEIGHT * 4);
  for (let i = 0; i < data.length; i += 4) data[i + 3] = 255;
  return { width: MOCK_WIDTH, height: MOCK_HEIGHT, data };
}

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
  boot(container: Box, profile, _savedState, _onProgress, diskOverlay): Promise<VmHandle> {
    return promiseFrom(() => {
      const cv = new Canvas();
      cv.backing(MOCK_WIDTH, MOCK_HEIGHT);
      const frame = blackFrame();
      cv.onResize(() => {
        blitCanvasPixels(cv, frame, 0, 0);
      });
      const screen = mountGuestScreen(container, cv, { width: MOCK_WIDTH, height: MOCK_HEIGHT });

      // The status lines a real guest can't draw for us (no drawing thread):
      // plain text overlaid on the screen, not painted into the canvas.
      const label = new Box()
        .absolute()
        .inset(0)
        .flexCol()
        .pointerEvents("none")
        .padX(12)
        .padY(12)
        .gap(4);
      const nameLine = new Text("")
        .style("inline")
        .foreground(Color.rgb(51, 255, 102))
        .mono();
      const overlayLine = new Text("")
        .style("inline")
        .foreground(Color.rgb(51, 255, 102))
        .mono()
        .hidden();
      const statusLine = new Text("")
        .style("inline")
        .foreground(Color.rgb(51, 255, 102))
        .mono()
        .hidden();
      label.children([nameLine, overlayLine, statusLine]);
      container.child(label);

      // Test hook: did Start pass a persisted overlay into boot()?
      const overlaySize = diskOverlay instanceof Blob ? diskOverlay.size : 0;
      (globalThis as { __mockLastDiskOverlaySize?: number }).__mockLastDiskOverlaySize =
        overlaySize;

      let cdStatus: string | null = null;
      function renderFrame(): void {
        nameLine.text(`MOCK VM: ${profile.name}`);
        overlayLine.text(`overlay: ${String(overlaySize)}b`).hidden(overlaySize <= 0);
        statusLine.text(cdStatus ?? "").hidden(!cdStatus);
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
        const p = pulseKinds[pulseIdx++ % pulseKinds.length];
        if (p === undefined) return;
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
        onActivity: (cb) => {
          activity.onActivity(cb);
        },
        // Removable-media control so tests/screenshots can exercise the CD
        // indicator menu (Insert CD Image… / Eject) without booting a real v86.
        insertCd(image) {
          return promiseFrom(() => {
            activity.pulse("cdrom", "cdrom");
            cdStatus = `CD inserted: ${String(image.byteLength)} bytes`;
            renderFrame();
          });
        },
        ejectCd() {
          return promiseFrom(() => {
            activity.pulse("cdrom", "cdrom");
            cdStatus = null;
            renderFrame();
          });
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
        saveState() {
          return promiseFrom(() => {
            return new Blob([new Uint8Array([paused ? 1 : 0])]);
          });
        },
        saveDisk() {
          return promiseFrom(() => {
            return mockDiskOverlay();
          });
        },
        destroy() {
          return promiseFrom(() => {
            clearInterval(pulseTimer);
            screen.dispose();
            label.dispose();
          });
        },
      };
    });
  },
};
