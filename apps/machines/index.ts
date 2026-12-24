// index.ts — Machines lifecycle + orchestration: the singleton manager
// window (via toolkitApp), the "New Virtual Machine" gallery sheet (via
// gui-app.ts's mountToolkitWindow — the generic ad-hoc/sheet mount seam),
// per-VM instance-keyed windows (via mountToolkitInstanceWindow), catalog
// resolution, and persistence wiring. This file is DOM-free (the no-DOM
// gate) — every yore-window handle it touches is treated as an opaque value
// (never typed/introspected as a DOM element), which is what keeps it
// compiling under tsconfig.nodom.json despite orchestrating real yore-windows
// (same pattern as stickies'/scribe's index.ts). Mounting the backend's guest
// screen into vm-view's host element, fitting the window to the guest's
// resolution, and finding the manager window by its `name` attribute all
// live in screen-host.ts too — also DOM-free now (#627 Phase 3 §3), driven
// entirely through focused platform and semantic-window helpers. The reactive
// window lives in view.ts/gallery-view.ts/vm-view.ts.

import { registerService, type AppFactoryContext } from "../../sdk/system/apps.ts";
import { clearInstanceCache } from "../../sdk/system/windows/mount.ts";
import { mountToolkitInstanceWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
import { itemAt } from "../../sdk/std/array.ts";
import { Window } from "../../sdk/gui/toolkit.ts";
import { showWindowGroup, closeWindow } from "../../sdk/system/windows.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import { confirmDialog, alertDialog, openFileDialog } from "../../sdk/system/dialog.ts";
import { acquireResourceLock, type ResourceLock } from "../../sdk/system/locks.ts";
import { readLocalStorage } from "../../sdk/system/prefs/storage.ts";
import {
  listVms,
  deleteVm,
  createVm,
  loadSnapshot,
  saveSnapshot,
  deleteSnapshot,
  loadDiskOverlay,
  saveDiskOverlay,
  deleteDiskOverlay,
  loadNvram,
  saveNvram,
  deleteNvram,
  markBooted,
  updateVmSettings,
  mergeVmConfig,
  normalizeOverrides,
  dedupeName,
} from "./store.ts";
import { createQgaClient } from "./guest-agent/qga.ts";
import { BACKEND_IDS, backendLabel, galleryBackendIds, getBackend } from "./backends/registry.ts";
import { buildMachinesView, type MachinesViewHandle, type Profile } from "./view.ts";
import { buildGalleryView, type GalleryEntry, type GalleryViewHandle } from "./gallery-view.ts";
import { buildSettingsView, type SettingsFieldSpec, type SettingsResult } from "./settings-view.ts";
import { buildVmView } from "./vm-view.ts";
import { buildDownloadView, type DownloadViewHandle } from "./download-view.ts";
import { buildImagesView, type ImagesViewHandle } from "./images-view.ts";
import { nextCdMediaState } from "./media-ops.ts";
import {
  downloadImage,
  installedBytes,
  listInstalledImages,
  quotaShortfall,
  removeImage,
  type ImageAsset,
  type InstalledImageRow,
} from "./image-store.ts";
import { getPortAddrs } from "../../sdk/system/vnet.ts";
import {
  getReachPolicy,
  setReachPolicy,
  parsePortList,
  TOPIC_REACH_CHANGED,
} from "../../sdk/system/vnet/guests.ts";
import { listProxyDnsZones } from "../../sdk/system/vnet/proxy.ts";
import { getIdentity } from "../../sdk/system/neighbors/identity.ts";
import { onPageHide } from "../../sdk/system/lifecycle.ts";
import { storeMacWrites } from "../../sdk/system/appletalk.ts";
import { storeSmbWrites } from "../../sdk/system/smb.ts";
import { machineHost } from "../../sdk/lib/emulator/machines.ts";
import { vmGuestUrl, pickGuestIp6, type VmNetInfo } from "./net-info.ts";
import { findManagerWindow, bootGuestScreen, fitWindowToGuest } from "./screen-host.ts";
import { formatBootProgress, type BootProgress } from "./boot-progress.ts";
import { createMonitorParser } from "./monitor-text.ts";
import { endUnseen } from "./unseen-start.ts";
import type { VmHandle } from "./backends/backend-types.ts";
import { folder } from "../../sdk/system/files.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn" | "error"> & {
  warn(...args: unknown[]): unknown;
  error(...args: unknown[]): unknown;
};

// localStorage["yore.machines.teardownDebug"]="1" traces each stage of a VM's
// final flush + teardown (disk, snapshot, destroy, lock release) with timings,
// as `[machines-teardown]`. qemu-vnet enables it: a CI run once hung for five
// minutes between Power Off and the lock release with nothing in the log.
const teardownDbg = (...args: unknown[]) => {
  if (readLocalStorage("yore.machines.teardownDebug") === "1")
    console.log("[machines-teardown]", ...args);
};

// How long a clean guest-shutdown gets to halt the guest before the hard stop
// (snapshot + destroy) proceeds. v86 has no ACPI power-off event to observe,
// so the grace period is fixed; a second Power Off click skips it.
const QGA_SHUTDOWN_GRACE_MS = 8000;
// How long the qemu-ga probe (guest-sync-delimited) waits before concluding
// no agent is running and falling back to the hard stop.
const QGA_PROBE_TIMEOUT_MS = 1500;
// How long a machine's teardown waits for what it wrote to the shared folders
// to be in the user's files.
const SHARED_FILES_MS = 5000;
// Periodic CBHD overlay flush while a VM is running. Dirties live in the
// emulator worker until saveDisk() — without a cadence (and a pagehide flush),
// a browser reload of pc drops every guest write and the next Start boots the
// pristine shared base. RAM snapshots stay Power-Off/pagehide-only (too large
// / pause-y for a timer — see backend-types.ts).
const DISK_AUTOSAVE_MS = 30_000;
// Debounce after guest HDD activity so a reload soon after a write still has a
// main-thread-cached overlay to shove into IDB during pagehide (worker
// round-trips are raced by tab teardown).
const DISK_AUTOSAVE_DEBOUNCE_MS = 5_000;

/** Detached refresh/flush failures use Machines' existing diagnostic route. */
function observeMachinesFailure(completion: Promise<unknown>, label: string): void {
  void completion.then(undefined, async (error: unknown) => {
    try {
      await console.error(label, error);
    } catch {
      // A failed diagnostic sink must not create a detached rejection.
    }
  });
}

/** Waits until what machines wrote to the shared folders is in the user's
 *  files, for a while at most: the file servers go on by themselves. */
async function sharedFilesStored(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SHARED_FILES_MS);
  });
  const byHost = machineHost()?.stored?.() ?? Promise.resolve();
  const stored = [storeMacWrites(), storeSmbWrites(), byHost];
  await Promise.race([Promise.allSettled(stored), late]);
  clearTimeout(timer);
}

/** A machine that runs or starts. */
interface MachineUse {
  readonly name: string;
  /** The packages it runs from. */
  readonly packages: readonly string[];
  /** Power Off, to the end of its last save; false when it goes on running. */
  readonly stop: () => Promise<boolean>;
}

export function createMachines(context: AppFactoryContext) {
  let view: MachinesViewHandle["handle"] | null = null;
  let catalog: Map<string, Profile> | null = null; // `${backendId}:${profileId}` -> Profile
  const running = new Map<
    string,
    {
      win: Window;
      handle: () => VmHandle | null;
      powerOff: () => void;
      /** Cross-tab exclusive claim on this VM's disk/snapshot — released on power-off. */
      lock: ResourceLock;
    }
  >();
  /** The machines that run or start, and what they need meanwhile. */
  const using = new Map<string, MachineUse>();
  /** The machines whose start goes on. Closing its window, or quitting, ends
   *  the start. */
  const starting = new Map<string, { done: Promise<void>; closing: AbortController }>();
  /** The windows that say why a machine did not start. */
  const failed = new Map<string, Window>();
  let hasQuit = false;
  /** In-flight persist chains per VM — serialize autosave vs final flush. */
  const flushing = new Map<string, Promise<void>>();
  /** A guest may receive both window-close and app-quit notifications. Its
   * final save and worker destruction belong to one generation only. */
  const finalizing = new Map<string, Promise<void>>();
  const autosaveTimers = new Map<string, ReturnType<typeof setInterval>>();
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Last non-empty overlay packed from the worker — written immediately on
   *  pagehide so IDB starts in the unload turn without waiting on a worker
   *  that the browser is about to kill. */
  const lastDiskOverlay = new Map<string, Blob>();
  let unbindPageHide: (() => void) | null = null;

  /** Tells the desktop which packages the machines run from: removing one
   *  names them, and powers off only those. */
  const users = (pkgId: string) =>
    [...using.values()].filter((machine) => machine.packages.includes(pkgId));
  registerService("machines", {
    label: "Machines",
    isActive: () => false, // (Its windows are listed; it has nothing else.)
    usesPackage: (pkgId) => users(pkgId).length > 0,
    runs: (pkgId) => users(pkgId).map((machine) => machine.name),
    stop: async (pkgId) => {
      for (const machine of users(pkgId)) if (!(await machine.stop())) return false;
      return true;
    },
  });

  /** Web Locks name for a VM — stable across tabs of this origin. */
  const vmLockName = (id: string) => `yore.machines.vm:${id}`;

  function stopAutosave(id: string): void {
    const t = autosaveTimers.get(id);
    if (t != null) {
      clearInterval(t);
      autosaveTimers.delete(id);
    }
    const d = debounceTimers.get(id);
    if (d != null) {
      clearTimeout(d);
      debounceTimers.delete(id);
    }
  }

  /**
   * Flush disk (and on final: RAM snapshot) for a running VM. Chains behind any
   * in-flight persist for the same id so autosave and Power Off / pagehide
   * can't interleave writes. `destroy` tears down the emulator and releases
   * the cross-tab lock — used by Power Off, ×, pagehide, and onQuit.
   */
  function persistVm(
    id: string,
    handle: VmHandle | null | undefined,
    opts: {
      mode: "autosave" | "final";
      lock?: ResourceLock;
      destroy?: boolean;
    },
  ): Promise<void> {
    const final = finalizing.get(id);
    if (final) return final;
    const prev = flushing.get(id) ?? Promise.resolve();
    const save = () => {
      const body = () => persistVmBody(id, handle, opts);
      return prev.then(body, body);
    };
    const name = using.get(id)?.name ?? "Machine";
    const host = opts.mode === "final" && handle ? machineHost() : null;
    // (The windows are closed by then.)
    const work = host?.whileSaving ? host.whileSaving(name, save) : save();
    flushing.set(id, work);
    if (opts.destroy) finalizing.set(id, work);
    observeMachinesFailure(
      work.finally(() => {
        if (flushing.get(id) === work) flushing.delete(id);
      }),
      "[machines] persist failed",
    );
    return work;
  }

  async function persistVmBody(
    id: string,
    handle: VmHandle | null | undefined,
    opts: {
      mode: "autosave" | "final";
      lock?: ResourceLock;
      destroy?: boolean;
    },
  ): Promise<void> {
    if (!handle) {
      if (opts.destroy) {
        try {
          await opts.lock?.release();
        } catch {
          /* ignore */
        }
      }
      return;
    }
    const t0 = performance.now();
    const ms = () => `${String(Math.round(performance.now() - t0))}ms`;
    teardownDbg(id, "persist start", opts.mode, opts.destroy ? "destroy" : "");
    if (handle.persist) {
      if (opts.mode === "final")
        try {
          await handle.persist();
          teardownDbg(id, "persisted", ms());
        } catch (err) {
          console.error("[machines] the machine's state was not saved", err);
        }
    } else if (handle.saveDisk) {
      try {
        const disk = await handle.saveDisk();
        teardownDbg(id, "saveDisk", disk.size, "bytes", ms());
        // Autosave: skip empty so a no-op flush never deletes a prior overlay.
        // Final: empty clears (same posture as saveSnapshot for diskless backends).
        if (disk.size > 0) {
          lastDiskOverlay.set(id, disk);
          await saveDiskOverlay(id, disk);
        } else if (opts.mode === "final") {
          lastDiskOverlay.delete(id);
          await saveDiskOverlay(id, disk);
        }
      } catch (err) {
        console.error("[machines] disk flush failed", err);
      }
    }
    if (handle.saveNvram) {
      try {
        const nvram = await handle.saveNvram();
        teardownDbg(id, "saveNvram", nvram.size, "bytes", ms());
        await saveNvram(id, nvram);
      } catch (err) {
        console.error("[machines] nvram flush failed", err);
      }
    }
    if (opts.mode === "final" && !handle.persist) {
      try {
        const blob = await handle.saveState();
        teardownDbg(id, "saveState", blob.size, "bytes", ms());
        await saveSnapshot(id, blob);
        teardownDbg(id, "snapshot stored", ms());
      } catch (err) {
        console.error("[machines] snapshot failed", err);
      }
    }
    if (opts.destroy) {
      try {
        await handle.destroy();
        teardownDbg(id, "destroyed", ms());
      } catch (err) {
        console.error("[machines] destroy failed", err);
      }
      // Off now, so it writes no more.
      await sharedFilesStored();
      teardownDbg(id, "shared files stored", ms());
      try {
        await opts.lock?.release();
        teardownDbg(id, "lock released", ms());
      } catch {
        /* ignore */
      }
      lastDiskOverlay.delete(id);
    }
  }

  function startDiskAutosave(id: string, getHandle: () => VmHandle | null): void {
    stopAutosave(id);
    if (!getHandle()?.saveDisk) return;
    autosaveTimers.set(
      id,
      setInterval(() => {
        const h = getHandle();
        if (h?.saveDisk) void persistVm(id, h, { mode: "autosave" });
      }, DISK_AUTOSAVE_MS),
    );
  }

  /** After guest HDD IO, pack soon so pagehide has a cached overlay ready.
   *  Don't reset an already-scheduled timer — continuous sector storms would
   *  otherwise push the flush forever. */
  function scheduleDiskAutosave(id: string, getHandle: () => VmHandle | null): void {
    if (!getHandle()?.saveDisk) return;
    if (debounceTimers.has(id)) return;
    debounceTimers.set(
      id,
      setTimeout(() => {
        debounceTimers.delete(id);
        const h = getHandle();
        if (h?.saveDisk) void persistVm(id, h, { mode: "autosave" });
      }, DISK_AUTOSAVE_DEBOUNCE_MS),
    );
  }

  // Browser reload / tab close: dirties are still in the worker — flush every
  // running VM (disk first, then snapshot) before the page dies. Write any
  // cached overlay FIRST so the IDB transaction starts in this turn; the
  // worker round-trip for a fresher pack is best-effort (tab teardown races it).
  unbindPageHide = onPageHide(() => {
    for (const [id, rec] of running) {
      stopAutosave(id);
      const cached = lastDiskOverlay.get(id);
      if (cached && cached.size > 0) void saveDiskOverlay(id, cached);
      void persistVm(id, rec.handle(), {
        mode: "final",
        lock: rec.lock,
        destroy: true,
      });
    }
  });

  // Resolve every backend's catalog once so the list/details can show
  // each VM's OS icon + specs. Keyed by `${backendId}:${profileId}` so profile
  // ids can't collide across backends.
  async function ensureCatalog(): Promise<Map<string, Profile>> {
    if (!catalog) {
      catalog = new Map();
      for (const id of BACKEND_IDS) {
        const backend = await getBackend(id);
        // Backends' Profile typedef (backend-types.ts) and view.ts's
        // Profile interface describe the same shape but `config` differs by
        // declaration style (`Object` vs `Record<string, unknown>`) — cast at
        // this catalog boundary rather than widening either type.
        for (const p of backend.catalog()) catalog.set(`${id}:${p.id}`, p as unknown as Profile);
      }
    }
    return catalog;
  }

  // ── Per-VM network surfacing (plan L9) ──────────────────────────────────
  // While VMs run with a vnet port, keep view.netInfo current: the learned
  // guest IPv6 (addresses appear asynchronously as the guest DHCPs/SLAACs —
  // hence the poll), the guest URL, and the reach policy. The policy is keyed
  // by the guest NIC's MAC; prefer the LEARNED frame-source MAC (the true
  // per-VM identity) over the backend-reported one when they differ.
  let hostIdentity: { hostname: string; pubkey: string } | null = null;
  let identityRequested = false;
  let netPoll: ReturnType<typeof setInterval> | null = null;
  let lastNetJson = "";

  function pickZone(): string {
    const zones = listProxyDnsZones();
    return zones.find((z) => z === "yore.internal") ?? itemAt(zones, 0) ?? "yore.internal";
  }

  function refreshNetInfo(): void {
    if (!view) return;
    if (!identityRequested) {
      identityRequested = true;
      void getIdentity()
        .then((id: { hostname: string; pubkey: string }) => {
          hostIdentity = { hostname: id.hostname, pubkey: id.pubkey };
          refreshNetInfo();
        })
        .catch((e: unknown) => console.warn("[machines] identity:", e));
    }
    const info: Record<string, VmNetInfo> = {};
    for (const [id, rec] of running) {
      const net = rec.handle()?.net;
      if (!net) continue;
      const picked = pickGuestIp6(getPortAddrs(net.portId));
      const mac = picked.mac ?? net.mac;
      const vm = view.vms.get().find((v) => v.id === id);
      const url =
        hostIdentity && vm?.profile
          ? vmGuestUrl(vm.profile.name, hostIdentity.hostname, hostIdentity.pubkey, pickZone())
          : null;
      const policy = getReachPolicy(mac);
      info[id] = {
        mac,
        ip6: picked.ip6,
        ip4: picked.ip4,
        url,
        reachable: !!policy?.reachable,
        portsText: (policy?.ports ?? []).join(", "),
      };
    }
    // Only publish real changes — the poll would otherwise rebuild the
    // details pane (and blur its ports input) every tick.
    const json = JSON.stringify(info);
    if (json === lastNetJson) return;
    lastNetJson = json;
    view.netInfo.set(info);
  }

  function syncNetPoll(): void {
    const want = [...running.values()].some((r) => r.handle()?.net);
    if (want && netPoll == null) netPoll = setInterval(refreshNetInfo, 2000);
    if (!want && netPoll != null) {
      clearInterval(netPoll);
      netPoll = null;
    }
    refreshNetInfo();
  }

  const unsubReach = busOn(TOPIC_REACH_CHANGED, () => {
    refreshNetInfo();
  });

  /** The reach-policy key for a running VM (see refreshNetInfo). */
  function reachMacFor(vmId: string): string | null {
    return view?.netInfo.get()[vmId]?.mac ?? running.get(vmId)?.handle()?.net?.mac ?? null;
  }

  function onReachToggle(vmId: string, reachable: boolean): void {
    const mac = reachMacFor(vmId);
    if (!mac) return;
    const prev = getReachPolicy(mac);
    setReachPolicy(mac, { reachable, ports: prev?.ports ?? [] });
  }

  function onReachPorts(vmId: string, text: string): void {
    const mac = reachMacFor(vmId);
    if (!mac) return;
    const prev = getReachPolicy(mac);
    setReachPolicy(mac, { reachable: prev?.reachable ?? false, ports: parsePortList(text) });
  }

  async function refresh(): Promise<void> {
    if (!view) return;
    const [vms, cat] = await Promise.all([listVms(), ensureCatalog()]);
    const curSel = view.selectedId.get();
    if (curSel && !vms.some((v) => v.id === curSel)) view.selectedId.set(null);
    const enriched = vms.map((vm) => {
      const profile = cat.get(`${vm.backendId}:${vm.profileId}`);
      return { ...vm, profile, icon: profile?.icon };
    });
    view.vms.set(enriched);
    view.runningIds.set(new Set(running.keys()));
    view.statusText.set(
      vms.length ? `${String(vms.length)} machine${vms.length === 1 ? "" : "s"}` : "No machines",
    );
    refreshNetInfo();
  }

  // "New" opens a modal window with the searchable OS gallery, attached as a
  // sheet to the manager window (mountWindow's `sheet` + `noTaskButton`
  // options — gui-app.ts's mountToolkitWindow is the generic ad-hoc/sheet
  // mount seam for exactly this shape).
  async function openGallery(): Promise<void> {
    // appWindows("machines") includes running-VM windows too (same app id,
    // instance-keyed) — the manager is the one titled "Machines" (mountWindow
    // sets the `name` attr from the manifest title). screen-host.ts owns the
    // DOM lookup.
    const managerWin = findManagerWindow();
    if (!managerWin) return;
    // ONE tile per operating system. An OS bootable under several engines
    // (same profile id in more than one backend's catalog — e.g. classic x86
    // images run by both v86 and QEMU) collapses into one tile carrying every
    // engine that can run it, in the gallery's order (first = default).
    // Which engine actually launches is the footer dropdown's job, not a
    // per-OS prompt.
    const entries: GalleryEntry[] = [];
    const byId = new Map<string, GalleryEntry>();
    const enginesSeen = new Set<string>();
    const backendIds = galleryBackendIds();
    for (const id of backendIds) {
      const backend = await getBackend(id);
      for (const profile of backend.catalog()) {
        const existing = byId.get(profile.id);
        if (existing) {
          existing.engines.push(id);
        } else {
          const entry: GalleryEntry = { profile: profile as unknown as Profile, engines: [id] };
          byId.set(profile.id, entry);
          entries.push(entry);
        }
        enginesSeen.add(id);
      }
    }

    // Dropdown choices: Automatic (each OS on its default engine) + every
    // engine present in the catalog, in the gallery's order.
    const engineOptions = [
      { value: "", label: "Automatic" },
      ...backendIds
        .filter((id) => enginesSeen.has(id))
        .map((id) => ({
          value: id,
          label: backendLabel(id),
        })),
    ];

    const win = new Window({
      frame: {
        name: "machines-gallery",
        noTaskButton: true,
        width: 560,
        height: 400,
        minWidth: 360,
        minHeight: 280,
      },
    }).title("New Virtual Machine");

    async function confirm(entry: GalleryEntry | null | undefined): Promise<void> {
      if (!entry) return;
      // The footer dropdown chooses the engine: a specific pick wins when the
      // OS supports it; Automatic (or an unsupported pick) uses the default.
      const picked = galleryView.handle.engine.get();
      const backendId = picked && entry.engines.includes(picked) ? picked : entry.engines[0];
      if (!backendId) {
        await alertDialog("This computer can’t run that machine.");
        return;
      }
      const rec = await createVm({
        name: entry.profile.name,
        backendId,
        profileId: entry.profile.id,
      });
      view?.selectedId.set(rec.id);
      const closing = win.close(true);
      const refreshing = refresh();
      await Promise.all([closing, refreshing]);
    }

    const galleryView: GalleryViewHandle = buildGalleryView(win, {
      entries,
      engineOptions,
      onCancel: () => void win.close(null),
      onConfirm: (entry) => confirm(entry),
      onOk: () => confirm(galleryView.handle.selected.get()),
    });
    win.onUnload(() => {
      galleryView.dispose();
    });
    await win.showDialog(null, managerWin);
  }

  // "Settings" opens a sheet on the manager window (same shape as the New
  // gallery): General (rename) + one row per backend-declared hardware knob
  // (Backend.settingsFields — see backends/backend-types.ts). The picked
  // values are normalized against the profile defaults and stored as the VM
  // record's `overrides`, merged over profile.config at boot.
  let settingsOpenFor: string | null = null;
  async function openSettings(): Promise<void> {
    const id = view?.selectedId.get();
    if (!id || running.has(id) || settingsOpenFor === id) return;
    const managerWin = findManagerWindow();
    if (!managerWin) return;
    const vmId = id;
    const vms = await listVms();
    const found = vms.find((v) => v.id === vmId);
    if (!found) return;
    // Re-bound so the narrowed types flow into the hoisted `save` below.
    const vm = found;
    const backend = await getBackend(vm.backendId);
    const profile = backend.catalog().find((p: { id: string }) => p.id === vm.profileId);
    if (!profile) return;
    const fields = (backend.settingsFields?.(profile) ?? []) as SettingsFieldSpec[];

    // Each field declares its own effective default (the backend alone knows
    // it — a key can be absent from config yet still have a derived default,
    // e.g. v86's boot_order). Current value = stored override, else default.
    const defaults: Record<string, unknown> = {};
    const initial: Record<string, unknown> = {};
    for (const f of fields) {
      defaults[f.key] = f.default;
      initial[f.key] = vm.overrides?.[f.key] ?? f.default;
    }

    async function save(result: SettingsResult): Promise<void> {
      const trimmed = result.name.trim();
      const taken = vms.filter((v) => v.id !== vmId).map((v) => v.name);
      const name = trimmed ? dedupeName(trimmed, taken) : vm.name;
      const overrides = normalizeOverrides(result.values, defaults);
      // A backend snapshot bakes the old hardware in (v86's save-state is
      // full guest RAM) — restoring it under different hardware would be
      // stale/incompatible, so changing hardware discards the saved state
      // (with consent; cancelling keeps everything unchanged). The persistent
      // hard-disk overlay is kept — disk ≠ RAM snapshot.
      const hwChanged = JSON.stringify(overrides ?? {}) !== JSON.stringify(vm.overrides ?? {});
      if (hwChanged && (await loadSnapshot(vmId))) {
        // Screen modal on purpose: this is raised from inside the per-VM
        // Settings window, which is itself hand-mounted as a sheet on the
        // manager (`mountWindow({ sheet: managerWin })`). Parenting here would
        // stack a second sheet on that same manager window — untested, and the
        // shell has no nested-sheet pattern.
        const ok = await confirmDialog(
          "Change the hardware? The machine’s saved state will be lost. Its disk stays.",
          { title: "Change Hardware", okLabel: "Change", destructive: true },
        );
        if (!ok) return;
        await deleteSnapshot(vmId);
      }
      await updateVmSettings(vmId, { name, overrides });
      const closing = win.close(true);
      settingsOpenFor = null;
      const refreshing = refresh();
      await Promise.all([closing, refreshing]);
    }

    async function resetDisk(): Promise<void> {
      // Screen modal — raised from inside the per-VM Settings sheet (see above).
      const ok = await confirmDialog(
        "Erase this machine’s disk? Programs and files in the machine will be lost.",
        { title: "Reset Disk", okLabel: "Erase", destructive: true },
      );
      if (!ok) return;
      await deleteDiskOverlay(vmId);
      await deleteSnapshot(vmId);
      // The pristine disk starts with the machine's factory settings too.
      await deleteNvram(vmId);
      const closing = win.close(true);
      settingsOpenFor = null;
      const refreshing = refresh();
      await Promise.all([closing, refreshing]);
    }

    settingsOpenFor = id;
    const retirement = environmentOf(managerWin).retirement;
    const win = new Window({
      frame: {
        name: "machines-settings",
        noTaskButton: true,
        width: 420,
        height: 420,
        minWidth: 320,
        minHeight: 260,
      },
    }).title(`${vm.name} — Settings`);
    const settingsView = buildSettingsView(win, {
      vmName: vm.name,
      fields,
      initial,
      onCancel: () => {
        retirement.own(win.close(null));
        settingsOpenFor = null;
      },
      onOk: (result) => {
        retirement.own(save(result));
      },
      onResetDisk: () => {
        retirement.own(resetDisk());
      },
    });
    win.onUnload(() => {
      settingsView.dispose();
      settingsOpenFor = null;
    });
    await win.showDialog(null, managerWin);
  }

  // ── OS-image download flow (issue #605) ─────────────────────────────────
  // A profile whose disk image part-streams from the network gets it
  // downloaded ONCE into the machines image store (image-store.ts) before the
  // first boot; the backend then serves guest disk reads from the local bytes
  // — offline, with no mid-run network stalls. Cancel keeps every completed
  // segment, so starting the machine again resumes where it left off.

  async function ensureImagesInstalled(assets: ImageAsset[]): Promise<boolean> {
    for (const asset of assets) {
      const have = await installedBytes(asset);
      if (have >= asset.size) continue;
      // Quota guard: refuse to commit to a multi-GB download that can't fit.
      const shortfall = await quotaShortfall(asset.size - have);
      if (shortfall) {
        await alertDialog(shortfall, { parent: findManagerWindow() });
        return false;
      }
      if (!(await runImageDownload(asset, have))) return false;
    }
    return true;
  }

  // One asset's download sheet (prompt → progress → done). Resolves true when
  // the image is fully stored, false on cancel (Escape/×/Cancel all abort the
  // in-flight fetches via the shared AbortController).
  async function runImageDownload(asset: ImageAsset, resumeBytes: number): Promise<boolean> {
    const managerWin = findManagerWindow();
    const ctl = new AbortController();
    const win = new Window({
      frame: {
        name: "machines-download",
        noTaskButton: true,
        width: 440,
        height: 190,
        minWidth: 360,
        minHeight: 160,
      },
    }).title(`Download ${asset.name}`);
    const dlView: DownloadViewHandle = buildDownloadView(win, {
      imageName: asset.name,
      size: asset.size,
      resumeBytes,
      onCancel: () => void win.close(false),
      onDownload: () => {
        start();
      },
    });
    win.onUnload(() => {
      dlView.dispose();
      ctl.abort();
    });
    function start(): void {
      dlView.handle.setPhase("downloading");
      downloadImage(asset, {
        signal: ctl.signal,
        onProgress: (p) => {
          dlView.handle.setProgress(p);
        },
      })
        .then(() => win.close(true))
        .catch((err: unknown) => {
          if (ctl.signal.aborted) return; // the close handler resolved it
          console.error("[machines] image download failed", err);
          const msg = (err as { message?: string } | undefined)?.message ?? String(err);
          dlView.handle.setError(`The download stopped: ${msg}. Click Download to continue.`);
        });
    }
    const result = await win.showDialog(
      null,
      managerWin,
      managerWin ? undefined : desktopEnvironment(),
    );
    return result === true;
  }

  // "Images" opens the Disk Images sheet: the store's contents with size,
  // state, and per-row Remove (the same uninstall as deleting the image's
  // folder in Filer).
  let imagesOpen = false;
  async function openImages(): Promise<void> {
    if (imagesOpen) return;
    const managerWin = findManagerWindow();
    if (!managerWin) return;
    imagesOpen = true;
    const win = new Window({
      frame: {
        name: "machines-images",
        noTaskButton: true,
        width: 500,
        height: 340,
        minWidth: 380,
        minHeight: 220,
      },
    }).title("Disk Images");
    const imagesView: ImagesViewHandle = buildImagesView(win, {
      onClose: () => void win.close(null),
      onRemove: (row) => remove(row),
    });
    const reload = async () => {
      imagesView.handle.rows.set(await listInstalledImages());
    };
    async function remove(row: InstalledImageRow): Promise<void> {
      // Screen modal — raised from inside the Disk Images sheet (see above).
      const ok = await confirmDialog(
        `Remove “${row.name}”? A machine that needs it downloads it again.`,
        { title: "Remove Image", okLabel: "Remove" },
      );
      if (!ok) return;
      await removeImage(row.dirPath);
      await reload();
    }
    environmentOf(managerWin).retirement.own(reload());
    win.onUnload(() => {
      imagesView.dispose();
      imagesOpen = false;
    });
    await win.showDialog(null, managerWin);
  }

  async function bootVm(id: string | null): Promise<void> {
    if (!id || hasQuit || running.has(id)) return;
    const going = starting.get(id);
    if (going) {
      if (!going.closing.signal.aborted) return going.done;
      await going.done.catch(() => {});
      return bootVm(id);
    }
    const closing = new AbortController();
    const done = startVm(id, closing).finally(() => starting.delete(id));
    starting.set(id, { done, closing });
    return done;
  }

  async function startVm(id: string, closing: AbortController): Promise<void> {
    const isClosed = () => closing.signal.aborted;
    const previousFinalization = finalizing.get(id);
    if (previousFinalization) {
      await previousFinalization;
      finalizing.delete(id);
    }
    // A new start gets a window of its own: this one's buttons are the old start's.
    const old = failed.get(id);
    if (old && !(await closeWindow(old))) return;
    const vmId = id;
    const vms = await listVms();
    const found = vms.find((v) => v.id === vmId);
    if (!found) return;
    // Re-bound so the narrowed types flow into the hoisted `save` below.
    const vm = found;
    // Cross-tab fence BEFORE touching disk/snapshot/images: two tabs that
    // both boot the same VM would each load the overlay into a separate
    // emulator and last-Power-Off-wins on flush — silent guest FS loss.
    // navigator.locks drops the claim if this tab dies, so a crash can't
    // wedge the VM forever. Same-tab re-entry is already caught by `running`.
    const lock = await acquireResourceLock(vmLockName(vmId));
    if (!lock) {
      await alertDialog(`“${vm.name}” is running in another tab. Turn it off there first.`, {
        parent: findManagerWindow(),
      });
      return;
    }
    const releaseLock = () => lock.release();

    const backend = await getBackend(vm.backendId);
    const catalogProfile = backend.catalog().find((p: { id: string }) => p.id === vm.profileId);
    if (!catalogProfile) {
      await releaseLock();
      await alertDialog(`${backend.label} can’t run “${vm.name}”.`, {
        parent: findManagerWindow(),
      });
      return;
    }
    // Apply the VM's Settings overrides (keys declared by the backend's
    // settingsFields) over the profile's backend-private config — the one
    // sanctioned merge point (see backends/backend-types.ts).
    const profile = vm.overrides
      ? {
          ...catalogProfile,
          config: mergeVmConfig(catalogProfile.config, vm.overrides),
        }
      : catalogProfile;
    // One-time OS-image download (issue #605): make sure every part-streamed
    // image the backend declares is in the local store before booting; the
    // backend's boot() then reads it from there. Cancel abandons the boot.
    const assets = backend.imageAssets?.(catalogProfile) ?? [];
    if (assets.length && !(await ensureImagesInstalled(assets))) {
      await releaseLock();
      return;
    }
    const savedState = await loadSnapshot(id);
    const diskOverlay = await loadDiskOverlay(id);
    const nvram = await loadNvram(id);

    // Machines was quit meanwhile.
    if (isClosed()) {
      await releaseLock();
      return;
    }

    let handle: VmHandle | null = null;
    let paused = false;

    // A window of this machine that closed a moment ago is still there while it
    // fades, and its Unload is over: it is not to be this start's.
    clearInstanceCache("machines", vm.id);
    const {
      win,
      value: { handle: vmView },
    } = await mountToolkitInstanceWindow(
      {
        app: "machines",
        instanceKey: vm.id,
        title: "machines:" + vm.id,
        label: vm.name,
        minimized: true,
        width: 720,
        height: 460,
        minWidth: 360,
        minHeight: 280,
      },
      (window) =>
        buildVmView(window, {
          onPause: () => {
            if (!handle) return;
            paused = !paused;
            if (paused) handle.pause();
            else handle.resume();
            vmView.statusText.set(`${vm.name} — ${paused ? "paused" : "running"}`);
          },
          onReset: () => handle?.reset(),
          onInsertCd: () => insertCdImage(),
          onEjectCd: () => ejectCd(),
          onInsertToolsDisc: (pkgId) => insertToolsDisc(pkgId),
          onPowerOff: () => {
            powerOff();
          },
          onMonitorCommand: (cmd) => {
            // The QEMU human monitor is line-oriented; append CR (readline's
            // line terminator). No local echo — the monitor echoes input back
            // through the same channel, so the parser renders it.
            handle?.monitor?.write(new TextEncoder().encode(cmd + "\r"));
          },
        }),
    ).catch(async (error: unknown) => {
      await releaseLock();
      throw error;
    });

    // Machines was quit while the window was made.
    if (isClosed()) {
      try {
        await closeWindow(win);
      } finally {
        await releaseLock();
      }
      return;
    }

    const errMessage = (err: unknown): string =>
      (err as { message?: string } | undefined)?.message ?? String(err);
    const currentCdState = () => (vmView.cdMediaInserted.get() ? "inserted" : "empty");

    const canInsert = () => !!(handle?.insertCd ?? handle?.insertCdFile);
    const insertDisc = async (path: string, label: string, hint: string): Promise<void> => {
      if (!handle || !canInsert()) return;
      vmView.cdMediaBusy.set(true);
      vmView.statusText.set(`${vm.name} — inserting ${label}…`);
      try {
        if (handle.insertCdFile) await handle.insertCdFile(path);
        else {
          const { readBlob } = await import("../../sdk/system/files.ts");
          await handle.insertCd?.(await (await readBlob(path)).arrayBuffer());
        }
        vmView.cdMediaInserted.set(nextCdMediaState(currentCdState(), "insert") === "inserted");
        vmView.statusText.set(`${vm.name} — inserted ${label} (${hint})`);
      } catch (err) {
        console.error("[machines] insert CD failed", err);
        vmView.statusText.set(`${vm.name} — insert CD failed: ${errMessage(err)}`);
      } finally {
        vmView.cdMediaBusy.set(false);
      }
    };

    const ejectCd = async (): Promise<void> => {
      if (!handle?.ejectCd || !vmView.cdMediaInserted.get()) return;
      vmView.cdMediaBusy.set(true);
      vmView.statusText.set(`${vm.name} — ejecting CD…`);
      try {
        await handle.ejectCd();
        vmView.cdMediaInserted.set(nextCdMediaState(currentCdState(), "eject") === "inserted");
        vmView.statusText.set(`${vm.name} — CD ejected`);
      } catch (err) {
        console.error("[machines] eject CD failed", err);
        vmView.statusText.set(`${vm.name} — eject CD failed: ${errMessage(err)}`);
      } finally {
        vmView.cdMediaBusy.set(false);
      }
    };

    // "Insert CD Image…": pick a disc image from Yore's files and hot-insert it
    // into the running guest's optical drive (VirtualBox's optical-drive menu).
    // Standard tools ISOs (VirtIO, SPICE, VMware Tools) go in this way too —
    // download the upstream ISO into pc, then insert it. Wired up for backends
    // that expose insertCd (v86 and QEMU); the indicator stays inert otherwise
    // (vmView.canControlCd).
    const insertCdImage = async (): Promise<void> => {
      if (!canInsert()) return;
      try {
        const path = await openFileDialog({
          title: "Insert CD Image",
          folder: folder("home"),
          okLabel: "Insert",
          parent: win,
        });
        if (!path) return;
        await insertDisc(path, path.split("/").pop() ?? "CD image", "guest: mount /dev/sr0 /mnt");
      } catch (err) {
        console.error("[machines] insert CD image failed", err);
        vmView.statusText.set(`${vm.name} — insert CD failed: ${errMessage(err)}`);
      }
    };

    // Insert a mirrored upstream tools disc (#641): download it on demand via
    // the disc-package system (ensurePackageFile runs the Setup wizard → verify
    // → persist, or re-uses an already-installed copy) and hot-insert the raw
    // .iso bytes into the running guest's optical drive. A Windows guest then
    // installs the drivers/agents from it. Same insertCd path as a hand-picked
    // .iso; only the source differs.
    const insertToolsDisc = async (pkgId: string): Promise<void> => {
      if (!canInsert()) return;
      try {
        const { getPackage } = await import("../../sdk/system/packages/registry.ts");
        const title = getPackage(pkgId).title;
        vmView.statusText.set(`${vm.name} — fetching ${title}…`);
        const { ensurePackageFile } = await import("../../sdk/system/packages/blob.ts");
        await insertDisc(await ensurePackageFile(pkgId), title, "guest: run its installer");
      } catch (err) {
        // CancelError = the user backed out of the Setup wizard; just restore
        // the running status rather than flashing a failure.
        const e = err as { name?: string; message?: string } | undefined;
        if (e?.name === "CancelError") {
          vmView.statusText.set(`${vm.name} — running`);
          return;
        }
        console.error("[machines] insert tools disc failed", err);
        vmView.statusText.set(`${vm.name} — insert failed: ${e?.message ?? errMessage(err)}`);
      }
    };

    // Power Off (#436): try a CLEAN qemu-guest-agent shutdown first — probe
    // the agent on the backend's serial channel (v86: COM2/ttyS1); when it
    // answers, issue guest-shutdown and give the guest a grace period to halt
    // before the hard stop (closeWindow → snapshot + destroy). No agent / no
    // serial channel (Mini vMac) → hard stop immediately, exactly as before.
    // A second click during the grace period hard-stops at once.
    const vmRetirement = environmentOf(win).retirement;
    let shuttingDown: Promise<boolean> | null = null;
    /** Resolves with false when the window stayed open. */
    const shutDown = (): Promise<boolean> => {
      if (shuttingDown) return shuttingDown;
      const chan = handle?.serial?.(1);
      if (!chan) return closeWindow(win);
      shuttingDown = (async () => {
        const qga = createQgaClient(chan);
        try {
          await qga.sync({ timeoutMs: QGA_PROBE_TIMEOUT_MS });
          vmView.statusText.set(`${vm.name} — shutting down…`);
          await qga.shutdown("powerdown");
          await new Promise((r) => setTimeout(r, QGA_SHUTDOWN_GRACE_MS));
        } catch {
          // no agent (probe timeout) or shutdown refused — hard stop
        } finally {
          qga.dispose();
        }
        return closeWindow(win);
      })().finally(() => {
        shuttingDown = null;
      });
      return shuttingDown;
    };
    const powerOff = (): void => {
      vmRetirement.own(shuttingDown ? closeWindow(win) : shutDown());
    };

    // From here to its end the machine needs the packages it runs from.
    const use: MachineUse = {
      name: vm.name,
      packages: backend.packages?.(profile) ?? [],
      stop: async () => {
        if (!isClosed()) await shutDown();
        if (!isClosed()) return false;
        await starting.get(id)?.done.catch(() => {});
        await finalizing.get(id); // its last save
        return using.get(id) !== use;
      },
    };
    const endUse = (): void => {
      if (using.get(id) === use) using.delete(id);
    };
    using.set(id, use);

    vmView.statusText.set(`${vm.name} — booting…`);
    // Boot asset-download progress (the BootProgress seam, #428-A). A backend
    // that streams its OS image (v86 from i.copy.sh) reports download progress
    // — including AFTER boot() resolves at construction — so the status bar
    // shows a live percentage instead of a blank canvas, then flips to
    // "running" on the done event. `downloading` guards the post-boot "running"
    // set so it never clobbers an in-flight download; backends that stream
    // nothing (mock, Mini vMac, a v86 save-state restore) never fire it and
    // fall through to "running" as before.
    let downloading = false;
    const isDownloading = () => downloading;
    const onProgress = (p: BootProgress): void => {
      if (p.error) {
        // A fatal asset/disk error (e.g. a lazy-disk part fetch failed) — the
        // guest can't keep running; surface it instead of only logging.
        downloading = false;
        vmView.statusText.set(`${vm.name} — ${p.error}`);
        return;
      }
      if (p.done) {
        downloading = false;
        vmView.statusText.set(`${vm.name} — running`);
        return;
      }
      downloading = true;
      vmView.statusText.set(`${vm.name} — ${formatBootProgress(p)}`);
    };
    // Release the cross-tab claim when the VM window closes — AFTER any
    // disk/snapshot flush so a waiting tab can't load a pre-flush overlay.
    // Until the machine runs, all of that is its start's to do (below).
    win.onUnload(() => {
      closing.abort();
      if (failed.get(id) === win) failed.delete(id);
      if (!handle) return;
      stopAutosave(id);
      const saving = persistVm(id, handle, {
        mode: "final",
        lock,
        destroy: true,
      });
      endUse();
      vmRetirement.own(saving);
      observeMachinesFailure(saving, "[machines] power-off failed");
      const runningVm = running.get(id);
      if (runningVm?.win !== win) return;
      running.delete(id);
      syncNetPoll();
      vmRetirement.own(refresh());
    });

    try {
      // vmView.screenHost is a retained Box. The backend composes its retained
      // Canvas or TerminalSurface into it; screen-host.ts only handles the
      // value-only guest geometry used to fit the window.
      handle = await bootGuestScreen(
        vmView.screenHost,
        backend,
        profile,
        savedState,
        onProgress,
        diskOverlay,
        nvram,
        vm.id,
        closing.signal,
      );
    } catch (err) {
      // Nothing to flush: free the claim, so that another tab can start this
      // machine without waiting for the failed window to be closed.
      endUse();
      await releaseLock();
      if (isClosed()) return;
      failed.set(id, win);
      console.error("[machines] boot failed", err);
      const msg = (err as { message?: string } | undefined)?.message ?? err;
      if (typeof msg === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
      vmView.statusText.set(`${vm.name} — failed to start: ${String(msg)}`);
      return;
    }
    // Its window was closed meanwhile: nobody can see it, or turn it off.
    if (isClosed()) {
      try {
        await endUnseen(handle);
      } finally {
        endUse();
        await releaseLock();
      }
      return;
    }
    if (handle.display) fitWindowToGuest(win, vmView.screenHost, handle.display);
    if (!isDownloading()) vmView.statusText.set(`${vm.name} — running`);
    // The guest turned the machine off itself (Special ▸ Shut Down): that is a
    // Power Off whose save and teardown the manager still owes.
    handle.onPowerOff?.(({ reason, error }) => {
      teardownDbg(id, "guest powered off:", reason, error ? "(error)" : "");
      if (error) {
        vmView.statusText.set(`${vm.name} — stopped: ${reason}`);
        return;
      }
      vmView.statusText.set(`${vm.name} — shut down`);
      const closing = closeWindow(win);
      vmRetirement.own(closing);
      observeMachinesFailure(closing, "[machines] guest power-off close failed");
    });
    // Populate the VirtualBox-style device cluster from the backend's reported
    // hardware, and make the CD/DVD indicator interactive only when this
    // backend supports removable media (v86 and QEMU do; Mini vMac has no
    // optical drive).
    if (handle.devices) vmView.devices.set(handle.devices);
    if (canInsert()) vmView.canControlCd.set(true);
    // VirtualBox-style status-bar LEDs: backends that observe per-device IO
    // (NIC frames, audio PCM, …) pulse through onActivity; the view flashes
    // the matching glyph. No-op when the backend omits the channel.
    // HDD pulses also debounce a disk autosave so a reload soon after a guest
    // write has a main-thread-cached overlay for pagehide.
    handle.onActivity?.((key) => {
      vmView.noteActivity(key);
      if (key.kind === "hdd") scheduleDiskAutosave(id, () => handle);
    });
    // Debug Console: when the backend exposes a monitor channel (QEMU always
    // does), enable the toolbar toggle and stream the monitor bytes through
    // the pure parser into the console's signals. The channel keeps a single
    // onData handler; capping scrollback keeps a long session's memory bounded
    // (older lines scroll off the top, as a console).
    if (handle.monitor) {
      vmView.hasMonitor.set(true);
      const parser = createMonitorParser();
      const dec = new TextDecoder();
      const MAX_LINES = 2000;
      handle.monitor.onData((bytes: Uint8Array) => {
        const { lines, partial } = parser.push(dec.decode(bytes, { stream: true }));
        if (lines.length) {
          const next = [...vmView.monitorLines.get(), ...lines];
          vmView.monitorLines.set(next.length > MAX_LINES ? next.slice(-MAX_LINES) : next);
        }
        vmView.monitorPartial.set(partial);
      });
    }

    running.set(id, { win, handle: () => handle, powerOff, lock });
    syncNetPoll();
    startDiskAutosave(id, () => handle);
    await markBooted(id, Date.now());

    const refreshing = refresh();

    showWindowGroup(win);
    await refreshing;
  }

  function powerOffSelected(): void {
    const id = view?.selectedId.get();
    const rec = id && running.get(id);
    if (rec) rec.powerOff();
  }

  async function removeSelected(): Promise<void> {
    const id = view?.selectedId.get();
    if (!id || running.has(id)) return;
    const ok = await confirmDialog(
      "Delete this machine? Its disk and everything on it will be lost.",
      {
        parent: findManagerWindow(),
        title: "Delete Machine",
        okLabel: "Delete",
        destructive: true,
      },
    );
    if (!ok) return;
    await deleteVm(id);
    view?.selectedId.set(null);
    await refresh();
  }

  const app = toolkitApp(
    context,
    {
      app: "machines",
      title: "Machines",
      singleton: true,
      minimized: true,
      width: 720,
      height: 440,
      minWidth: 480,
      minHeight: 300,
    },
    (window) => {
      const mounted = buildMachinesView(window, {
        onNew: () => openGallery(),
        onSettings: () => openSettings(),
        onStart: () => bootVm(view?.selectedId.get() ?? null),
        onPowerOff: () => {
          powerOffSelected();
        },
        onRemove: () => removeSelected(),
        onImages: () => openImages(),
        onSelect: (id) => view?.selectedId.set(id),
        onReachToggle,
        onReachPorts,
      });
      view = mounted.handle;
      observeMachinesFailure(refresh(), "[machines] refresh failed");
      return mounted;
    },
    {
      onShow: () => refresh(),
      onQuit: (quittingView) => {
        quittingView.dispose();
        hasQuit = true;
        // Force-quit / kill path. Return the disk→snapshot→destroy chain so
        // the registry keeps storage bound until every guest has flushed and
        // released its worker. The same chain runs on Power Off / pagehide.
        unbindPageHide?.();
        unbindPageHide = null;
        unsubReach();
        if (netPoll != null) {
          clearInterval(netPoll);
          netPoll = null;
        }
        const saves: Promise<void>[] = [];
        for (const [id, { done, closing }] of starting) {
          closing.abort();
          // (One without a window yet may be asking the user something.)
          if (using.has(id)) saves.push(done.catch(() => {}));
        }
        for (const [id, { handle, lock: held }] of running) {
          stopAutosave(id);
          saves.push(
            persistVm(id, handle(), {
              mode: "final",
              lock: held,
              destroy: true,
            }),
          );
        }
        // (Those whose windows are closed already.)
        saves.push(...finalizing.values());
        running.clear();
        using.clear();
        return Promise.all(saves)
          .then(() => {})
          .finally(() => machineHost()?.quitting?.());
      },
    },
  );
  return app;
}

export function create(context: AppFactoryContext) {
  return createMachines(context);
}
