import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { confirmDialog } from "../../dialog.js";
import { listVms, deleteVm } from "./store.js";
import { renderLibrary } from "./manager.js";

export function create() {
  let root = null;
  let selectedId = null;
  const running = new Map(); // vmId -> { handle, win }  (populated in Task 7)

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

  function openGallery() {
    console.log("[machines] gallery — Task 6");
  } // Task 6
  function bootVm(_id) {
    console.log("[machines] boot — Task 7");
  } // Task 7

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
          else if (act === "poweroff") console.log("[machines] poweroff — Task 7");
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
  async function onQuit() {
    for (const { handle } of running.values()) {
      try {
        await handle.destroy();
      } catch {}
    }
    running.clear();
  }

  return { show, hide, isVisible, onQuit };
}
