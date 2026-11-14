import { promiseFrom } from "../../../sdk/std/promise.ts";
// basiliskii.ts — Basilisk II (68k Mac II / Quadra) backend. Engine runs off
// the main thread via js/wasm-worker/basilisk-*.ts. Persistence is disk-only
// (CBHD dirty blocks); saveState() returns an empty Blob.
//
// Wired: ethernet→vnet (SAB RX ring), ExtFS↔/Home/Documents (seed+flush),
// audio (s16le via audio-bridge), CD-ROM insertCd/ejectCd, clipboard.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Canvas owns the mounted element/backing store while the
// Basilisk host paints through the temporary native boundary below.

import type { Box } from "../../../sdk/gui/toolkit.ts";
import { Canvas } from "../../../sdk/gui/toolkit.ts";
import { BASILISKII_PROFILES } from "./basiliskii-catalog.ts";
import { mountGuestScreen } from "./screen.ts";
import { startBasiliskEngine } from "../../../sdk/lib/emulator/internal/basilisk-host.ts";
import { DISK_BLOCK_SIZE } from "../../../sdk/lib/emulator/internal/basilisk-protocol.ts";
import { collectExtfsSeed } from "../../../sdk/lib/emulator/internal/basilisk-extfs-seed.ts";
import { acquireSlot, releaseSlot } from "../../../sdk/lib/emscripten.ts";
import { createActivityEmitter } from "./device-activity.ts";
import { applyDiskOverlay, packDiskOverlay } from "../../../sdk/lib/emulator/disk-overlay.ts";
import { createNetBridge } from "./v86-net-bridge.ts";
import { createV86NetworkStream } from "../../../vendor/tcpip/tcpip.mjs";
import * as vnet from "../../../sdk/system/vnet.ts";
import { registerVmName } from "../../../sdk/system/vnet/internal/vm-names.ts";
import {
  list as vfsList,
  readBlob,
  write as vfsWrite,
  mkdir as vfsMkdir,
} from "../../../sdk/system/files.ts";
import { ensureAudio } from "../../../sdk/platform/audio.ts";
import {
  getClipboardText as getPcClipboardText,
  readSystemClipboard,
} from "../../../sdk/system/clipboard.ts";
import type { Backend, MachineDevice, Profile, VmHandle } from "./backend-types.ts";
import { readCatalogAsset } from "./catalog-asset.ts";
import { createBackendLifetime, runBackendCleanup } from "./backend-lifetime.ts";

const ENGINE_URL = new URL("../../../vendor/basiliskii/BasiliskII.mjs", import.meta.url).href;
const EXTFS_ROOT = "/Home/Documents";

// Distinct tap-port MAC per booted Basilisk guest (52:54:00:cb:b2:NN).
let nextMacByte = 0xb0;
function nextPortMac(): string {
  const n = nextMacByte++ & 0xff;
  return `52:54:00:cb:b2:${n.toString(16).padStart(2, "0")}`;
}

interface BasiliskConfig {
  rom: string;
  disk: string;
  infiniteHd?: string;
  ramsize: number;
  screen?: [number, number];
}

async function seedExtfsFromHome(): Promise<Array<{ relPath: string; bytes: Uint8Array }>> {
  try {
    return await collectExtfsSeed(
      EXTFS_ROOT,
      async (path) => {
        const entries = await vfsList(path);
        return entries.flatMap((e) => {
          if (!e.path) return [];
          return [
            {
              path: e.path,
              type: e.type === "folder" ? ("folder" as const) : ("file" as const),
              name: e.name ?? e.path.split("/").pop(),
            },
          ];
        });
      },
      async (path) => {
        try {
          const blob = await readBlob(path);
          return new Uint8Array(await blob.arrayBuffer());
        } catch {
          return null;
        }
      },
    );
  } catch (e) {
    console.warn("[machines] basiliskii ExtFS seed skipped:", e);
    return [];
  }
}

async function flushExtfsToHome(
  files: Array<{ relPath: string; bytes: Uint8Array }>,
): Promise<void> {
  for (const f of files) {
    const parts = f.relPath.split("/").filter(Boolean);
    if (!parts.length) continue;
    let dir = EXTFS_ROOT;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = `${dir}/${parts[i]}`;
      try {
        await vfsMkdir(dir);
      } catch {
        /* exists */
      }
    }
    const path = `${EXTFS_ROOT}/${f.relPath}`;
    const copy = f.bytes.buffer.slice(
      f.bytes.byteOffset,
      f.bytes.byteOffset + f.bytes.byteLength,
    ) as ArrayBuffer;
    const blob = new Blob([copy]);
    try {
      await vfsWrite(path, {
        type: "file",
        blob,
        mime: "application/octet-stream",
        size: blob.size,
        origName: parts[parts.length - 1],
        versioning: false,
      });
    } catch (e) {
      console.warn("[machines] basiliskii ExtFS flush failed:", path, e);
    }
  }
}

export const basiliskiiBackend: Backend = {
  id: "basiliskii",
  label: "Basilisk II (68k Mac)",
  exclusive: true,
  catalog(): Profile[] {
    return BASILISKII_PROFILES;
  },
  async boot(container: Box, profile, savedState, _onProgress, diskOverlay): Promise<VmHandle> {
    acquireSlot("basiliskii", "Basilisk II");
    const lifetime = createBackendLifetime();
    let mountedScreen: ReturnType<typeof mountGuestScreen> | null = null;
    let engine: Awaited<ReturnType<typeof startBasiliskEngine>> | null = null;
    let netPort: { id: string; detach(): void } | null = null;
    let unregisterVmDns: (() => void) | null = null;
    const cleanup = () =>
      runBackendCleanup([
        () => {
          unregisterVmDns?.();
          unregisterVmDns = null;
        },
        () => {
          try {
            netPort?.detach();
          } finally {
            netPort = null;
          }
        },
        async () => {
          let files: Awaited<ReturnType<NonNullable<typeof engine>["destroy"]>> = [];
          try {
            if (engine) files = await engine.destroy();
          } finally {
            engine = null;
          }
          if (files.length) await flushExtfsToHome(files);
        },
        () => {
          mountedScreen?.dispose();
        },
        () => {
          releaseSlot("basiliskii");
        },
      ]);
    try {
      const config = profile.config as unknown as BasiliskConfig;
      const [sw, sh] = config.screen ?? [640, 480];

      const canvas = new Canvas().backing(sw, sh);
      const screen = mountGuestScreen(container, canvas, { width: sw, height: sh });
      mountedScreen = screen;

      const romBytes = await readCatalogAsset(config.rom);
      let diskBytes: Uint8Array;
      if (diskOverlay && diskOverlay.size > 0) {
        const base = await readCatalogAsset(config.disk);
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
        diskBytes = await readCatalogAsset(config.disk);
      }

      const extraDisks: Array<{ name: string; bytes: Uint8Array }> = [];
      if (config.infiniteHd) {
        extraDisks.push({
          name: "/Infinite HD",
          bytes: await readCatalogAsset(config.infiniteHd),
        });
      }

      const extfsSeed = await seedExtfsFromHome();
      const activity = createActivityEmitter();

      // vnet: guest→host frames arrive as onNetSend; host→guest goes into the
      // ether SAB ring via receiveEthernet (createNetBridge's postMessage RX
      // path can't wake the blocked emul thread — we intercept bus.send).
      const netBridge = createNetBridge(
        {
          postMessage: (m: unknown) => {
            if (!lifetime.isActive()) return;
            const msg = m as { type?: string; frame?: Uint8Array };
            if (msg.type === "net-recv" && msg.frame) {
              engine?.receiveEthernet(msg.frame);
            }
          },
        },
        () => {
          activity.pulse("network");
        },
      );

      engine = await startBasiliskEngine({
        engineUrl: ENGINE_URL,
        canvas,
        romBytes,
        diskBytes,
        extraDisks,
        extfsSeed,
        ramsize: config.ramsize,
        screenW: sw,
        screenH: sh,
        onDiskActivity: (kind, id) => {
          if (!lifetime.isActive()) return;
          if (kind === "cdrom") activity.pulse("cdrom", id ?? "cdrom0");
          else activity.pulse("hdd", id ?? "root");
        },
        onNetSend: (frame) => {
          if (lifetime.isActive()) netBridge.deliver(frame);
        },
        onAudioActivity: () => {
          if (lifetime.isActive()) activity.pulse("audio");
        },
      });

      let netMac: string | null = null;
      try {
        const stream = createV86NetworkStream(netBridge.netShim);
        if (!vnet.isEnabled()) await vnet.enable({ persist: false });
        netMac = nextPortMac();
        netPort = vnet.addPort(stream, { mac: netMac });
        // VM DNS label (plan L6): <label>.<host>-<key>.<zone> resolves to this
        // guest's learned address; unregistered at destroy().
        unregisterVmDns = registerVmName(profile.name, { portId: netPort.id });
      } catch (e) {
        console.warn("[machines] basiliskii vnet attach failed — guest will have no network:", e);
      }

      // Clipboard + audio unlock on canvas gesture.
      // Never call navigator.clipboard.readText() from the click path — in
      // Chromium that IPC regularly stalls the page for 1–3s (even when
      // fire-and-forget) and destroys double-click timing. Push the sync
      // pc mirror on click; refresh the OS clipboard only on focus, off the
      // pointer path.
      let lastClip = getPcClipboardText() || "";
      let audioUnlocked = false;
      const pushClip = (text: string) => {
        if (!lifetime.isActive() || !text || text === lastClip) return;
        lastClip = text;
        engine?.pushClipboard(text);
      };
      const refreshOsClipboard = () => {
        if (!lifetime.isActive()) return;
        lifetime.own(
          readSystemClipboard().then((text) => {
            pushClip(text || "");
          }),
        );
      };
      const onCanvasGesture = () => {
        if (!lifetime.isActive()) return;
        pushClip(getPcClipboardText() || "");
        if (!audioUnlocked) {
          audioUnlocked = true;
          lifetime.own(
            (async () => {
              ensureAudio();
              // The original await of this synchronous initializer yielded once.
              await Promise.resolve();
              if (lifetime.isActive()) engine?.markAudioRunning();
            })(),
          );
        }
      };
      canvas.onPointerPress(() => {
        onCanvasGesture();
      });
      canvas.onFocusChange((focused) => {
        if (focused) refreshOsClipboard();
      });

      const devices: MachineDevice[] = [
        { kind: "hdd", id: "root", label: "System 7.5 HD" },
        { kind: "cdrom", id: "cdrom0", label: "CD-ROM" },
        { kind: "audio", label: "Mac sound (22 kHz s16)" },
      ];
      if (netPort) devices.push({ kind: "network", label: "Ethernet (vnet)" });

      return {
        display: screen,
        devices,
        // vnet attachment for the manager's per-VM Network section (plan L9).
        net: netPort && netMac ? { portId: netPort.id, mac: netMac } : null,
        onActivity: (cb) => {
          activity.onActivity(cb);
        },
        pause() {
          engine?.pause();
        },
        resume() {
          engine?.resume();
        },
        reset() {
          engine?.reset();
        },
        async insertCd(image) {
          const activeEngine = engine;
          if (!lifetime.isActive() || !activeEngine)
            throw new TypeError("Basilisk II engine has been destroyed");
          await lifetime.returned(activeEngine.insertCd(image));
        },
        async ejectCd() {
          const activeEngine = engine;
          if (!lifetime.isActive() || !activeEngine)
            throw new TypeError("Basilisk II engine has been destroyed");
          await lifetime.returned(activeEngine.ejectCd());
        },
        saveState() {
          return promiseFrom(() => {
            return new Blob([]);
          });
        },
        saveDisk() {
          return promiseFrom(() => {
            const activeEngine = engine;
            if (!lifetime.isActive() || !activeEngine)
              throw new TypeError("Basilisk II engine has been destroyed");
            const blocks = activeEngine.readDirtyBlocks();
            if (!blocks.length) return new Blob([]);
            const packed = packDiskOverlay(blocks, DISK_BLOCK_SIZE);
            return new Blob([new Uint8Array(packed)]);
          });
        },
        destroy() {
          return lifetime.close(cleanup);
        },
      };
    } catch (err) {
      try {
        await lifetime.close(cleanup);
      } catch (failure) {
        if (failure !== err)
          throw new AggregateError([err, failure], "Basilisk II boot and cleanup failed");
      }
      throw err;
    }
  },
};
