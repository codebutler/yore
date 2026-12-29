import { promiseFrom } from "../../../sdk/std/promise.ts";
// minivmac.ts — Mini vMac (68k Mac) backend. The engine runs off the main
// thread via sdk/lib/emulator/internal/; this adapter creates the canvas, fetches the
// vendored ROM + disk (or a restored persistent disk), and maps the harness
// handle onto the Machines VmHandle contract.
//
// Persistence: Mini vMac has no RAM snapshot — only the hard disk. Guest
// writes land in the shared disk SAB; saveDisk() returns the whole image
// (a few MB) as the VM's disks/hda overlay. The vendored .dsk stays pristine.
// Legacy VMs that stored the disk under `snapshot` (mislabelled) still boot;
// the next power-off migrates bytes into disks/hda and clears the snapshot.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Canvas owns the mounted element/backing store while the
// engine host paints through the temporary native boundary below.

import type { Box } from "../../../sdk/gui/toolkit.ts";
import { Canvas } from "../../../sdk/gui/toolkit.ts";
import { MINIVMAC_PROFILES } from "./minivmac-catalog.ts";
import { mountGuestScreen } from "./screen.ts";
import { startEngine } from "../../../sdk/lib/emulator.ts";
import { acquireSlot, releaseSlot } from "../../../sdk/lib/emscripten.ts";
import { createActivityEmitter } from "./device-activity.ts";
import { readCatalogAsset } from "./catalog-asset.ts";
import type { Backend, Profile, VmHandle } from "./backend-types.ts";

// The worker resolves import(engineUrl) against its OWN module URL
// (sdk/lib/emulator/internal/), not the document — so a relative path or a
// root-absolute path both 404 under the /pc/ production base path.
// Resolve from THIS module's URL so we get a fully-qualified href that
// works regardless of where the worker lives.
// Four `../` from apps/machines/backends/ reaches the repo root (vendor/ is
// at root, unlike worker-host.js under js/ which is three). Fully-qualified so
// the worker's dynamic import(engineUrl) resolves regardless of page base path.
const ENGINE_URL = new URL("../../../vendor/minivmac/minivmac.mjs", import.meta.url).href;

// The v86 catalog's Profile.config shape (ROM + disk asset URLs) is
// backend-private per backend-types.ts's contract — narrow to what this
// backend reads at the one place it interprets its own config.
interface MinivmacConfig {
  rom: string;
  disk: string;
}

export const minivmacBackend: Backend = {
  id: "minivmac",
  label: "Mini vMac (68k Mac)",
  exclusive: true,
  catalog(): Profile[] {
    return MINIVMAC_PROFILES;
  },
  async boot(
    container: Box,
    profile,
    savedState,
    _onProgress,
    diskOverlay,
    _nvram,
    _vmId,
    signal,
  ): Promise<VmHandle> {
    // Acquire before any await so two near-simultaneous launches can't both pass.
    acquireSlot("minivmac", "Mini vMac");
    try {
      // A Tab stop, so the focus a press asks for lands and keys reach the guest.
      const cv = new Canvas().backing(512, 342).tabIndex(0);
      const screen = mountGuestScreen(container, cv, { width: 512, height: 342 });

      const config = profile.config as unknown as MinivmacConfig;
      const romBytes = await readCatalogAsset(config.rom, signal);
      // Prefer the durable disks/hda overlay; fall back to a legacy snapshot
      // that was actually a full disk image; else the pristine vendored .dsk.
      let diskBytes: Uint8Array;
      if (diskOverlay && diskOverlay.size > 0) {
        diskBytes = new Uint8Array(await diskOverlay.arrayBuffer());
      } else if (savedState && savedState.size > 0) {
        diskBytes = new Uint8Array(await savedState.arrayBuffer());
      } else {
        diskBytes = await readCatalogAsset(config.disk, signal);
      }

      const activity = createActivityEmitter();
      const engine = await startEngine({
        engineUrl: ENGINE_URL,
        canvas: cv,
        romBytes, // Uint8Array — the harness copies into MEMFS / a disk SAB
        diskBytes,
        onDiskActivity: () => {
          activity.pulse("hdd", "root");
        },
      });

      return {
        display: screen,
        // Classic Macs have a single hard disk; no optical drive or NIC here.
        devices: [{ kind: "hdd", id: "root" }],
        onActivity: (cb) => {
          activity.onActivity(cb);
        },
        pause() {
          engine.pause();
        },
        resume() {
          engine.resume();
        },
        reset() {
          engine.reset();
        },
        // No RAM snapshot — only the disk persists (via saveDisk).
        saveState() {
          return promiseFrom(() => {
            return new Blob([]);
          });
        },
        async saveDisk() {
          const bytes = await engine.readDisk(0);
          // readDisk may return a Uint8Array backed by a SharedArrayBuffer;
          // copy into a plain ArrayBuffer so Blob can accept it.
          const plain = bytes ? new Uint8Array(bytes) : new Uint8Array(0);
          return new Blob([plain]);
        },
        async destroy() {
          try {
            await engine.destroy();
          } finally {
            screen.dispose();
            releaseSlot("minivmac");
          }
        },
      };
    } catch (err) {
      releaseSlot("minivmac");
      throw err;
    }
  },
};
