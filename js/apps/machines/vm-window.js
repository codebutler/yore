// vm-window.js — one display window per running VM (instanceKey = vm.id).
// Mounts the backend's screen into the body, drives it from the toolbar,
// and on close snapshots state + powers the VM off.
import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");
import { mountWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, closeWindow, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";

// Size the window to the guest's native screen resolution (capped to the
// viewport) so it opens at a sensible size instead of a fixed default with
// scrollbars. v86 sets the <canvas> width/height attributes when the guest
// changes video mode, so we watch those and re-fit; the CSS scales the screen
// to contain within the body, so it's never clipped or scrolled.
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
      fitWindowToGuest(w, host);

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
