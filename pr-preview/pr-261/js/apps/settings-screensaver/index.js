// Saver configuration window. Lists every entry from the registry whose
// kind is 'wallpaper' or 'saver', with a checkbox for inclusion in the
// idle pool. Clicking a row selects it (highlight) as the Preview target.
//
// Config reads/writes flow through the orchestrator
// (`getConfig` / `setConfig` / `previewSaver`), which owns persistence
// to localStorage — this window is just a view onto orchestrator state.

import { mountWindow } from "../../app-mount.js";
import { importCss } from "../../css-import.js";
// This window's styles live in the shared cb-screensaver.css. The window is
// isolated, so adopt that sheet into its shadow root instead of relying on
// the global document copy (which can't reach across the boundary).
const styleSheet = importCss(import.meta.url, "../../../css/cb-screensaver.css");
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { APPS, eligibleSaverIds } from "../../app-registry.js";
import { glyphForApp } from "../../icon-glyph.js";
import { paintGlyph } from "../../icon-glyph.js";
import { getConfig, setConfig, previewSaver } from "../../screensaver-orchestrator.js";

const TIMEOUT_OPTIONS = [
  [15, "15 seconds"],
  [30, "30 seconds"],
  [60, "1 minute"],
  [120, "2 minutes"],
  [300, "5 minutes"],
  [600, "10 minutes"],
  [1800, "30 minutes"],
  [null, "Never"],
];

export function create() {
  let win = null;
  let currentSelectedId = null;

  function isVisible() {
    return !!(win && win.isConnected && !win.classList.contains("minimized"));
  }

  async function show() {
    await mountWindow({
      app: "settings-screensaver",
      title: "Screen Saver",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
      isolated: true,
      styles: [styleSheet],
      body: buildBody,
      setup: (w) => {
        win = w;
      },
    });
    refresh();
    showWindowGroup(win);
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  function onQuit() {
    win = null;
    currentSelectedId = null;
  }

  function buildBody() {
    const root = document.createElement("div");
    root.className = "settings-screensaver-body";

    // ── Saver pool ──────────────────────────────────────────────────
    const poolSection = document.createElement("div");
    poolSection.className = "section";
    const poolHeader = document.createElement("div");
    poolHeader.className = "section-header";
    poolHeader.textContent = "Screen savers";
    poolSection.appendChild(poolHeader);

    const pool = document.createElement("div");
    pool.className = "pool";
    pool.id = "saver-pool";
    poolSection.appendChild(pool);

    // Empty-pool hint
    const emptyHint = document.createElement("div");
    emptyHint.className = "empty-hint";
    emptyHint.id = "saver-empty-hint";
    emptyHint.textContent = "Enable at least one saver to run when idle.";
    emptyHint.style.display = "none";
    poolSection.appendChild(emptyHint);
    root.appendChild(poolSection);

    // ── Preview row ─────────────────────────────────────────────────
    const previewRow = document.createElement("div");
    previewRow.className = "row preview-row";
    const previewBtn = document.createElement("button");
    previewBtn.id = "saver-preview-btn";
    previewBtn.className = "cb-btn";
    previewBtn.textContent = "Preview";
    previewBtn.addEventListener("click", () => {
      if (!currentSelectedId) return;
      hide();
      previewSaver(currentSelectedId);
    });
    previewRow.appendChild(previewBtn);
    root.appendChild(previewRow);

    // ── Timeout ─────────────────────────────────────────────────────
    const timeoutRow = document.createElement("div");
    timeoutRow.className = "row";
    const tLabel = document.createElement("span");
    tLabel.textContent = "Start after";
    const tSel = document.createElement("cb-select");
    tSel.id = "saver-timeout-sel";
    /** @type {any} */ (tSel).options = TIMEOUT_OPTIONS.map(([val, label]) => ({
      value: val == null ? "null" : String(val),
      label: String(label),
    }));
    tSel.addEventListener("change", (e) => {
      const raw = /** @type {any} */ (e).detail?.value ?? /** @type {any} */ (tSel).value;
      setConfig({ timeoutSec: raw === "null" ? null : Number(raw) });
    });
    timeoutRow.appendChild(tLabel);
    timeoutRow.appendChild(tSel);
    root.appendChild(timeoutRow);

    return root;
  }

  function selectRow(id) {
    if (!win) return;
    currentSelectedId = id;
    const root = /** @type {any} */ (win.$root);
    for (const r of root.querySelectorAll(".saver-row")) {
      r.classList.toggle("is-selected", r.dataset.id === id);
    }
    const btn = root.querySelector("#saver-preview-btn");
    if (btn) btn.disabled = id == null;
  }

  function refresh() {
    if (!win) return;
    // Body content lives in the window's shadow root (isolated window) —
    // query through $root, not the window element.
    const root = /** @type {any} */ (win.$root);
    const cfg = getConfig();

    const tSel = root.querySelector("#saver-timeout-sel");
    if (tSel) tSel.value = cfg.timeoutSec == null ? "null" : String(cfg.timeoutSec);

    const pool = root.querySelector("#saver-pool");
    while (pool.firstChild) pool.removeChild(pool.firstChild);

    const ids = eligibleSaverIds();
    ids.sort((a, b) => APPS[a].label.localeCompare(APPS[b].label));
    let firstEnabled = null;
    for (const id of ids) {
      const rowEl = document.createElement("div");
      rowEl.className = "saver-row";
      rowEl.dataset.id = id;

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "saver-check";
      cb.checked = cfg.enabled[id] !== false;
      cb.addEventListener("click", (e) => e.stopPropagation());
      cb.addEventListener("change", () => {
        setConfig({ enabled: { [id]: cb.checked } });
        updateEmptyHint();
      });

      const icon = document.createElement("span");
      icon.className = "saver-icon";
      paintGlyph(icon, glyphForApp(id) || "px-image");

      const text = document.createElement("span");
      text.className = "saver-label";
      text.textContent = APPS[id].label;

      rowEl.appendChild(cb);
      rowEl.appendChild(icon);
      rowEl.appendChild(text);

      // Clicking the row selects it as the preview target; double-click
      // previews immediately.
      rowEl.addEventListener("click", () => selectRow(id));
      rowEl.addEventListener("dblclick", () => {
        selectRow(id);
        hide();
        previewSaver(id);
      });
      pool.appendChild(rowEl);

      if (cb.checked && firstEnabled == null) firstEnabled = id;
    }
    selectRow(firstEnabled);
    updateEmptyHint();
  }

  function updateEmptyHint() {
    if (!win) return;
    const root = /** @type {any} */ (win.$root);
    const cfg = getConfig();
    const anyOn = Object.values(cfg.enabled).some(Boolean);
    root.querySelector("#saver-empty-hint").style.display = anyOn ? "none" : "";
  }

  return { show, hide, isVisible, onQuit };
}
