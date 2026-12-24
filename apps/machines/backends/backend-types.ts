// backend-types.ts — the contract every Machines backend implements. This
// header is the AUTHORITATIVE spec (#428-A); the manager/index never see
// emulator specifics — they only call catalog() + boot() and use the returned
// VmHandle.
//
// ── The contract ────────────────────────────────────────────────────────────
//
// A backend is a self-contained adapter for one emulator (v86, Mini vMac, a
// future qemu-wasm/TinyEMU). It is lazy-loaded by id via registry.js — never
// import a backend module eagerly, and never import one backend from another.
//
// catalog() — synchronous, cheap, side-effect free. Returns the gallery
//   Profiles this backend can boot. Profile.config is BACKEND-PRIVATE: the
//   manager persists it opaquely on the VM record and hands it back to boot();
//   nothing outside the backend may interpret it (store.ts's bootSource() is
//   the one tolerated read, display-only).
//
// settingsFields(profile) — OPTIONAL, synchronous, side-effect free. Returns
//   the user-tunable hardware knobs (SettingsField[]) for one profile, each
//   naming a Profile.config key, its display `kind`, and the allowed values.
//   This is how per-VM settings stay compatible with config being
//   backend-private: the BACKEND declares which keys are safe to override, of
//   what kind, and with what values; the manager only stores the picked values
//   opaquely on the VM record (VmRecord.overrides) and shallow-merges them over
//   profile.config at boot — it never invents or interprets a key itself.
//   Three field kinds cover the knobs so far: "bytes" (a memory dropdown, shown
//   via store.ts's fmtMem), "choice" (an enumerated dropdown with backend-
//   supplied labels — e.g. boot order), and "toggle" (a boolean checkbox — e.g.
//   ACPI). Every field carries its own `default`: the profile's EFFECTIVE
//   default for that key, which the backend alone knows (a key absent from
//   config still has a derived default — v86 computes boot_order from the
//   primary disk, and an unset acpi defaults to false). The manager normalizes
//   the user's picks against these declared defaults (store.ts normalizeOverrides
//   drops any pick equal to its default), so a stock machine stores nothing and
//   silently tracks future catalog changes. A backend with nothing tunable
//   (Mini vMac's fixed hardware) simply omits the method — the Settings dialog
//   then offers rename only.
//
// boot(container, profile, savedState?, onProgress?, diskOverlay?, nvram?) — mounts the
//   guest's screen into the given container element and resolves to a VmHandle
//   once the emulator is CONSTRUCTED (NOT necessarily once the guest OS is up:
//   a backend that streams its OS image fetches it asynchronously and keeps
//   loading after boot() resolves). `onProgress` (BootProgress) is the OPTIONAL
//   asset-download reporting seam: the backend calls it as boot assets download
//   and once more with `{done:true}` when the guest has finished loading. It
//   may fire BOTH before AND after boot() resolves (construction ≠ loaded), so
//   the caller keeps the callback live past the await — the Machines manager
//   renders it in the VM window's status bar. Backends with nothing to stream
//   (mock, Mini vMac's vendored disk, a v86 save-state restore) simply never
//   call it, so the caller must not depend on ever receiving a progress event.
//   Rejects on construction failure — the caller shows the error in the VM
//   window's status bar. `savedState` is a Blob previously produced by THIS
//   backend's saveState(); a backend must tolerate a stale/incompatible
//   snapshot by rejecting cleanly (not hanging). `diskOverlay` is an OPTIONAL
//   sparse dirty-block Blob (CBHD from store.ts / sdk/lib/emulator/disk-overlay.ts) previously
//   produced by THIS backend's saveDisk(); applied onto the pristine shared
//   base image so guest disk writes persist across power cycles and survive
//   discarding the RAM snapshot (e.g. after a hardware Settings change).
//   Backends without a writable HDA omit saveDisk and ignore the blob.
//   `nvram` is likewise an OPTIONAL Blob from THIS backend's saveNvram() (a
//   classic Mac's parameter RAM: startup disk, AppleTalk, sound, mouse);
//   a backend must ignore one it does not recognise. `vmId` is the VM's
//   stable id (store.ts VmRecord.id): a backend that gives its guest NIC a
//   hardware address derives it from this (ethernet-address.ts), so the
//   machine keeps its address across boots the way real hardware does.
//   `signal` aborts when the machine's window closes while it starts: boot()
//   ends its downloads and rejects. An engine that is already starting may go
//   on, and boot() resolve; the manager then ends the machine (after persist(),
//   where the handle has it).
//
// Threading: emulation MUST run off the main thread (the workers rule —
//   .claude/rules/workers.md). v86 is the reference (v86-worker.js); a new
//   heavy backend follows the same thin-client + worker shape. `exclusive`
//   exists for engines built on the emscripten classic-glue globals (acquire
//   sdk/platform/emscripten-slot.ts in boot, release in destroy); plain JS+wasm engines
//   set exclusive:false and may run several instances at once.
//
// Networking: a backend with a guest NIC bridges it onto the vnet virtual LAN
//   (sdk/system/vnet/internal addPort) — see v86.js's netBridge wiring. vnet attach must be
//   best-effort: a vnet failure degrades to "no network", never a boot
//   failure. When the tap pool is exhausted the port queues and attaches when
//   a slot frees (#434) — the backend does nothing special.
//
// Assets: OS images either stream from a CORS+CORP-clean host the project has
//   blessed (v86's i.copy.sh — the documented remote-content exception) or
//   ship as disc packages (.claude/rules/disc-packages.md) for anything heavy
//   we host ourselves. A new backend's engine wasm is vendored per the no-CDN
//   rules (vendor/build.sh).
//
// imageAssets(profile) — OPTIONAL, synchronous, side-effect free. Returns the
//   large part-streamed OS images (ImageAsset[]) this profile boots from —
//   the ones worth downloading ONCE into the machines image store
//   (apps/machines/image-store.ts, issue #605) instead of re-streaming
//   from the network on every boot. The MANAGER consumes this before boot():
//   for each asset not yet installed it runs the one-time download flow
//   (progress / cancel / resume / quota guard). The BACKEND then consults the
//   store itself inside boot() (getInstalledImage(url)) and serves guest disk
//   reads from the local Blob when present — and falls back to live streaming
//   when absent (the user cancelled, or the store was deleted mid-session),
//   so declaring an asset never makes a boot hard-depend on the store.
//   Backends whose images are vendored/whole-fetched (Mini vMac, qemu's
//   native profile) simply omit the method.
//
// Save-state: saveState() Blobs are stored per-VM under
// /Home/Library/machines/vms/<id>/snapshot and round-tripped verbatim. There
// is no cross-version migration seam — a backend that changes its snapshot
// format must reject old blobs cleanly in boot() (falls back to a cold boot
// at the caller's discretion). Snapshots can be large (v86: full guest RAM);
// don't call saveState() on a cadence. Disk persistence is SEPARATE:
// saveDisk() → disks/hda (sparse overlay); the manager autosaves the overlay
// on a timer and on pagehide, and always flushes disk BEFORE the RAM
// snapshot on power-off so a discarded snapshot still leaves the hard disk.
//
// Input: the host side of a backend owns pointer/keyboard capture on its own
// canvas (pointer lock, key translation) — see v86.js. The manager never
// forwards input.
//
// ── VmHandle notes ──────────────────────────────────────────────────────────
//
// pause/resume/reset are fire-and-forget. destroy() must be idempotent-safe
// under a wedged emulator (bound-time teardown with a timeout — see v86.js)
// and release every host resource: vnet port, pointer lock, DOM listeners,
// workers, the screen mount.
//
// serial(uart) is OPTIONAL: a byte channel ({ write(bytes), onData(cb) }) to
// an emulated serial port, or null when that uart isn't bridged. Channel 1 is
// the qemu-guest-agent transport by contract (#436; apps/machines/guest-agent/qga.js):
// v86 bridges uart 1 (COM2 → guest /dev/ttyS1, COM1 stays free for a guest
// serial console); qemu maps it to the org.qemu.guest_agent.0 virtio-serial
// port. Backends without serial hardware (Mini vMac) simply omit the method —
// callers must feature-test (`handle.serial?.(1)`).
//
// monitor is OPTIONAL: a byte channel to the emulator's human monitor / debug
// console. QEMU always exposes its HMP monitor here (a wasm-chardev ring); the
// manager (vm-view) renders it as an interactive in-window console, opened on
// demand from the toolbar. A live diagnostic channel — never persisted, never
// part of a snapshot. Backends with no monitor omit it (callers feature-test
// `handle.monitor`).
//
// insertCd(image)/ejectCd() are OPTIONAL removable-media control: hot-swap
// a CD image (an ArrayBuffer) into the guest's optical drive while it runs, or
// eject it. v86 and QEMU provide them; backends with no optical drive (Mini vMac)
// omit them — callers feature-test (`handle.insertCd?.(bytes)`). The Machines app
// uses this for "Insert CD Image…" (pick an .iso from Yore's files — e.g. an
// upstream tools ISO like virtio-win — then insertCd). These methods resolve only
// after the backend has accepted the swap, and reject when the backend reports a
// failure. insertCd TAKES OWNERSHIP of the ArrayBuffer (it may be transferred to
// a worker) — pass a buffer you won't reuse.
//
// insertCdFile(path) is OPTIONAL: the native backend (native.ts) gives QEMU the
// file itself, so a disc of any size goes in without being read into memory.
//
// persist() is OPTIONAL: a backend whose emulator writes the machine's disk and
// state to files itself (native.ts: a qcow2 disk, a migration file) does it
// here, at the paths store.ts names, so that Reset Hard Disk and Remove find
// them. boot() is still handed what is there, to look at.
//
// onPowerOff(cb) is OPTIONAL: the backend calls cb once when the emulator
// stops by itself. Normally the guest turned the machine off (a classic Mac's
// Special ▸ Shut Down): the manager treats it as Power Off — final save,
// teardown, window closed, VM shown as off. With `error` the emulator died
// instead: the manager says so in the window and leaves it for the user to
// close (which saves as usual). Not called for destroy(). Backends that cannot
// tell (or whose guests never power off) omit it.
//
// devices is OPTIONAL descriptive metadata: the guest's virtual hardware
// (disks, optical drive, NIC, …) listed as MachineDevice entries. The manager
// renders them as a right-aligned cluster of small VirtualBox-style indicator
// glyphs in the running VM window's status bar (with per-device tooltips), so
// the user can see at a glance what hardware the guest has. They're read-only
// except the cdrom indicator, which the manager makes clickable (Insert CD
// Image / Eject) whenever the backend also exposes insertCd. Backends that
// omit devices simply show no cluster.
//
// onActivity(cb) is the OPTIONAL companion channel for those glyphs: backends
// that can observe per-device IO (NIC frames, audio PCM, …) call through a
// createActivityEmitter().pulse(kind) helper; the manager registers once and
// flashes the matching status-bar LED (VirtualBox-style). Presence stays on
// `devices`; activity is edge-triggered pulses, not sticky busy flags.
//
// ── DOM-FREE (#627 Phase 3 §3) ───────────────────────────────────────────────
//
// Checked with the no-DOM lib by tsconfig.nodom.json. `Backend.boot` receives
// the retained screen container and composes a semantic Canvas through
// `screen.ts`. `VmHandle` methods remain plain data/functions; no native
// node crosses this contract.

import type { Box } from "../../../sdk/gui/toolkit.ts";

/** Stable gallery entry for one bootable OS/config. `config` is
 *  backend-private: the manager persists it opaquely and hands it back to
 *  `boot()` unmodified (aside from a settings-field merge — see
 *  `settingsFields`). */
export interface Profile {
  /** stable gallery key */
  id: string;
  /** display name */
  name: string;
  /** one-line gallery blurb */
  description: string;
  /** px-* glyph class */
  icon: string;
  /** backend-private boot config */
  config: Record<string, unknown>;
}

/** A memory-size knob (values in bytes, shown via fmtMem). */
export interface BytesField {
  kind: "bytes";
  /** Profile.config key the override replaces */
  key: string;
  /** display label ("Base Memory") */
  label: string;
  /** profile's effective default (bytes) */
  default: number;
  /** allowed values in bytes, ascending (must include `default`) */
  choices: number[];
}

/** One enumerated value + its label. */
export interface ChoiceOption {
  value: number | string;
  label: string;
}

/** An enumerated knob (dropdown with backend-supplied labels). */
export interface ChoiceField {
  kind: "choice";
  /** Profile.config key the override replaces */
  key: string;
  /** display label ("Boot Order") */
  label: string;
  /** profile's effective default (must be one of `options`) */
  default: number | string;
  /** allowed values + labels (must include `default`) */
  options: ChoiceOption[];
}

/** A boolean knob (checkbox). */
export interface ToggleField {
  kind: "toggle";
  /** Profile.config key the override replaces */
  key: string;
  /** display label ("ACPI") */
  label: string;
  /** profile's effective default */
  default: boolean;
}

/** One user-tunable hardware knob (see settingsFields). A discriminated union
 *  over `kind`: the manager renders each kind but never interprets the key. */
export type SettingsField = BytesField | ChoiceField | ToggleField;

/** A byte channel to an emulated serial port. */
export interface SerialChannel {
  write(bytes: Uint8Array): void;
  onData(cb: (b: Uint8Array) => void): void;
}

export type MachineDeviceKind = "hdd" | "cdrom" | "network" | "usb" | "audio" | "floppy";

/** A single piece of the guest's virtual hardware, surfaced as a small
 *  VirtualBox-style indicator in the running VM window's status bar. `kind`
 *  picks the glyph + default tooltip; `label` overrides the tooltip with a
 *  device-specific string (e.g. the disk image name). `id` distinguishes
 *  siblings that share a kind (root disk vs yorevfs) so activity pulses flash
 *  the right glyph. Purely descriptive — the manager renders these read-only,
 *  except the `cdrom` indicator, which the manager wires to insertCd/ejectCd
 *  when the backend provides them. */
export interface MachineDevice {
  kind: MachineDeviceKind;
  /** Stable id when two devices share a kind (e.g. "root" vs "yorevfs"). */
  id?: string;
  /** tooltip override; defaults per kind */
  label?: string;
}

/** Activity pulse identity — `kind` alone for single devices; add `id` when
 *  siblings share a kind so LEDs don't cross-flash. */
export type DeviceActivityKey = {
  kind: MachineDeviceKind;
  id?: string;
};

/** One large part-streamed OS image a profile boots from (see imageAssets).
 *  The manager treats it opaquely except for display: url/size/chunkSize
 *  parameterize the image store's downloader (the copy.sh part scheme),
 *  `name` labels the download UI. */
export interface ImageAsset {
  /** absolute https URL of the whole image */
  url: string;
  /** total image bytes (catalog-declared) */
  size: number;
  /** the part scheme's fixed chunk size */
  chunkSize: number;
  /** the server has it in one piece only: `chunkSize` is all of it */
  whole?: boolean;
  /** display name (basename of the URL) */
  name: string;
}

/** Asset-download progress during boot (see header). */
export interface BootProgress {
  /** bytes fetched so far for the current asset */
  loaded: number;
  /** total bytes when the server sends a length; omitted otherwise */
  total?: number;
  /** short name of the asset being fetched (basename) */
  fileName?: string;
  /** final call — the guest has finished loading (loaded/total meaningless) */
  done?: boolean;
  /** a fatal asset/disk error to surface in the GUI (e.g. a lazy-disk part
   *  fetch that failed); loaded/total meaningless */
  error?: string;
}

/** Guest framebuffer geometry in native pixels. Backends publish resolution
 * changes through this value-only channel so the Machines window can refit
 * without querying a renderer-owned canvas or observing native attributes. */
export interface GuestDisplay {
  size(): { width: number; height: number };
  onSizeChange(callback: (size: { width: number; height: number }) => void): void;
}

export interface VmHandle {
  /** Optional native guest-display geometry. Text-only backends omit it. */
  display?: GuestDisplay;
  pause(): void;
  resume(): void;
  reset(): void;
  /** optional serial byte channel (see header) */
  serial?(uart: number): SerialChannel | null;
  /** optional human-monitor / debug console byte channel (see header) */
  monitor?: SerialChannel | null;
  /** optional: hot-insert a CD image (takes buffer ownership; see header) */
  readonly insertCd?: (image: ArrayBuffer) => Promise<void>;
  /** optional: the same with an image that is a file of the computer's, by
   *  its path (see header) */
  readonly insertCdFile?: (path: string) => Promise<void>;
  /** optional: eject the CD (see header) */
  ejectCd?(): Promise<void>;
  /** optional: notified once when the guest powers the machine off by
   *  itself (see header) */
  onPowerOff?(cb: (stop: { reason: string; error?: boolean }) => void): void;
  /** optional: the guest's virtual hardware, shown as VirtualBox-style
   *  status-bar indicators (see header) */
  devices?: MachineDevice[];
  /** optional: the guest NIC's vnet attachment (port id + MAC) when the
   *  profile bridges onto the virtual LAN — the manager surfaces the learned
   *  guest IPv6 / guest URL / reachability policy from it (plan L9). Null or
   *  absent when the vnet attach failed or the profile has no NIC. */
  net?: { portId: string; mac: string } | null;
  /** optional: subscribe to VirtualBox-style device-activity pulses (see
   *  header). The manager registers a single listener after boot; backends
   *  that omit this simply never flash their indicators. */
  onActivity?(cb: (key: DeviceActivityKey) => void): void;
  /** optional test hook: resolves true if a browser→guest clipboard push
   *  currently owns the guest clipboard hub (qemu clipboard peer). Proves the
   *  browser→hub path without a GUI guest; backends without clipboard omit it. */
  clipboardOwnsProbe?(): Promise<boolean>;
  /** optional: keeps what the machine is by itself, in its own folder; called
   *  on power-off in place of saveDisk, saveNvram and saveState (see header) */
  persist?(): Promise<void>;
  /** snapshot for persistence (RAM / device state — not the hard disk) */
  saveState(): Promise<Blob>;
  /** optional: sparse dirty-block overlay for the guest hard disk (CBHD).
   *  Backends without a writable HDA omit this — the manager feature-tests. */
  saveDisk?(): Promise<Blob>;
  /** optional: the guest's non-volatile settings memory (a classic Mac's
   *  parameter RAM), opaque to the manager and handed back to boot() as
   *  `nvram`. Saved beside the disk overlay, on the same cadence. Empty when
   *  the guest has none yet; backends without NVRAM omit this. */
  saveNvram?(): Promise<Blob>;
  /** full power-off teardown */
  destroy(): Promise<void>;
}

export interface Backend {
  id: string;
  label: string;
  /** true => only one running instance (acquire emscripten-slot) */
  exclusive: boolean;
  catalog(): Profile[];
  /** optional per-profile tunables (see below) */
  settingsFields?(profile: Profile): SettingsField[];
  /** optional: the profile's downloadable part-streamed OS images (see header) */
  imageAssets?(profile: Profile): ImageAsset[];
  /** optional: the packages (by id) a machine of this profile runs from */
  packages?(profile: Profile): readonly string[];
  boot(
    container: Box,
    profile: Profile,
    savedState?: Blob,
    onProgress?: (p: BootProgress) => void,
    diskOverlay?: Blob,
    nvram?: Blob,
    vmId?: string,
    signal?: AbortSignal,
  ): Promise<VmHandle>;
}
