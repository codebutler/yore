// vm-window.js — one display window per running VM (instanceKey = vm.id).
// Mounts the backend's screen into the body, drives it from the toolbar,
// and on close snapshots state + powers the VM off.
import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");
import { mountWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, closeWindow, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";

export async function openVmWindow({ vm, profile, backend, savedState, onClosed }) {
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
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("js/apps/machines/template.html", "tpl-machines-vm"),
    async setup(w, root) {
      const host = root.querySelector(".vm-screen-host");
      const statusEl = root.querySelector(".vm-status");
      statusEl.textContent = `${vm.name} — booting…`;
      try {
        handle = await backend.boot(host, profile, savedState);
      } catch (err) {
        console.error("[machines] boot failed", err);
        statusEl.textContent = `${vm.name} — failed to start: ${err?.message || err}`;
        return;
      }
      statusEl.textContent = `${vm.name} — running`;
      w._vmHandle = handle;

      root.querySelector(".vm-toolbar").addEventListener("click", (e) => {
        const b = e.target.closest("button[data-act]");
        if (!b || !handle) return;
        if (b.dataset.act === "pause") {
          paused = !paused;
          if (paused) handle.pause();
          else handle.resume();
          statusEl.textContent = `${vm.name} — ${paused ? "paused" : "running"}`;
        } else if (b.dataset.act === "reset") {
          handle.reset();
        } else if (b.dataset.act === "poweroff") {
          closeWindow(w);
        }
      });
    },
  });

  // Snapshot + destroy when THIS window closes (power off). TOPIC_BEFORE_CLOSE
  // fires on both the × button and programmatic closeWindow(win).
  const unsub = busOn(TOPIC_BEFORE_CLOSE, (closingWin) => {
    if (closingWin !== win) return;
    unsub();
    (async () => {
      try {
        if (handle) {
          const blob = await handle.saveState();
          await onClosed?.(blob);
          await handle.destroy();
        }
      } catch (err) {
        console.error("[machines] power-off failed", err);
      }
    })();
  });

  showWindowGroup(win);
  return { win, handle: () => handle };
}
