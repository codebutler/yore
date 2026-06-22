import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import {
  showWindowGroup,
  hideWindowGroup,
  closeWindow,
  TOPIC_BEFORE_CLOSE,
} from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { confirmDialog } from "../../dialog.js";
import { listVms, deleteVm, createVm, loadSnapshot, saveSnapshot, markBooted } from "./store.js";
import { renderLibrary, renderDetails, renderGallery } from "./manager.js";
import { GALLERY_BACKEND_IDS, getBackend } from "./backends/registry.js";
import { openVmWindow } from "./vm-window.js";

export function create() {
  let root = null;
  let selectedId = null;
  let catalog = null; // Map<profileId, Profile> for the v86 backend
  const running = new Map(); // vmId -> { win, handle: () => VmHandle|null }

  function managerWin() {
    return getSingletonWindow("machines");
  }
  function isVisible() {
    const w = managerWin();
    return !!(w && !w.classList.contains("minimized"));
  }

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
    if (!root) return;
    const [vms, cat] = await Promise.all([listVms(), ensureCatalog()]);
    if (selectedId && !vms.some((v) => v.id === selectedId)) selectedId = null;
    const enriched = vms.map((vm) => {
      const profile = cat.get(`${vm.backendId}:${vm.profileId}`);
      return { ...vm, profile, icon: profile?.icon };
    });
    renderLibrary(root, {
      vms: enriched,
      runningIds: new Set(running.keys()),
      selectedId,
      onSelect: (id) => {
        selectedId = id;
        refresh();
      },
    });
    const sel = enriched.find((v) => v.id === selectedId);
    renderDetails(
      root,
      sel ? { vm: sel, profile: sel.profile, running: running.has(sel.id) } : null,
    );
  }

  // "New" opens a modal window with the searchable OS gallery.
  async function openGallery() {
    const entries = [];
    for (const id of GALLERY_BACKEND_IDS) {
      const backend = await getBackend(id);
      for (const profile of backend.catalog()) entries.push({ backendId: id, profile });
    }
    // The gallery is an attached sheet: it slides from the manager's titlebar
    // and dims the manager's body (macOS-style), rather than a free-floating
    // centered modal. `sheet: <parent>` wires the dim + geometry-follow; the
    // sheet has no taskbar button, and clicking the dimmed parent dismisses it.
    const parent = managerWin();
    if (!parent) return;
    await mountWindow({
      app: "machines",
      title: "New Virtual Machine",
      sheet: parent,
      noTaskButton: true,
      width: 560,
      height: 400,
      minWidth: 360,
      minHeight: 280,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/machines/template.html", "tpl-machines-gallery"),
      setup(w, r) {
        // Click-away on the dimmed manager dismisses the sheet.
        /** @type {any} */ (w)._onDialogDismiss = () => closeWindow(w);

        let chosen = null;
        const okBtn = r.querySelector(".gallery-ok");
        const confirm = async (entry) => {
          if (!entry) return;
          const rec = await createVm({
            name: entry.profile.name,
            backendId: entry.backendId,
            profileId: entry.profile.id,
          });
          selectedId = rec.id;
          closeWindow(w);
          refresh();
        };

        renderGallery(r, {
          entries,
          onSelect: (entry) => {
            chosen = entry;
            okBtn.disabled = !entry;
          },
          onConfirm: confirm, // double-click a tile = select + OK
        });
        okBtn.addEventListener("click", () => confirm(chosen));
        r.querySelector(".gallery-cancel").addEventListener("click", () => closeWindow(w));
        r.querySelector(".gallery-search")?.focus();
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
    const { win, handle } = await openVmWindow({
      vm,
      profile,
      backend,
      savedState,
      onClosed: async (blob) => {
        await saveSnapshot(id, blob);
      },
    });
    running.set(id, { win, handle });
    await markBooted(id, Date.now());
    const unsub = busOn(TOPIC_BEFORE_CLOSE, (closingWin) => {
      if (closingWin !== win) return;
      unsub();
      running.delete(id);
      refresh();
    });
    refresh();
  }

  function powerOffSelected() {
    const rec = selectedId && running.get(selectedId);
    if (rec) closeWindow(rec.win);
  }

  async function removeSelected() {
    if (!selectedId || running.has(selectedId)) return;
    const ok = await confirmDialog("Remove this virtual machine and its saved state?");
    if (!ok) return;
    await deleteVm(selectedId);
    selectedId = null;
    refresh();
  }

  async function ensureWindow() {
    return mountWindow({
      app: "machines",
      title: "Machines",
      singleton: true,
      minimized: true,
      width: 720,
      height: 440,
      minWidth: 480,
      minHeight: 300,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/machines/template.html", "tpl-machines-manager"),
      setup(w, r) {
        root = r;
        r.querySelector(".machines-toolbar").addEventListener("click", (e) => {
          const b = e.target.closest("button[data-act]");
          if (!b || b.disabled) return;
          const act = b.dataset.act;
          if (act === "new") openGallery();
          else if (act === "start") bootVm(selectedId);
          else if (act === "poweroff") powerOffSelected();
          else if (act === "remove") removeSelected();
        });
        refresh();
      },
    });
  }

  async function show() {
    const w = await ensureWindow();
    showWindowGroup(w);
  }
  function hide() {
    const w = managerWin();
    if (w) hideWindowGroup(w);
  }
  function onQuit() {
    // Force-quit / kill path. The registry does NOT await onQuit, so a reliable
    // (async) snapshot can't be taken here. Normal closes (× / Power Off) snapshot
    // via each window's TOPIC_BEFORE_CLOSE handler before quit and usually drain
    // `running`; here we just stop each emulator synchronously so its audio /
    // timers / wasm don't leak.
    for (const { handle } of running.values()) {
      try {
        handle?.()?.destroy();
      } catch {}
    }
    running.clear();
  }

  return { show, hide, isVisible, onQuit };
}
