// Setup wizard — a passive progress view driven by js/packages/install.js.
// ensureDisc() loads this app via the registry and calls installerUI() to
// get the controller object (begin/progress/fail/confirmUpdate/finish).
import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";

export function create() {
  let bodyRoot = null;

  function win() {
    return getSingletonWindow("installer");
  }

  async function ensureWindow() {
    const w = await mountWindow({
      app: "installer",
      title: "Setup",
      singleton: true,
      noResize: true,
      noMaximize: true,
      width: 460,
      height: 270,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/installer/template.html", "tpl-installer"),
      setup: (_w, root) => {
        bodyRoot = root;
      },
    });
    showWindowGroup(w);
    return w;
  }

  const $ = (sel) => bodyRoot?.querySelector(sel);

  /**
   * @param {{ update?: boolean, keep?: boolean, retry?: boolean, cancel?: boolean }} opts
   */
  function setButtons({ update, keep, retry, cancel } = {}) {
    $(".setup-update").hidden = !update;
    $(".setup-keep").hidden = !keep;
    $(".setup-retry").hidden = !retry;
    $(".setup-cancel").hidden = !cancel;
  }

  function onClick(sel, fn) {
    const el = $(sel);
    el.onclick = fn;
  }

  function installerUI() {
    let progressTotal = 0;
    return {
      async begin({ title, totalBytes }) {
        const w = await ensureWindow();
        if (w?.setTitle) w.setTitle(`${title} Setup`);
        $(".setup").classList.remove("is-error");
        $(".setup-heading").textContent = "Installing";
        $(".setup-message").textContent = `Please wait while ${title} is installed…`;
        const prog = $(".setup-progress");
        prog.hidden = false;
        prog.removeAttribute("value"); // indeterminate until first chunk if no length
        if (totalBytes) prog.value = 0;
        $(".setup-pct").textContent = totalBytes ? "0%" : "";
        const controller = new AbortController();
        setButtons({ cancel: true });
        $(".setup-cancel").textContent = "Cancel";
        onClick(".setup-cancel", () => controller.abort());
        progressTotal = totalBytes || 0;
        return { signal: controller.signal };
      },
      progress(loaded) {
        const prog = $(".setup-progress");
        if (progressTotal) {
          const pct = Math.min(100, Math.round((loaded / progressTotal) * 100));
          prog.value = pct;
          $(".setup-pct").textContent = `${pct}%`;
        }
      },
      async fail(message) {
        await ensureWindow();
        $(".setup").classList.add("is-error");
        $(".setup-heading").textContent = "Error";
        $(".setup-message").textContent = `Couldn't install: ${message}`;
        setButtons({ retry: true, cancel: true });
        return new Promise((resolve) => {
          onClick(".setup-retry", () => resolve("retry"));
          onClick(".setup-cancel", () => resolve("cancel"));
        });
      },
      async confirmUpdate({ title, totalBytes }) {
        await ensureWindow();
        $(".setup").classList.remove("is-error");
        const mb = totalBytes ? ` (${Math.round(totalBytes / 1e6)} MB)` : "";
        $(".setup-heading").textContent = "Update Available";
        $(".setup-message").textContent = `A newer version of ${title} is available${mb}.`;
        $(".setup-progress").value = 0;
        $(".setup-pct").textContent = "";
        setButtons({ update: true, keep: true });
        return new Promise((resolve) => {
          onClick(".setup-update", () => resolve("update"));
          onClick(".setup-keep", () => resolve("keep"));
        });
      },
      async finish() {
        $(".setup-heading").textContent = "Installation Complete";
        $(".setup-message").textContent = "Setup has finished installing.";
        $(".setup-progress").value = 100;
        $(".setup-pct").textContent = "100%";
        setButtons({});
        await new Promise((r) => setTimeout(r, 800));
        hide();
      },
    };
  }

  async function show() {
    await ensureWindow();
    // Direct launch (Start menu): show a benign idle state rather than the
    // half-initialized "Preparing…" progress view that begin() would leave.
    // When ensureDisc drives the wizard, begin() runs immediately after and
    // overwrites this with the real "Installing …" + progress + Cancel UI.
    $(".setup").classList.remove("is-error");
    $(".setup-heading").textContent = "Setup";
    $(".setup-message").textContent = "No installation in progress.";
    const prog = $(".setup-progress");
    prog.hidden = true;
    prog.value = 0;
    $(".setup-pct").textContent = "";
    setButtons({ cancel: true });
    onClick(".setup-cancel", () => hide());
    $(".setup-cancel").textContent = "Close";
  }
  function hide() {
    const w = win();
    if (w) hideWindowGroup(w);
  }
  function isVisible() {
    const w = win();
    return !!(w && !w.classList.contains("minimized"));
  }

  return { show, hide, isVisible, installerUI };
}
