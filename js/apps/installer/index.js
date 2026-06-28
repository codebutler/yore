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

// Solid-block period of the chunky progress fill, in px. Keep in sync with the
// repeating-linear-gradient in style.css (11px block + 2px gap).
const CHUNK_PX = 13;

/**
 * Format a byte count in human-friendly SI units (matches the decimal MB the
 * components page shows). e.g. 4_700_000 → "4.7 MB", 512 → "512 B".
 * @param {number} n
 */
function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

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
      async begin({ title, totalBytes, isUpdate = false }) {
        const w = await ensureWindow();
        pkgTitle = title;
        const verb = isUpdate ? "Update" : "Install";
        if (w?.setTitle) w.setTitle(`${title} Setup`);
        const controller = new AbortController();

        // Welcome page (first attempt only — retries skip straight to install).
        if (!welcomed) {
          showPage("welcome");
          $(".nsis-welcome-title").textContent = `Welcome to the ${title} Setup`;
          $(".nsis-welcome-text").textContent =
            `This will ${verb.toLowerCase()} ${title} on your computer.\n\n` +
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
        $(".setup-heading").textContent = isUpdate ? "Updating" : "Installing";
        $(".setup-message").textContent =
          `Please wait while ${title} is ${isUpdate ? "updated" : "installed"}…`;
        const prog = $(".setup-progress");
        prog.hidden = false;
        prog.removeAttribute("value"); // indeterminate until the first chunk
        if (totalBytes) prog.value = 0;
        $(".setup-pct").textContent = totalBytes ? "0%" : "";
        $(".setup-bytes").textContent = totalBytes ? `0 B / ${fmtBytes(totalBytes)}` : "";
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
          const frac = Math.min(1, loaded / progressTotal);
          // Snap the fill to whole blocks so the chunky bar grows one block at
          // a time (no half-drawn trailing block). The bar's content width is
          // clientWidth; complete `k` blocks occupy k*CHUNK_PX px.
          const inner = prog.clientWidth;
          let value = frac * 100;
          if (frac >= 1) {
            value = 100;
          } else if (inner > 0) {
            const blocks = Math.floor((frac * inner) / CHUNK_PX);
            value = Math.min(100, ((blocks * CHUNK_PX) / inner) * 100);
          }
          prog.value = value;
          $(".setup-pct").textContent = `${Math.round(frac * 100)}%`;
          $(".setup-bytes").textContent = `${fmtBytes(loaded)} / ${fmtBytes(progressTotal)}`;
        }
      },

      async fail(message) {
        await ensureWindow();
        showPage("progress");
        $(".setup").classList.add("is-error");
        $(".setup-heading").textContent = "Error";
        $(".setup-message").textContent = `Couldn't install: ${message}`;
        // Freeze the bar — without a value attribute it stays indeterminate
        // (the animation keeps sweeping on the error page); pin it to whatever
        // progress was reached (0 if the download never started).
        const prog = $(".setup-progress");
        prog.value = prog.position < 0 ? 0 : prog.value;
        setFooter({
          back: { enabled: false },
          next: { enabled: false },
          cancel: { enabled: true },
        });
        await awaitClick({ ".setup-cancel": "cancel" });
        hide();
        return "cancel";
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
        $(".setup-bytes").textContent = "";
        setFooter({
          back: { enabled: false },
          next: { enabled: false },
          update: { enabled: true },
          keep: { enabled: true },
        });
        return awaitClick({ ".setup-update": "update", ".setup-keep": "keep" });
      },

      // NSIS-style "Choose Components" page. Required components are checked
      // and locked; optional ones are user-toggleable. Resolves to the list
      // of checked pkgIds (null on Cancel). Sets the welcome latch so the
      // per-component begin() calls go straight to the progress page.
      async chooseComponents({ appTitle, components }) {
        const w = await ensureWindow();
        pkgTitle = appTitle;
        if (w?.setTitle) w.setTitle(`${appTitle} Setup`);
        showPage("components");
        $(".setup").classList.remove("is-error");
        $(".nsis-components-title").textContent = `Choose Components`;
        $(".nsis-components-text").textContent = `Choose which features of ${appTitle} to install.`;
        const list = $(".setup-components");
        list.textContent = "";
        for (const c of components) {
          // current/optional installs are locked-on (uninstall lives in the
          // control panel); required are always locked-on; the rest toggle.
          const locked = !c.optional || c.state === "current";
          const defaultOn = !c.optional || c.state !== "missing";
          const note =
            c.state === "current"
              ? "Installed"
              : c.state === "stale"
                ? "Update available"
                : c.totalBytes
                  ? `${Math.round(c.totalBytes / 1e6)} MB`
                  : "";
          const row = document.createElement("label");
          row.className = "nsis-component";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.className = "nsis-component-check";
          cb.dataset.pkg = c.pkgId;
          cb.checked = defaultOn;
          cb.disabled = locked;
          const title = document.createElement("span");
          title.className = "nsis-component-title";
          title.textContent = c.title;
          const meta = document.createElement("span");
          meta.className = "nsis-component-note";
          meta.textContent = note;
          row.append(cb, title, meta);
          list.appendChild(row);
        }
        setFooter({
          back: { enabled: false },
          next: { enabled: true },
          cancel: { enabled: true },
        });
        const choice = await awaitClick({ ".setup-next": "next", ".setup-cancel": "cancel" });
        if (choice === "cancel") {
          hide();
          return null;
        }
        welcomed = true; // skip the per-component Welcome page
        return [...list.querySelectorAll(".nsis-component-check")]
          .filter((cb) => /** @type {HTMLInputElement} */ (cb).checked)
          .map((cb) => /** @type {HTMLInputElement} */ (cb).dataset.pkg);
      },

      // Close the wizard without a Finish page (used when a component
      // selection required no actual download).
      close() {
        hide();
      },

      async finish({ isUpdate = false } = {}) {
        showPage("finish");
        $(".nsis-finish-title").textContent = `Completed the ${pkgTitle} Setup`;
        $(".nsis-finish-text").textContent =
          `${pkgTitle} has been ${isUpdate ? "updated" : "installed"} and mounted.\n\n` +
          "Click Finish to close Setup.";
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
