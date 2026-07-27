// basiliskii.ts — Basilisk II (68k Mac II / Quadra) backend. Engine runs off
// the main thread via js/wasm-worker/basilisk-*.ts. Persistence is disk-only
// (CBHD dirty blocks); saveState() returns an empty Blob.
//
// DOM-typed driver: checked by tsconfig.drivers.json.

import { createEl, wrapUnknown } from "../../../../sdk/platform/dom.ts";
import { BASILISKII_PROFILES } from "./basiliskii-catalog.ts";
import { mountGuestScreen } from "./screen.ts";
import { startBasiliskEngine } from "../../../wasm-worker/basilisk-host.ts";
import { DISK_BLOCK_SIZE } from "../../../wasm-worker/basilisk-protocol.ts";
import { acquireSlot, releaseSlot } from "../../../emscripten-slot.ts";
import { createActivityEmitter } from "./device-activity.ts";
import { applyDiskOverlay, packDiskOverlay } from "../disk-overlay.ts";
import type { Backend, Profile, VmHandle } from "./backend-types.ts";

const ENGINE_URL = new URL("../../../../vendor/basiliskii/BasiliskII.mjs", import.meta.url).href;

interface BasiliskConfig {
  rom: string;
  disk: string;
  infiniteHd?: string;
  ramsize: number;
  screen: [number, number];
}

async function bytesOf(url: string): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Failed to load ${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

export const basiliskiiBackend: Backend = {
  id: "basiliskii",
  label: "Basilisk II (68k Mac)",
  exclusive: true,
  catalog(): Profile[] {
    return BASILISKII_PROFILES;
  },
  async boot(container: unknown, profile, savedState, _onProgress, diskOverlay): Promise<VmHandle> {
    acquireSlot("basiliskii", "Basilisk II");
    try {
      const host = wrapUnknown(container);
      const config = profile.config as unknown as BasiliskConfig;
      const [sw, sh] = config.screen ?? [640, 480];

      const cv = createEl("canvas");
      cv.attr("width", String(sw));
      cv.attr("height", String(sh));
      const screen = mountGuestScreen(host.raw as HTMLElement, cv.raw as HTMLCanvasElement);

      const romBytes = await bytesOf(config.rom);
      let diskBytes: Uint8Array;
      if (diskOverlay && diskOverlay.size > 0) {
        const base = await bytesOf(config.disk);
        const overlayBytes = new Uint8Array(await diskOverlay.arrayBuffer());
        try {
          diskBytes = applyDiskOverlay(base, overlayBytes);
        } catch (e) {
          console.warn("[machines] basiliskii disk overlay ignored:", e);
          diskBytes = base;
        }
      } else if (savedState && savedState.size > 0) {
        // Legacy: treat a non-empty snapshot as a full disk image.
        diskBytes = new Uint8Array(await savedState.arrayBuffer());
      } else {
        diskBytes = await bytesOf(config.disk);
      }

      const extraDisks: Array<{ name: string; bytes: Uint8Array }> = [];
      if (config.infiniteHd) {
        extraDisks.push({
          name: "/Infinite HD",
          bytes: await bytesOf(config.infiniteHd),
        });
      }

      const activity = createActivityEmitter();
      const engine = await startBasiliskEngine({
        engineUrl: ENGINE_URL,
        canvas: cv.raw as HTMLCanvasElement,
        romBytes,
        diskBytes,
        extraDisks,
        ramsize: config.ramsize,
        screenW: sw,
        screenH: sh,
        onDiskActivity: () => activity.pulse("hdd", "root"),
      });

      return {
        devices: [{ kind: "hdd", id: "root" }],
        onActivity: (cb) => activity.onActivity(cb),
        pause() {
          engine.pause();
        },
        resume() {
          engine.resume();
        },
        reset() {
          engine.reset();
        },
        async saveState() {
          return new Blob([]);
        },
        async saveDisk() {
          const blocks = engine.readDirtyBlocks();
          if (!blocks.length) return new Blob([]);
          const packed = packDiskOverlay(blocks, DISK_BLOCK_SIZE);
          return new Blob([new Uint8Array(packed)]);
        },
        async destroy() {
          engine.destroy();
          screen.remove();
          releaseSlot("basiliskii");
        },
      };
    } catch (err) {
      releaseSlot("basiliskii");
      throw err;
    }
  },
};
