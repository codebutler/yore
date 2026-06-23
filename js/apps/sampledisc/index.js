// Sample Disc demo app. Calls ensureDisc("sample") to install + mount
// the sample disc package, then shows a status + Open-in-Filer button.
// onQuit() ejects the disc so the mount is torn down with the app.

import { importCss } from "../../css-import.js";
import { loadTemplate } from "../../template-loader.js";
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { hideWindowGroup, showWindowGroup } from "../../window-actions.js";
import { ensureDisc, CancelError } from "../../packages/install.js";
import { ejectIso, isMountedVolume } from "../../vfs/iso-mount.js";

const styleSheet = importCss(import.meta.url, "./style.css");

export function create() {
  /** @type {string|null} */
  let mountPath = null;
  /** @type {ShadowRoot|null} */
  let root = null;
  let installing = false;

  async function runInstall() {
    if (!root) return;
    const statusEl = /** @type {HTMLElement|null} */ (root.querySelector(".sd-status"));
    const openBtn = /** @type {HTMLElement|null} */ (root.querySelector(".sd-open"));
    const noteEl = /** @type {HTMLElement|null} */ (root.querySelector(".sd-note"));

    if (mountPath && isMountedVolume(mountPath)) {
      if (statusEl) statusEl.textContent = `Mounted at ${mountPath}`;
      if (openBtn) openBtn.hidden = false;
      if (noteEl) noteEl.hidden = false;
      return;
    }

    if (installing) return;
    installing = true;

    if (statusEl) statusEl.textContent = "Installing…";
    if (openBtn) openBtn.hidden = true;
    if (noteEl) noteEl.hidden = true;

    try {
      mountPath = await ensureDisc("sample");
      if (statusEl) statusEl.textContent = `Mounted at ${mountPath}`;
      if (openBtn) openBtn.hidden = false;
      if (noteEl) noteEl.hidden = false;
    } catch (e) {
      if (e instanceof CancelError || e?.name === "CancelError") {
        if (statusEl) statusEl.textContent = "Installation cancelled.";
      } else {
        if (statusEl) statusEl.textContent = `Couldn't install: ${e?.message ?? String(e)}`;
      }
    } finally {
      installing = false;
    }
  }

  return {
    async show() {
      let win = getSingletonWindow("sampledisc");
      if (!win) {
        win = await mountWindow({
          app: "sampledisc",
          title: "Sample Disc",
          singleton: true,
          width: 420,
          height: 240,
          styles: [styleSheet],
          async setup(w, r) {
            root = r;
            const frag = await loadTemplate("js/apps/sampledisc/template.html", "tpl-sampledisc");
            r.appendChild(frag);
            const openBtn = r.querySelector(".sd-open");
            if (openBtn) {
              openBtn.addEventListener("click", async () => {
                if (!mountPath) return;
                const { loadAppModule } = await import("../../app-registry.js");
                const filer = await loadAppModule("filer");
                if (typeof filer.openFiler === "function") {
                  filer.openFiler(mountPath);
                }
              });
            }
          },
        });
      }
      showWindowGroup(win);
      await runInstall();
    },

    hide() {
      const win = getSingletonWindow("sampledisc");
      if (win) hideWindowGroup(win);
    },

    isVisible() {
      const win = getSingletonWindow("sampledisc");
      return win ? !win.hidden : false;
    },

    onQuit() {
      if (mountPath && isMountedVolume(mountPath)) {
        ejectIso(mountPath);
        mountPath = null;
      }
    },
  };
}
