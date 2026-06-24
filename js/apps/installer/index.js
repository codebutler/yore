// Setup wizard — an NSIS-style multi-page installer driven by
// js/packages/install.js. ensureDisc() loads this app via the registry and
// calls installerUI() to get the controller (begin/progress/fail/
// confirmUpdate/finish). The flow is Welcome → install → Finish:
//   - begin() shows the Welcome page first and WAITS for Next (or Cancel),
//     then switches to the progress page and returns the abort signal.
//   - finish() shows the Finish page and WAITS for Finish, then closes.
// Both are awaited by installCore, so the install gates on the user's clicks.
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
      width: 480,
      height: 320,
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

  function showPage(name) {
    bodyRoot?.querySelectorAll(".nsis-page").forEach((p) => {
      p.hidden = p.getAttribute("data-page") !== name;
    });
  }

  /**
   * Configure the footer buttons. Each key is `false` (hide) or
   * `{ label?, enabled? }` (show; `enabled:false` disables).
   * @param {Record<string, { label?: string, enabled?: boolean } | false>} cfg
   */
  function setFooter(cfg) {
    const apply = (sel, c, def) => {
      const el = $(sel);
      if (!el) return;
      if (!c) {
        el.hidden = true;
        return;
      }
      el.hidden = false;
      el.disabled = c.enabled === false;
      el.textContent = c.label ?? def;
    };
    apply(".setup-back", cfg.back, "‹ Back");
    apply(".setup-next", cfg.next, "Next ›");
    apply(".setup-update", cfg.update, "Update");
    apply(".setup-keep", cfg.keep, "Keep");
    apply(".setup-retry", cfg.retry, "Retry");
    apply(".setup-cancel", cfg.cancel, "Cancel");
  }

  /**
   * Resolve when one of the mapped buttons is clicked, with that button's key.
   * @param {Record<string, string>} map  selector → result key
   * @returns {Promise<string>}
   */
  function awaitClick(map) {
    return new Promise((resolve) => {
      for (const [sel, key] of Object.entries(map)) {
        const el = $(sel);
        if (el) el.onclick = () => resolve(key);
      }
    });
  }

  function installerUI() {
    let progressTotal = 0;
    let welcomed = false;
    let pkgTitle = "";
    return {
      async begin({ title, totalBytes }) {
        const w = await ensureWindow();
        pkgTitle = title;
        if (w?.setTitle) w.setTitle(`${title} Setup`);
        const controller = new AbortController();

        // Welcome page (first attempt only — retries skip straight to install).
        if (!welcomed) {
          showPage("welcome");
          $(".nsis-welcome-title").textContent = `Welcome to the ${title} Setup`;
          $(".nsis-welcome-text").textContent =
            `This will install ${title} on your computer.\n\n` +
            "Click Next to continue, or Cancel to exit Setup.";
          setFooter({
            back: { enabled: false },
            next: { enabled: true },
            cancel: { enabled: true },
          });
          const choice = await awaitClick({ ".setup-next": "next", ".setup-cancel": "cancel" });
          if (choice === "cancel") {
            // Hand installCore an already-aborted signal → its downloadStream
            // throws AbortError → CancelError, the normal cancel path.
            controller.abort();
            hide();
            return { signal: controller.signal };
          }
          welcomed = true;
        }

        // Install (progress) page.
        showPage("progress");
        $(".setup").classList.remove("is-error");
        $(".setup-heading").textContent = "Installing";
        $(".setup-message").textContent = `Please wait while ${title} is installed…`;
        const prog = $(".setup-progress");
        prog.hidden = false;
        prog.removeAttribute("value"); // indeterminate until the first chunk
        if (totalBytes) prog.value = 0;
        $(".setup-pct").textContent = totalBytes ? "0%" : "";
        progressTotal = totalBytes || 0;
        setFooter({
          back: { enabled: false },
          next: { enabled: false },
          cancel: { enabled: true },
        });
        $(".setup-cancel").onclick = () => controller.abort();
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
        showPage("progress");
        $(".setup").classList.add("is-error");
        $(".setup-heading").textContent = "Error";
        $(".setup-message").textContent = `Couldn't install: ${message}`;
        setFooter({
          back: { enabled: false },
          next: { enabled: false },
          retry: { enabled: true },
          cancel: { enabled: true },
        });
        return awaitClick({ ".setup-retry": "retry", ".setup-cancel": "cancel" });
      },

      async confirmUpdate({ title, totalBytes }) {
        await ensureWindow();
        showPage("progress");
        $(".setup").classList.remove("is-error");
        const mb = totalBytes ? ` (${Math.round(totalBytes / 1e6)} MB)` : "";
        $(".setup-heading").textContent = "Update Available";
        $(".setup-message").textContent = `A newer version of ${title} is available${mb}.`;
        $(".setup-progress").value = 0;
        $(".setup-pct").textContent = "";
        setFooter({
          back: { enabled: false },
          next: { enabled: false },
          update: { enabled: true },
          keep: { enabled: true },
        });
        return awaitClick({ ".setup-update": "update", ".setup-keep": "keep" });
      },

      async finish() {
        showPage("finish");
        $(".nsis-finish-title").textContent = `Completed the ${pkgTitle} Setup`;
        $(".nsis-finish-text").textContent =
          `${pkgTitle} has been installed and mounted.\n\nClick Finish to close Setup.`;
        setFooter({ back: { enabled: false }, next: { enabled: true, label: "Finish" } });
        await awaitClick({ ".setup-next": "finish" });
        hide();
      },
    };
  }

  async function show() {
    await ensureWindow();
    // Direct launch (Start menu): a benign idle Welcome page, not a half-built
    // progress view. When ensureDisc drives the wizard, begin() takes over.
    showPage("welcome");
    $(".nsis-welcome-title").textContent = "Setup";
    $(".nsis-welcome-text").textContent = "No installation in progress.";
    setFooter({ back: { enabled: false }, next: false, cancel: { enabled: true, label: "Close" } });
    $(".setup-cancel").onclick = () => hide();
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
