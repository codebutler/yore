// native.ts — machines on the computer's own QEMU (Linux), with KVM where the
// guest's processor is the computer's. The host runs it (sdk/platform/
// machine-host.ts): this side draws the picture it reports into a Canvas, sends
// it the keys and the mouse, and says which files belong to the machine.
//
// The machine's disk is QEMU's own (qcow2, over the downloaded image, which is
// only read) and lies where the browser emulators' overlay lies on other
// systems (store.ts vmDiskPath), so Reset Hard Disk removes it; its memory is
// saved to vmSnapshotPath. Neither can be read by the other kind of emulator:
// boot() refuses such a file and says what to do, and never writes over it.

import type { Box, PointerSample } from "../../../sdk/gui/toolkit.ts";
import { Canvas } from "../../../sdk/gui/toolkit.ts";
import { canvasBlitTarget } from "../../../sdk/gui/canvas-surface.ts";
import { readClipboardForGuest } from "../../../sdk/lib/emulator/clipboard.ts";
import {
  machineHost,
  type MachineDisk,
  type MachineSpec,
  type RunningMachine,
} from "../../../sdk/lib/emulator/machines.ts";
import { writeSystemClipboardRaw } from "../../../sdk/system/clipboard.ts";
import { onGlobalKeys, type KeySample } from "../../../sdk/system/environment/host.ts";
import { installedImagePath } from "../image-store.ts";
import { createAsyncOperationQueue } from "../media-ops.ts";
import { vmDir, vmDiskPath, vmSnapshotPath } from "../store.ts";
import type {
  Backend,
  ImageAsset,
  MachineDevice,
  Profile,
  SerialChannel,
  SettingsField,
  VmHandle,
} from "./backend-types.ts";
import { createBackendLifetime, runBackendCleanup } from "./backend-lifetime.ts";
import { createActivityEmitter } from "./device-activity.ts";
import { machineEthernetAddress } from "./ethernet-address.ts";
import { nativeAssets, NATIVE_PROFILES, type NativeConfig } from "./native-catalog.ts";
import { createAudioBridge } from "./qemu-audio-bridge.ts";
import { mountGuestScreen } from "./screen.ts";
import { scancodeFor } from "./v86-keymap.ts";

const MB = 1024 * 1024;
const MEMORY_CHOICES = [64, 128, 256, 512, 1024, 2048, 4096].map((n) => n * MB);

/** The backend makes and keeps the profiles; nobody else touches `config`. */
const configOf = (profile: Profile) => profile.config as unknown as NativeConfig;

/** The computer's path of a file that came with Yore. */
const shippedPath = (address: string) => decodeURIComponent(new URL(address).pathname);

const startsWith = async (file: Blob | undefined, letters: string) =>
  !file || (await file.slice(0, letters.length).text()) === letters;

function diskOf(config: NativeConfig, own: string): MachineDisk | undefined {
  const { fda, hda, cdrom, shipped } = config;
  if (shipped) return { kind: "disk", image: shippedPath(shipped.disk), own };
  if (cdrom) return { kind: "disc", image: installedImagePath(cdrom.url) };
  if (fda) return { kind: "floppy", image: installedImagePath(fda.url), own };
  return hda && { kind: "disk", image: installedImagePath(hda.url), own };
}

function specOf(config: NativeConfig, vmId: string, saved: boolean): MachineSpec {
  const { processor, age, localTime, tablet, helpers, card, fda, cdrom } = config;
  const kernel = config.shipped
    ? shippedPath(config.shipped.kernel)
    : config.bzimage && installedImagePath(config.bzimage.url);
  const disk = diskOf(config, vmDiskPath(vmId));
  return {
    id: vmId,
    folder: vmDir(vmId),
    processor,
    age,
    localTime,
    tablet,
    helpers,
    memory: config.memory_size,
    ...(disk ? { disk } : {}),
    ...(kernel
      ? {
          kernel: {
            file: kernel,
            commandLine: config.commandLine ?? "",
            ...(config.initrd ? { initial: installedImagePath(config.initrd.url) } : {}),
          },
        }
      : {}),
    // Systems on floppies are from before discs; the others' machines have IDE.
    drive: processor === "x86_64" && !fda && !cdrom,
    ...(card ? { network: { card, address: machineEthernetAddress(vmId) } } : {}),
    sound: true,
    saved: saved ? vmSnapshotPath(vmId) : null,
  };
}

/** A channel whose bytes wait until somebody listens. */
function heardChannel(write: (bytes: Uint8Array) => void) {
  let listener: ((bytes: Uint8Array) => void) | null = null;
  const early: Uint8Array[] = [];
  const channel: SerialChannel = {
    write,
    onData(cb) {
      listener = cb;
      for (const bytes of early.splice(0)) cb(bytes);
    },
  };
  return {
    channel,
    deliver(bytes: Uint8Array) {
      if (listener) listener(bytes);
      else if (early.length < 100) early.push(bytes);
    },
  };
}

export const nativeBackend: Backend = {
  id: "qemu",
  label: "QEMU",
  exclusive: false,
  catalog: () => [...NATIVE_PROFILES],
  imageAssets: (profile): ImageAsset[] => nativeAssets(configOf(profile)),
  settingsFields(profile): SettingsField[] {
    const memory = configOf(profile).memory_size;
    const choices = [...new Set([...MEMORY_CHOICES, memory])].sort((a, b) => a - b);
    return [{ kind: "bytes", key: "memory_size", label: "Base Memory", default: memory, choices }];
  },
  async boot(container: Box, profile, savedState, _progress, disk, _nvram, vmId) {
    const host = machineHost();
    if (!host || !vmId) throw new Error("This computer runs no machines itself");
    const config = configOf(profile);
    if (!(await startsWith(disk, "QFI")))
      throw new Error(
        "its disk is too old for this Machines. Reset Hard Disk in Settings erases it and starts again.",
      );
    if (!(await startsWith(savedState, "QEVM")))
      throw new Error(
        "its saved state is too old for this Machines. Reset Hard Disk in Settings erases the disk and starts again.",
      );

    const canvas = new Canvas();
    let [width, height] = [720, 400];
    canvas.backing(width, height).tabIndex(0);
    const screen = mountGuestScreen(container, canvas, { width, height });
    const blit = canvasBlitTarget(canvas);
    const lifetime = createBackendLifetime();
    const activity = createActivityEmitter();
    const audio = createAudioBridge();
    let machine: RunningMachine | null = null;
    let absolute = false;
    let over: { reason: string; error?: boolean } | null = null;
    let onPowerOff: ((stop: { reason: string; error?: boolean }) => void) | null = null;
    const monitor = heardChannel((bytes) => machine?.monitor.write(bytes));
    const helper = heardChannel((bytes) => machine?.helper?.write(bytes));

    // ── The keyboard and the mouse ──────────────────────────────────────────
    // A guest that knows a tablet is told where the pointer is. One that knows
    // a mouse is told how far it went, and has to be given the mouse whole: the
    // first click does that, Escape or a click elsewhere takes it back.
    let focused = false;
    let lastText = "";
    const held = new Set<number>();
    const listens = () => lifetime.isActive() && (absolute ? focused : canvas.isPointerLocked());
    const releaseKeys = () => {
      for (const key of held) machine?.key(key, false);
      held.clear();
    };
    const point = (p: PointerSample) => {
      if (!absolute) {
        if (canvas.isPointerLocked()) machine?.moveBy(p.movementX, p.movementY);
        return;
      }
      const at = canvas.measure();
      if (at.width > 0 && at.height > 0)
        machine?.pointAt((p.clientX - at.left) / at.width, (p.clientY - at.top) / at.height);
    };
    const offerText = () => {
      if (!config.helpers) return;
      lifetime.own(
        readClipboardForGuest().then((text) => {
          if (!lifetime.isActive() || !text || text === lastText) return;
          lastText = text;
          machine?.offerText(text);
        }),
      );
    };
    const showPointer = () => {
      canvas.cursor(absolute ? "none" : "default");
    };
    const stopKeys = onGlobalKeys((key: KeySample) => {
      if (!lifetime.isActive() || !(focused || canvas.isPointerLocked())) return;
      const code = scancodeFor(key.code, 0);
      if (!code) return;
      key.preventDefault();
      if (key.kind === "down") held.add(code);
      else held.delete(code);
      machine?.key(code, key.kind === "down");
    });
    canvas
      .onPointer((p) => {
        if (!lifetime.isActive()) return;
        if (p.phase === "move") point(p);
        else if (p.phase === "down") {
          canvas.capturePointer(p.pointerId);
          canvas.focus();
          offerText();
          if (!absolute && !canvas.isPointerLocked()) {
            // This click only takes the mouse.
            canvas.requestPointerLock();
            return;
          }
          point(p);
          machine?.button(p.button, true);
        } else if (p.phase === "up" && (absolute || canvas.isPointerLocked()))
          machine?.button(p.button, false);
      })
      .onRightClick(() => ({ type: "prevent-default" }))
      .onWheel(({ deltaY }) => {
        if (!listens() || !deltaY) return;
        machine?.wheel(deltaY < 0 ? 1 : -1);
        return { type: "prevent-default" };
      })
      .onFocusChange((now) => {
        focused = now;
        if (!now) releaseKeys();
      })
      .onPointerLockChange((locked) => {
        if (!locked && lifetime.isActive()) releaseKeys();
      });

    const cleanup = () =>
      runBackendCleanup([
        stopKeys,
        () => {
          if (canvas.isPointerLocked()) canvas.exitPointerLock();
        },
        () => machine?.stop(),
        () => {
          audio.destroy();
        },
        () => {
          screen.dispose();
        },
      ]);

    try {
      machine = await host.start(specOf(config, vmId, !!savedState), {
        resized(w, h) {
          [width, height] = [w, h];
          if (canvas.lifecycle !== "mounted") return;
          canvas.backing(width, height);
          screen.setSize(width, height);
        },
        painted(part, data) {
          // The window may be gone while its machine is still being saved.
          if (canvas.lifecycle !== "mounted") return;
          blit.blitPixels({ width: part.width, height: part.height, data }, part.x, part.y);
        },
        sound(samples, rate, channels) {
          activity.pulse("audio");
          audio.deliver(samples, rate, channels);
        },
        pointer(now) {
          absolute = now;
          if (absolute && canvas.isPointerLocked()) canvas.exitPointerLock();
          showPointer();
        },
        copied(text) {
          lastText = text;
          lifetime.own(writeSystemClipboardRaw(text));
        },
        monitor: (bytes) => {
          monitor.deliver(bytes);
        },
        helper: (bytes) => {
          helper.deliver(bytes);
        },
        ended(error) {
          over = error === null ? { reason: "shut down" } : { reason: error, error: true };
          onPowerOff?.(over);
        },
      });
    } catch (error) {
      await lifetime.close(cleanup).catch(() => {});
      throw error;
    }
    const running = machine;
    showPointer();

    const discs = createAsyncOperationQueue();
    const { fda, cdrom } = config;
    const boot = fda ? "floppy" : cdrom ? "cdrom" : "hdd";
    const drive = config.processor === "x86_64" && !fda && !cdrom;
    const devices: MachineDevice[] = [
      { kind: boot, id: "boot", label: `${profile.name}. ${running.engine}` },
      ...(drive ? [{ kind: "cdrom" as const, id: "discs" }] : []),
      ...(running.network ? [{ kind: "network" as const, label: running.network }] : []),
      { kind: "audio" },
    ];
    const command = (work: Promise<void>) => {
      lifetime.own(
        work.catch((error: unknown) => {
          console.error("[machines]", String(error));
        }),
      );
    };
    const handle: VmHandle = {
      display: screen,
      devices,
      onActivity: (cb) => {
        activity.onActivity(cb);
      },
      onPowerOff(cb) {
        onPowerOff = cb;
        if (over) cb(over);
      },
      serial: (uart) => (running.helper && uart === 1 ? helper.channel : null),
      monitor: monitor.channel,
      pause() {
        command(running.pause());
      },
      resume() {
        command(running.resume());
      },
      reset() {
        command(running.reset());
      },
      ...(drive
        ? {
            insertCdFile: (path: string) => discs.enqueue(() => running.insertDisc(path)),
            ejectCd: () => discs.enqueue(() => running.ejectDisc()),
          }
        : {}),
      // A machine that was turned off has no state, only its disk.
      persist: async () => {
        if (!over) await running.save(vmSnapshotPath(vmId));
      },
      saveState: () => Promise.reject(new Error("QEMU keeps the machine's state itself")),
      destroy: () => lifetime.close(cleanup),
    };
    return handle;
  },
};
