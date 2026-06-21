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
import { renderLibrary, renderGallery, showGallery } from "./manager.js";
import { GALLERY_BACKEND_IDS, getBackend } from "./backends/registry.js";
import { openVmWindow } from "./vm-window.js";

export function create() {
  let root = null;
  let selectedId = null;
  const running = new Map(); // vmId -> { win, handle: () => VmHandle|null }

  function managerWin() {
    return getSingletonWindow("machines");
  }
  function isVisible() {
    const w = managerWin();
    return !!(w && !w.classList.contains("minimized"));
  }

  async function refresh() {
    if (!root) return;
    const vms = await listVms();
    if (selectedId && !vms.some((v) => v.id === selectedId)) selectedId = null;
    renderLibrary(root, {
      vms,
      runningIds: new Set(running.keys()),
      selectedId,
      onSelect: (id) => {
        selectedId = id;
        refresh();
      },
    });
  }

  async function openGallery() {
    try {
      const entries = [];
      for (const id of GALLERY_BACKEND_IDS) {
        const backend = await getBackend(id);
        for (const profile of backend.catalog()) entries.push({ backendId: id, profile });
      }
      renderGallery(root, {
        entries,
        onPick: async (backendId, profile) => {
          await createVm({ name: profile.name, backendId, profileId: profile.id });
          showGallery(root, false);
          await refresh();
        },
      });
      showGallery(root, true);
    } catch (err) {
      console.error("[machines] openGallery failed", err);
    }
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

  async function removeSelected() {
    if (!selectedId) return;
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
      width: 460,
      height: 360,
      minWidth: 320,
      minHeight: 220,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/machines/template.html", "tpl-machines-manager"),
      setup(w, r) {
        root = r;
        r.querySelector(".machines-toolbar").addEventListener("click", (e) => {
          const b = e.target.closest("button[data-act]");
          if (!b) return;
          const act = b.dataset.act;
          if (act === "new") openGallery();
          else if (act === "start") bootVm(selectedId);
          else if (act === "poweroff") {
            const rec = selectedId && running.get(selectedId);
            if (rec) closeWindow(rec.win);
          } else if (act === "remove") removeSelected();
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
