// basiliskii.ts — Basilisk II (68k Mac II / Quadra) backend. Engine runs off
// the main thread via sdk/lib/emulator/internal/basilisk-*.ts. Persistence is
// the disk (CBHD dirty blocks) and parameter RAM (saveNvram); saveState()
// returns an empty Blob.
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
import { bootDiskImage, packDiskOverlay } from "../../../sdk/lib/emulator/disk-overlay.ts";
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
import { machineEthernetAddress, parseEthernetAddress } from "./ethernet-address.ts";

const ENGINE_URL = new URL("../../../vendor/basiliskii/BasiliskII.mjs", import.meta.url).href;
const EXTFS_ROOT = "/Home/Documents";

interface BasiliskConfig {
  rom: string;
  disk: string;
  /** CBHD of blocks a new machine (no saved overlay) boots on top of `disk`
   *  (disk-overlay.ts bootDiskImage); the first save keeps them. */
  diskLayer?: string;
  infiniteHd?: string;
  ramsize: number;
  screen: [number, number];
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
  async boot(
    container: Box,
    profile,
    savedState,
    _onProgress,
    diskOverlay,
    nvram,
    vmId,
  ): Promise<VmHandle> {
    acquireSlot("basiliskii", "Basilisk II");
    try {
      const config = profile.config as unknown as BasiliskConfig;
      const [sw, sh] = config.screen ?? [640, 480];

      // A Tab stop, as v86 and QEMU's screens are: the host focuses the canvas
      // on a press, and an unfocusable canvas left the keyboard on the page,
      // so no key reached the guest.
      const canvas = new Canvas().backing(sw, sh).tabIndex(0);
      const screen = mountGuestScreen(container, canvas, { width: sw, height: sh });

      const romBytes = await readCatalogAsset(config.rom);
      let diskBytes: Uint8Array;
      let restoredBlocks: { indices: number[]; blockSize: number } | undefined;
      const base = await readCatalogAsset(config.disk);
      if (savedState && savedState.size > 0 && !(diskOverlay && diskOverlay.size > 0)) {
        // Legacy: treat a non-empty snapshot as a full disk image.
        diskBytes = new Uint8Array(await savedState.arrayBuffer());
      } else {
        // Base + the machine's own overlay, or the profile's first-boot layer
        // when it has none (disk-overlay.ts bootDiskImage). Either way the
        // next save must still carry those blocks: it replaces the overlay.
        const overlay =
          diskOverlay && diskOverlay.size > 0
            ? new Uint8Array(await diskOverlay.arrayBuffer())
            : null;
        const layer = config.diskLayer ? await readCatalogAsset(config.diskLayer) : null;
        const boot = bootDiskImage(base, overlay, layer);
        diskBytes = boot.disk;
        if (boot.carry.length) restoredBlocks = { indices: boot.carry, blockSize: boot.blockSize };
      }

      const extraDisks: Array<{ name: string; bytes: Uint8Array }> = [];
      if (config.infiniteHd) {
        extraDisks.push({
          name: "/Infinite HD",
          bytes: await readCatalogAsset(config.infiniteHd),
        });
      }

      const extfsSeed = await seedExtfsFromHome();
      // Parameter RAM from the last session; the host ignores anything that
      // is not a whole, signed XPRAM image (basilisk-xpram.ts).
      const xpram = nvram && nvram.size > 0 ? new Uint8Array(await nvram.arrayBuffer()) : null;
      const activity = createActivityEmitter();
      // The machine's own Ethernet address, the same every boot
      // (ethernet-address.ts). It is both what the guest transmits from and
      // the vnet port's label, so status, the reach policy and the guest's
      // frames all name one address. A caller with no VM id gets a fresh one.
      const etherMac = machineEthernetAddress(vmId ?? crypto.randomUUID());

      // vnet: guest→host frames arrive as onNetSend; host→guest goes into the
      // ether SAB ring via receiveEthernet (createNetBridge's postMessage RX
      // path can't wake the blocked emul thread — we intercept bus.send).
      const netBridge = createNetBridge(
        {
          postMessage: (m: unknown) => {
            const msg = m as { type?: string; frame?: Uint8Array };
            if (msg.type === "net-recv" && msg.frame) {
              engine?.receiveEthernet(msg.frame);
            }
          },
        },
        () => activity.pulse("network"),
      );

      let engine: Awaited<ReturnType<typeof startBasiliskEngine>> | null = null;
      engine = await startBasiliskEngine({
        engineUrl: ENGINE_URL,
        canvas,
        romBytes,
        diskBytes,
        restoredBlocks,
        extraDisks,
        extfsSeed,
        xpram,
        etherAddress: parseEthernetAddress(etherMac),
        ramsize: config.ramsize,
        screenW: sw,
        screenH: sh,
        onDiskActivity: (kind, id) => {
          if (kind === "cdrom") activity.pulse("cdrom", id ?? "cdrom0");
          else activity.pulse("hdd", id ?? "root");
        },
        onNetSend: (frame) => netBridge.deliver(frame),
        onAudioActivity: () => activity.pulse("audio"),
      });

      let netPort: { id: string; detach(): void } | null = null;
      let netMac: string | null = null;
      let unregisterVmDns: (() => void) | null = null;
      try {
        const stream = createV86NetworkStream(netBridge.netShim);
        if (!vnet.isEnabled()) await vnet.enable({ persist: false });
        netMac = etherMac;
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
        if (!text || text === lastClip) return;
        lastClip = text;
        engine?.pushClipboard(text);
      };
      const refreshOsClipboard = () => {
        readSystemClipboard().then((text) => pushClip(text || ""));
      };
      const onCanvasGesture = () => {
        pushClip(getPcClipboardText() || "");
        if (!audioUnlocked) {
          audioUnlocked = true;
          void (async () => {
            await ensureAudio();
            engine?.markAudioRunning();
          })();
        }
      };
      canvas.onPointerPress(() => onCanvasGesture());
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
        onActivity: (cb) => activity.onActivity(cb),
        onPowerOff(cb) {
          engine?.onStopped(({ reason, failed }) => cb({ reason, error: failed }));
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
          await engine!.insertCd(image);
        },
        async ejectCd() {
          await engine!.ejectCd();
        },
        async saveState() {
          return new Blob([]);
        },
        async saveDisk() {
          const blocks = engine!.readDirtyBlocks();
          if (!blocks.length) return new Blob([]);
          const packed = packDiskOverlay(blocks, DISK_BLOCK_SIZE);
          return new Blob([new Uint8Array(packed)]);
        },
        async saveNvram() {
          const xp = engine?.readXpram();
          return xp ? new Blob([new Uint8Array(xp)]) : new Blob([]);
        },
        async destroy() {
          unregisterVmDns?.();
          netPort?.detach();
          netPort = null;
          const files = (await engine?.destroy()) ?? [];
          engine = null;
          if (files.length) await flushExtfsToHome(files);
          screen.dispose();
          releaseSlot("basiliskii");
        },
      };
    } catch (err) {
      releaseSlot("basiliskii");
      throw err;
    }
  },
};
