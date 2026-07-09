// dom-host.js — Machines' DOM-owning orchestration: singleton manager
// window (via toolkitApp), the "New Virtual Machine" gallery sheet (built
// manually — mountWindow's `sheet` option isn't modeled by gui-app.ts's
// toolkitApp/mountToolkitInstanceWindow, same seam filer's openFiler would
// reach for), per-VM instance-keyed windows, catalog resolution, and
// persistence wiring. The reactive chrome lives in view.ts/gallery-view.ts/
// vm-view.ts; this file is the one place that boots backends, mounts real
// DOM (the guest screen), and drives IndexedDB.

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");
import { toolkitApp, windowChrome } from "../../gui-app.ts";
import { mountWindow } from "../../app-mount.js";
import { appWindows } from "../../app-registry.js";
import { showWindowGroup, closeWindow, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { confirmDialog } from "../../dialog.js";
import { listVms, deleteVm, createVm, loadSnapshot, saveSnapshot, markBooted } from "./store.ts";
import { GALLERY_BACKEND_IDS, getBackend } from "./backends/registry.js";
import { buildMachinesView } from "./view.ts";
import { buildGalleryView } from "./gallery-view.ts";
import { buildVmView } from "./vm-view.ts";

function tkMount() {
  const mount = document.createElement("div");
  mount.className = "tk-mount";
  mount.style.cssText = "width:100%;height:100%;min-width:0;min-height:0;";
  return mount;
}

// Size the VM window to the guest's native screen resolution (capped to the
// viewport) so it opens at a sensible size instead of a fixed default with
// scrollbars. v86 sets the <canvas> width/height attributes when the guest
// changes video mode, so we watch those and re-fit; style.css's max-*/auto
// sizing scales the screen to contain within the host, so it's never clipped
// or scrolled. Ported verbatim from the classic vm-window.js.
function fitWindowToGuest(win, host) {
  const canvas = host.querySelector("canvas");
  if (!canvas) return;
  const CHROME_W = 6; // borders
  const CHROME_H = 58; // toolbar + statusbar + borders
  const apply = () => {
    const gw = canvas.width;
    const gh = canvas.height;
    if (!gw || !gh) return;
    const w = Math.min(gw + CHROME_W, Math.round(window.innerWidth * 0.95));
    const h = Math.min(gh + CHROME_H, Math.round(window.innerHeight * 0.92));
    win.style.width = w + "px";
    win.style.height = h + "px";
  };
  apply();
  // Re-fit when the guest switches resolution (e.g. text → graphical).
  new MutationObserver(apply).observe(canvas, {
    attributes: true,
    attributeFilter: ["width", "height"],
  });
}

export function createMachines() {
  let view = null;
  let catalog = null; // Map<`${backendId}:${profileId}`, Profile>
  const running = new Map(); // vmId -> { win, handle: () => VmHandle|null }

  // Resolve every gallery backend's catalog once so the list/details can show
  // each VM's OS icon + specs. Keyed by `${backendId}:${profileId}` so profile
  // ids can't collide across backends.
  async function ensureCatalog() {
    if (!catalog) {
      catalog = new Map();
      for (const id of GALLERY_BACKEND_IDS) {
        const backend = await getBackend(id);
        for (const p of backend.catalog()) catalog.set(`${id}:${p.id}`, p);
      }
    }
    return catalog;
  }

  async function refresh() {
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
      vms.length ? `${vms.length} machine${vms.length === 1 ? "" : "s"}` : "No machines",
    );
  }

  // "New" opens a modal window with the searchable OS gallery, attached as a
  // sheet to the manager window (mountWindow's `sheet` + `noTaskButton`
  // options — gui-app.ts's toolkitApp doesn't model those, so this window is
  // mounted directly, reusing the same tk-mount + windowChrome bridge).
  async function openGallery() {
    // appWindows("machines") includes running-VM windows too (same app id,
    // instance-keyed) — the manager is the one titled "Machines" (mountWindow
    // sets the `name` attr from the manifest title).
    const managerWin = appWindows("machines").find((w) => w.getAttribute("name") === "Machines");
    if (!managerWin) return;
    const entries = [];
    for (const id of GALLERY_BACKEND_IDS) {
      const backend = await getBackend(id);
      for (const profile of backend.catalog()) entries.push({ backendId: id, profile });
    }

    let win = null;
    let galleryView = null;
    async function confirm(entry) {
      if (!entry) return;
      const rec = await createVm({
        name: entry.profile.name,
        backendId: entry.backendId,
        profileId: entry.profile.id,
      });
      view.selectedId.set(rec.id);
      closeWindow(win);
      refresh();
    }

    win = await mountWindow({
      app: "machines",
      title: "New Virtual Machine",
      sheet: managerWin,
      noTaskButton: true,
      width: 560,
      height: 400,
      minWidth: 360,
      minHeight: 280,
      styles: [styleSheet],
      body: tkMount,
      setup(w, root) {
        w._onDialogDismiss = () => closeWindow(w);
        const mount = root.querySelector(".tk-mount");
        galleryView = buildGalleryView(windowChrome(w, mount), {
          entries,
          onCancel: () => closeWindow(w),
          onConfirm: (entry) => confirm(entry),
          onOk: () => confirm(galleryView.selected.get()),
        });
      },
    });
  }

  async function bootVm(id) {
    if (!id || running.has(id)) return;
    const vms = await listVms();
    const vm = vms.find((v) => v.id === id);
    if (!vm) return;
    const backend = await getBackend(vm.backendId);
    const profile = backend.catalog().find((p) => p.id === vm.profileId);
    if (!profile) return;
    const savedState = await loadSnapshot(id);

    let handle = null;
    let paused = false;
    const win = await mountWindow({
      app: "machines",
      instanceKey: vm.id,
      title: "machines:" + vm.id,
      label: vm.name,
      minimized: true,
      width: 720,
      height: 460,
      minWidth: 360,
      minHeight: 280,
      styles: [styleSheet],
      body: tkMount,
      async setup(w, root) {
        const mount = root.querySelector(".tk-mount");
        const vmView = buildVmView(windowChrome(w, mount), {
          onPause: () => {
            if (!handle) return;
            paused = !paused;
            if (paused) handle.pause();
            else handle.resume();
            vmView.statusText.set(`${vm.name} — ${paused ? "paused" : "running"}`);
          },
          onReset: () => handle?.reset(),
          onPowerOff: () => closeWindow(w),
        });
        vmView.statusText.set(`${vm.name} — booting…`);
        try {
          // vmView.screenHost is Widget.hostEl's opaque `unknown` — cast at
          // this DOM boundary (dom-host.js), same as filer's pathBarHost/
          // bodyHost casts.
          const host = /** @type {HTMLElement} */ (vmView.screenHost);
          handle = await backend.boot(host, profile, savedState);
        } catch (err) {
          console.error("[machines] boot failed", err);
          vmView.statusText.set(`${vm.name} — failed to start: ${err?.message || err}`);
          return;
        }
        vmView.statusText.set(`${vm.name} — running`);
        fitWindowToGuest(w, /** @type {HTMLElement} */ (vmView.screenHost));
      },
    });

    running.set(id, { win, handle: () => handle });
    await markBooted(id, Date.now());

    // Two ordered TOPIC_BEFORE_CLOSE handlers per running VM, registered in
    // this order so the first always runs before the second (bus dispatches
    // in subscription order): snapshot + destroy the emulator FIRST (needs
    // `running`'s entry still present via `handle()`), THEN drop it from
    // `running` and refresh the manager. Fires on both the × button and a
    // programmatic closeWindow(win) (Power Off).
    const unsubSnapshot = busOn(TOPIC_BEFORE_CLOSE, (closingWin) => {
      if (closingWin !== win) return;
      unsubSnapshot();
      (async () => {
        try {
          if (handle) {
            const blob = await handle.saveState();
            await saveSnapshot(id, blob);
            await handle.destroy();
          }
        } catch (err) {
          console.error("[machines] power-off failed", err);
        }
      })();
    });
    const unsubRunning = busOn(TOPIC_BEFORE_CLOSE, (closingWin) => {
      if (closingWin !== win) return;
      unsubRunning();
      running.delete(id);
      refresh();
    });
    refresh();

    showWindowGroup(win);
  }

  function powerOffSelected() {
    const id = view?.selectedId.get();
    const rec = id && running.get(id);
    if (rec) closeWindow(rec.win);
  }

  async function removeSelected() {
    const id = view?.selectedId.get();
    if (!id || running.has(id)) return;
    const ok = await confirmDialog("Remove this virtual machine and its saved state?");
    if (!ok) return;
    await deleteVm(id);
    view.selectedId.set(null);
    refresh();
  }

  const app = toolkitApp(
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
    (chrome) => {
      view = buildMachinesView(chrome, {
        onNew: () => openGallery(),
        onStart: () => bootVm(view.selectedId.get()),
        onPowerOff: () => powerOffSelected(),
        onRemove: () => removeSelected(),
        onSelect: (id) => view.selectedId.set(id),
      });
      refresh();
      return view;
    },
    {
      onShow: () => refresh(),
      onQuit: () => {
        // Force-quit / kill path. The registry does NOT await onQuit, so a
        // reliable (async) snapshot can't be taken here. Normal closes (× /
        // Power Off) snapshot via the shared TOPIC_BEFORE_CLOSE handler above
        // and usually drain `running`; here we just stop each emulator
        // synchronously so its audio/timers/wasm don't leak.
        for (const { handle } of running.values()) {
          try {
            handle?.()?.destroy();
          } catch {}
        }
        running.clear();
      },
    },
  );
  return app;
}
