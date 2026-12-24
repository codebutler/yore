import { promiseFrom } from "../../../sdk/std/promise.ts";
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
import { startBasiliskEngine, type BasiliskExtfsFile } from "../../../sdk/lib/emulator/basilisk.ts";
import { DISK_BLOCK_SIZE } from "../../../sdk/lib/emulator/basilisk.ts";
import {
  EXTFS_HIDDEN_FOLDER,
  collectExtfsSeed,
  finderFields,
  foldExtfsFiles,
  foldExtfsFolders,
  keepsFinderInfo,
  mergeExtfsSeeds,
  type ExtfsDocument,
  type MacFinderInfo,
} from "../../../sdk/lib/emulator/basilisk.ts";
import { acquireSlot, releaseSlot } from "../../../sdk/lib/emscripten.ts";
import { createActivityEmitter } from "./device-activity.ts";
import { readClipboardForGuest } from "../../../sdk/lib/emulator/clipboard.ts";
import { bootDiskImage, packDiskOverlay } from "../../../sdk/lib/emulator/disk-overlay.ts";
import { createNetBridge } from "./v86-net-bridge.ts";
import { createV86NetworkStream } from "../../../vendor/tcpip/tcpip.mjs";
import * as vnet from "../../../sdk/system/vnet.ts";
import { machineHost, type MachineWire } from "../../../sdk/lib/emulator/machines.ts";
import { registerVmName } from "../../../sdk/system/vnet/guests.ts";
import {
  exists as vfsExists,
  list as vfsList,
  mkdir as vfsMkdir,
  move as vfsMove,
  patch as vfsPatch,
  readBlob,
  readFork,
  remove as vfsRemove,
  stat as vfsStat,
  write as vfsWrite,
  type FileRecord,
  folder as namedFolder,
} from "../../../sdk/system/files.ts";
import { keepFiles } from "../../../sdk/system/emulated/keep.ts";
import { ensureAudio } from "../../../sdk/system/audio/device.ts";
import { getClipboardText as getPcClipboardText } from "../../../sdk/system/clipboard.ts";
import type { Backend, MachineDevice, Profile, VmHandle } from "./backend-types.ts";
import { ensureDisc } from "../../../sdk/system/packages.ts";
import { readCatalogAsset } from "./catalog-asset.ts";
import { createBackendLifetime, runBackendCleanup, unlessAborted } from "./backend-lifetime.ts";
import {
  machineAppleTalkNodeHint,
  machineEthernetAddress,
  parseEthernetAddress,
} from "./ethernet-address.ts";

const ENGINE_URL = new URL("../../../vendor/basiliskii/BasiliskII.mjs", import.meta.url).href;

interface BasiliskConfig {
  rom: string;
  diskPackage: string;
  disk: string;
  /** CBHD of blocks a new machine (no saved overlay) boots on top of `disk`
   *  (disk-overlay.ts bootDiskImage); the first save keeps them. */
  diskLayer?: string;
  infiniteHd?: string;
  ramsize: number;
  screen?: [number, number];
}

/** Where the Mac's invisible files are kept between boots (a hidden folder:
 *  out of Filer's and AppleShare's listings). basilisk-extfs-seed.ts. */
const extfsHiddenRoot = () => `${namedFolder("documents")}/${EXTFS_HIDDEN_FOLDER}`;

/** The Mac fields a listed record carries (FileEntry does not type them). */
interface MacFields {
  macType?: unknown;
  macCreator?: unknown;
  finderFlags?: unknown;
}

function finderOf(entry: MacFields): MacFinderInfo | null {
  const { macType, macCreator, finderFlags } = entry;
  if (typeof macType !== "string" && typeof finderFlags !== "number") return null;
  return {
    macType: typeof macType === "string" ? macType : "",
    macCreator: typeof macCreator === "string" ? macCreator : "",
    finderFlags: typeof finderFlags === "number" ? finderFlags : 0,
  };
}

async function bytesOf(blob: Blob | null | undefined): Promise<Uint8Array | null> {
  return blob instanceof Blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

async function collectExtfsTree(root: string, skip?: (path: string) => boolean) {
  return collectExtfsSeed(
    root,
    async (path) => {
      const entries = await vfsList(path);
      return entries.flatMap((e) => {
        if (!e.path) return [];
        return [
          {
            path: e.path,
            type: e.type === "folder" ? ("folder" as const) : ("file" as const),
            name: e.name ?? e.path.split("/").pop(),
            finder: finderOf(e as MacFields),
          },
        ];
      });
    },
    async (path) => {
      try {
        return await bytesOf(await readBlob(path));
      } catch {
        return null;
      }
    },
    {
      skip,
      // Null for no fork; a fork that fails to read throws, leaving the file
      // out (seeded bare, the next flush would drop its fork).
      readRsrc: async (path) => bytesOf(await readFork(path, "rsrc")),
    },
  );
}

/** The volume's documents plus the Mac's invisible files, each back where
 *  the Mac had it, with the .finf/.rsrc helpers the engine reads. */
async function seedExtfsFromHome(): Promise<Array<{ relPath: string; bytes: Uint8Array }>> {
  try {
    const visible = await collectExtfsTree(
      namedFolder("documents"),
      (path) => path === extfsHiddenRoot(),
    );
    const hidden = (await vfsExists(extfsHiddenRoot()))
      ? await collectExtfsTree(extfsHiddenRoot())
      : [];
    return mergeExtfsSeeds(visible, hidden);
  } catch (e) {
    console.warn("[machines] basiliskii ExtFS seed skipped:", e);
    return [];
  }
}

async function mkdirs(root: string, parts: string[]): Promise<void> {
  let dir = root;
  for (const part of parts) {
    dir = `${dir}/${part}`;
    try {
      await vfsMkdir(dir);
    } catch {
      /* exists */
    }
  }
}

/** Whether the file at `path` is `doc` already. */
async function isStored(
  path: string,
  current: MacFields,
  doc: ExtfsDocument,
  finder: Partial<MacFinderInfo>,
): Promise<boolean> {
  if (
    !Object.entries(finder).every(
      ([key, value]) => (current[key as keyof MacFields] ?? 0) === value,
    )
  )
    return false;
  const same = (a: Uint8Array | null, b: Uint8Array | null) =>
    (a?.length ?? 0) === (b?.length ?? 0) && (a ?? []).every((byte, i) => byte === b?.[i]);
  return (
    same(await bytesOf(await readBlob(path)), doc.data) &&
    same(await bytesOf(await readFork(path, "rsrc")), doc.rsrc)
  );
}

/** Folds what the engine left in /Shared into records: one per Mac file,
 *  its forks and Finder info on the record, the Mac's invisible files in the
 *  hidden folder. Nothing is deleted from the user's Documents, and a document
 *  the Mac has changed keeps the version before. */
async function flushExtfsToHome(files: BasiliskExtfsFile[]): Promise<void> {
  const documents = keepFiles({
    stat: vfsStat,
    readBlob,
    write: vfsWrite,
    remove: vfsRemove,
    move: vfsMove,
    patch: vfsPatch,
  });
  const plain = files.filter((f) => !f.dir);
  const dirs = files.filter((f) => f.dir).map((f) => f.relPath);
  const docs = foldExtfsFiles(plain, dirs);
  // Without the hidden folder the invisible files are not kept this time;
  // the user's documents still are.
  let hiddenReady = false;
  if (docs.some((d) => d.invisible)) {
    try {
      if (!(await vfsExists(extfsHiddenRoot()))) await vfsMkdir(extfsHiddenRoot());
      await vfsPatch(extfsHiddenRoot(), { hidden: true });
      hiddenReady = true;
    } catch (e) {
      console.warn("[machines] basiliskii ExtFS hidden folder:", e);
    }
  }
  for (const doc of docs) {
    const parts = doc.relPath.split("/").filter(Boolean);
    if (!parts.length || (doc.invisible && !hiddenReady)) continue;
    const root = doc.invisible ? extfsHiddenRoot() : namedFolder("documents");
    await mkdirs(root, parts.slice(0, -1));
    const path = `${root}/${doc.relPath}`;
    const current = await vfsStat(path).catch(() => null);
    const keepMac = keepsFinderInfo(doc, {
      exists: !!current,
      macFields: typeof (current as MacFields | null)?.macType === "string",
    });
    const finder = keepMac ? finderFields(doc.finder) : {};
    try {
      const stored =
        current && (await isStored(path, current as MacFields, doc, finder).catch(() => false));
      if (!stored) {
        const blob = new Blob([doc.data.slice()]);
        const record = {
          type: "file",
          blob,
          mime: current?.mime ?? "application/octet-stream",
          size: blob.size,
          origName: parts[parts.length - 1],
          forks: doc.rsrc ? { rsrc: new Blob([doc.rsrc.slice()]) } : null,
          ...finder,
        } as FileRecord;
        if (doc.invisible) await vfsWrite(path, { ...record, versioning: false });
        else {
          // Earlier sessions wrote documents as files that keep no versions, and such
          // a file has none of what it holds now either.
          if ((current as { versioning?: unknown } | null)?.versioning === false)
            await vfsPatch(path, { versioning: true });
          await documents.write(path, record);
        }
      }
      // A file the Mac made visible again leaves the hidden folder (the
      // hidden folder is ours; a visible file is never removed).
      if (!doc.invisible) {
        const stale = `${extfsHiddenRoot()}/${doc.relPath}`;
        if (await vfsExists(stale)) await vfsRemove(stale);
      }
    } catch (e) {
      console.warn("[machines] basiliskii ExtFS flush failed:", path, e);
    }
  }
  // An invisible folder keeps its flag, so what is inside stays the Mac's.
  if (!hiddenReady) return;
  for (const folder of foldExtfsFolders(plain, dirs)) {
    const path = `${extfsHiddenRoot()}/${folder.relPath}`;
    try {
      if (await vfsExists(path))
        await vfsPatch(path, { finderFlags: folder.finderFlags } as FileRecord);
    } catch (e) {
      console.warn("[machines] basiliskii ExtFS folder flags:", path, e);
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
  packages(profile) {
    return [(profile.config as unknown as BasiliskConfig).diskPackage];
  },
  async boot(
    container: Box,
    profile,
    savedState,
    _onProgress,
    diskOverlay,
    nvram,
    vmId,
    signal,
  ): Promise<VmHandle> {
    acquireSlot("basiliskii", "Basilisk II");
    const lifetime = createBackendLifetime();
    let mountedScreen: ReturnType<typeof mountGuestScreen> | null = null;
    let engine: Awaited<ReturnType<typeof startBasiliskEngine>> | null = null;
    let netPort: { id: string; detach(): void } | null = null;
    let unregisterVmDns: (() => void) | null = null;
    /** Its port in the computer's network of machines, where there is one. */
    let wire: MachineWire | null = null;
    const cleanup = () =>
      runBackendCleanup([
        () => {
          unregisterVmDns?.();
          unregisterVmDns = null;
        },
        () => {
          wire?.unplug();
          wire = null;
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

      // A Tab stop, as v86 and QEMU's screens are: the host focuses the canvas
      // on a press, and an unfocusable canvas left the keyboard on the page,
      // so no key reached the guest.
      const canvas = new Canvas().backing(sw, sh).tabIndex(0);
      const screen = mountGuestScreen(container, canvas, { width: sw, height: sh });
      mountedScreen = screen;

      const romBytes = await readCatalogAsset(config.rom, signal);
      let diskBytes: Uint8Array;
      let restoredBlocks: { indices: number[]; blockSize: number } | undefined;
      if (savedState && savedState.size > 0 && !(diskOverlay && diskOverlay.size > 0)) {
        // Legacy: treat a non-empty snapshot as a full disk image.
        diskBytes = new Uint8Array(await savedState.arrayBuffer());
      } else {
        // Base + the machine's own overlay, or the profile's first-boot layer
        // when it has none (disk-overlay.ts bootDiskImage). Either way the
        // next save must still carry those blocks: it replaces the overlay.
        const root = await unlessAborted(signal, ensureDisc(config.diskPackage));
        const disk = await readBlob(`${root}/${config.disk}`);
        const stream = disk.stream().pipeThrough(new DecompressionStream("gzip"));
        const base = new Uint8Array(await new Response(stream).arrayBuffer());
        const overlay =
          diskOverlay && diskOverlay.size > 0
            ? new Uint8Array(await diskOverlay.arrayBuffer())
            : null;
        const layer = config.diskLayer ? await readCatalogAsset(config.diskLayer, signal) : null;
        const boot = bootDiskImage(base, overlay, layer);
        diskBytes = boot.disk;
        if (boot.carry.length) restoredBlocks = { indices: boot.carry, blockSize: boot.blockSize };
      }

      const extraDisks: Array<{ name: string; bytes: Uint8Array }> = [];
      if (config.infiniteHd) {
        extraDisks.push({
          name: "/Infinite HD",
          bytes: await readCatalogAsset(config.infiniteHd, signal),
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
      const machineId = vmId ?? crypto.randomUUID();
      const etherMac = machineEthernetAddress(machineId);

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
        restoredBlocks,
        extraDisks,
        extfsSeed,
        xpram,
        // A machine with no saved PRAM starts AppleTalk at a node of its own
        // rather than every clone's node 1 (ethernet-address.ts).
        factoryNodeHint: machineAppleTalkNodeHint(machineId),
        etherAddress: parseEthernetAddress(etherMac),
        ramsize: config.ramsize,
        screenW: sw,
        screenH: sh,
        onDiskActivity: (kind, id) => {
          if (!lifetime.isActive()) return;
          if (kind === "cdrom") activity.pulse("cdrom", id ?? "cdrom0");
          else activity.pulse("hdd", id ?? "root");
        },
        onNetSend: (frame) => {
          if (!lifetime.isActive()) return;
          if (!wire) netBridge.deliver(frame);
          else {
            activity.pulse("network");
            wire.send(frame);
          }
        },
        onAudioActivity: () => {
          if (lifetime.isActive()) activity.pulse("audio");
        },
      });

      let netMac: string | null = null;
      let netLabel: string | null = null;
      // The computer's own machines have a network: this one is in it too, and
      // Yore's is not used.
      const host = machineHost();
      if (host) {
        try {
          wire = await host.plug(machineId, etherMac, (frame) => {
            if (!lifetime.isActive()) return;
            activity.pulse("network");
            engine?.receiveEthernet(frame);
          });
          // Closed meanwhile, nothing else would let go of it.
          if (!lifetime.isActive()) {
            wire.unplug();
            wire = null;
          }
          netLabel = "a private network";
        } catch (error) {
          netLabel = `No network: ${error instanceof Error ? error.message : String(error)}`;
          console.warn(`[machines] basiliskii: ${netLabel}`);
        }
      } else
        try {
          const stream = createV86NetworkStream(netBridge.netShim);
          if (!vnet.isEnabled()) await unlessAborted(signal, vnet.enable({ persist: false }));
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
        if (!lifetime.isActive() || !text || text === lastClip) return;
        lastClip = text;
        engine?.pushClipboard(text);
      };
      const refreshOsClipboard = () => {
        if (!lifetime.isActive()) return;
        lifetime.own(
          readClipboardForGuest().then((text) => {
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
      if (netPort) netLabel = "Ethernet (vnet)";
      if (netLabel) devices.push({ kind: "network", label: netLabel });

      return {
        display: screen,
        devices,
        // vnet attachment for the manager's per-VM Network section (plan L9).
        net: netPort && netMac ? { portId: netPort.id, mac: netMac } : null,
        onActivity: (cb) => {
          activity.onActivity(cb);
        },
        onPowerOff(cb) {
          engine?.onStopped(({ reason, failed }) => {
            cb({ reason, error: failed });
          });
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
        saveNvram() {
          return promiseFrom(() => {
            const activeEngine = engine;
            if (!lifetime.isActive() || !activeEngine)
              throw new TypeError("Basilisk II engine has been destroyed");
            const xp = activeEngine.readXpram();
            return new Blob([new Uint8Array(xp)]);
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
